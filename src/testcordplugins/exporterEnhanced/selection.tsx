/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { copyToClipboard } from "@utils/clipboard";
import type { Channel, Message } from "@vencord/discord-types";
import { Menu, MessageStore, React, SelectedChannelStore, showToast, useEffect, useState } from "@webpack/common";
import type { ReactElement } from "react";

import { channelInfoFor, createAuthorFactory, createResolver, nodeFromChannelId } from "./discord";
import { normalizeMessage } from "./fetcher";
import { buildMessagesFile } from "./formats/text";
import { settings } from "./settings";
import { ChannelInfo, DEFAULT_OPTIONS, ExMessage, Resolver } from "./types";
import { compareSnowflakes } from "./utils";

let channelInfo: ChannelInfo | null = null;
let resolver: Resolver | null = null;
const selected = new Map<string, ExMessage>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(fn => fn());

function useSelection() {
    const [, update] = useState(0);
    useEffect(() => {
        const listener = () => update(n => n + 1);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    }, []);
}

export function isSelectingMessages(channelId?: string) {
    return channelInfo !== null && (channelId === undefined || channelInfo.id === channelId);
}

export function beginMessageSelection(channelId: string) {
    if (channelId !== SelectedChannelStore.getChannelId()) {
        showToast({ text: "Open this channel before selecting messages.", variant: "critical" });
        return;
    }
    const source = nodeFromChannelId(channelId);
    if (!source) return;
    selected.clear();
    channelInfo = channelInfoFor(source.node, source.guildId);
    resolver = createResolver(source.guildId);
    notify();
    showToast({ text: "Click messages to select them. Scroll to add more, then copy from the header or context menu.", variant: "success" });
}

export function endMessageSelection() {
    channelInfo = null;
    resolver = null;
    selected.clear();
    notify();
}

export function clearMessageSelection() {
    selected.clear();
    notify();
}

export function toggleSelectedMessage(message: Message) {
    if (!channelInfo || !resolver || message.channel_id !== channelInfo.id) return;
    if (!selected.delete(message.id)) {
        const snapshot = normalizeMessage(message, {
            guildId: channelInfo.guildId,
            author: createAuthorFactory(channelInfo.guildId),
            resolver,
            lookup: (channelId, messageId) => MessageStore.getMessage(channelId, messageId)
        }, message.deleted === true);
        selected.set(message.id, structuredClone(snapshot));
    }
    notify();
}

export function handleSelectionClick(message: Message, channel: Channel, event: MouseEvent) {
    if (!isSelectingMessages(channel.id) || event.button !== 0) return false;
    const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
    if (target?.closest('a, button, input, textarea, select, [role="button"], [role="checkbox"], [contenteditable="true"], [contenteditable="plaintext-only"]')) return true;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail === 1) toggleSelectedMessage(message);
    return true;
}

export async function copySelectedMessages() {
    if (!channelInfo || !resolver || !selected.size) {
        showToast({ text: "No messages selected.", variant: "critical" });
        return;
    }
    const count = selected.size;
    const messages = [...selected.values()].sort((a, b) => compareSnowflakes(a.id, b.id));
    try {
        const format = settings.store.selectionFormat;
        const text = buildMessagesFile(format === "json" || format === "md" ? format : "txt", {
            channel: channelInfo,
            messages,
            opts: { ...DEFAULT_OPTIONS, loadedOnly: true, downloadMedia: false },
            resolver,
            assets: { resolve: url => url ?? "" },
            exportedAt: new Date(),
            part: null,
            totalMessages: count
        });
        await copyToClipboard(text);
        showToast({ text: `Copied ${count} selected messages.`, variant: "success" });
    } catch {
        showToast({ text: "Could not copy selected messages. Your selection is kept so you can retry.", variant: "critical" });
    }
}

export function SelectionToolbar() {
    useSelection();
    if (!channelInfo) return null;
    return <span>
        <Button size="xs" disabled={!selected.size} onClick={copySelectedMessages}>Copy {selected.size} selected</Button>
        <Button size="xs" variant="secondary" disabled={!selected.size} onClick={clearMessageSelection}>Clear selection</Button>
        <Button size="xs" variant="secondary" onClick={endMessageSelection}>Exit selection</Button>
    </span>;
}

export function MessageSelectionControl({ message }: { message: Message; }) {
    useSelection();
    if (!isSelectingMessages(message.channel_id)) return null;
    const checked = selected.has(message.id);
    return <Button
        size="xs"
        variant="secondary"
        aria-pressed={checked}
        aria-label={checked ? "Deselect message for clipboard" : "Select message for clipboard"}
        onClick={event => { event.stopPropagation(); toggleSelectedMessage(message); }}
    >{checked ? "Selected for clipboard" : "Select for clipboard"}</Button>;
}

export function appendSelectionMenu(children: Array<ReactElement | null>, channel: Channel, message?: Message) {
    const active = isSelectingMessages(channel.id);
    children.push(<Menu.MenuItem
        id="edx-select-messages"
        key="edx-select-messages"
        label={active ? `Selected messages (${selected.size})` : "Select messages for clipboard"}
        action={active ? undefined : () => { beginMessageSelection(channel.id); if (message) toggleSelectedMessage(message); }}
    >{active && <>
        {message && <Menu.MenuItem id="edx-select-message" label={selected.has(message.id) ? "Deselect this message" : "Select this message"} action={() => toggleSelectedMessage(message)} />}
        <Menu.MenuItem id="edx-copy-selection" label={`Copy ${selected.size} selected messages`} disabled={!selected.size} action={copySelectedMessages} />
        <Menu.MenuItem id="edx-clear-selection" label="Clear selection" action={clearMessageSelection} />
        <Menu.MenuItem id="edx-end-selection" label="Exit selection mode" action={endMessageSelection} />
    </>}</Menu.MenuItem>);
}
