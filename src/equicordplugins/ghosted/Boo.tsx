/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, Message } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { AuthenticationStore, MessageStore, React, useEffect, UserStore, useStateFromStores } from "@webpack/common";

import { cl, settings } from ".";
import { IconGhost } from "./IconGhost";

let cachedExemptRaw: string | null = null;
let cachedExemptSet = new Set<string>();

function getExemptSet(): Set<string> {
    const raw = settings.store.exemptedChannels ?? "";
    if (raw !== cachedExemptRaw) {
        cachedExemptRaw = raw;
        const next = new Set<string>();
        if (raw.length > 0) {
            for (const part of raw.split(",")) {
                const trimmed = part.trim();
                if (trimmed.length > 0) next.add(trimmed);
            }
        }
        cachedExemptSet = next;
    }
    return cachedExemptSet;
}

function isChannelExempted(channel: Channel): boolean {
    if (settings.store.ignoreGroupDms && channel.isGroupDM()) return true;
    const set = getExemptSet();
    return set.size > 0 && set.has(channel.id);
}

const countedChannels = new Set<string>();
// track channels that were manually cleared and the message ID at time of clear
const clearedChannels = new Map<string, string>();
// listeners for when a channel is cleared or un-cleared (thororen is this allowed lolz)
const clearedChannelListeners = new Set<(channelId: string) => void>();
const clearedByChannel = new Map<string, Set<() => void>>();

let _booCount = 0;
let booNotifyQueued = false;
const listeners = new Set<(n: number) => void>();

export function getBooCount() {
    return _booCount;
}

export function setBooCount(n: number) {
    if (_booCount === n) return;
    _booCount = n;
    if (!booNotifyQueued && listeners.size > 0) {
        booNotifyQueued = true;
        queueMicrotask(() => {
            booNotifyQueued = false;
            for (const l of listeners) l(_booCount);
        });
    }
}

export function onBooCountChange(cb: (n: number) => void) {
    listeners.add(cb);
    return () => {
        listeners.delete(cb);
    };
}

export function onClearedChannelChange(cb: (channelId: string) => void) {
    clearedChannelListeners.add(cb);
    return () => {
        clearedChannelListeners.delete(cb);
    };
}

function notifyClearedChannel(channelId: string) {
    const perCh = clearedByChannel.get(channelId);
    if (perCh) {
        for (const cb of perCh) cb();
    }
    for (const listener of clearedChannelListeners) {
        listener(channelId);
    }
}

function subscribeClearedChannel(channelId: string, cb: () => void) {
    let set = clearedByChannel.get(channelId);
    if (!set) {
        set = new Set();
        clearedByChannel.set(channelId, set);
    }
    set.add(cb);
    return () => {
        set!.delete(cb);
        if (set!.size === 0) clearedByChannel.delete(channelId);
    };
}

export function getGhostedChannels(): string[] {
    return Array.from(countedChannels);
}

export function clearChannelFromGhost(channelId: string): void {
    if (!countedChannels.has(channelId)) {
        return;
    }
    countedChannels.delete(channelId);
    setBooCount(getBooCount() - 1);

    // so we can detect new messages from the other person
    const lastMessage = MessageStore.getMessages(channelId)?.last();
    if (lastMessage) {
        clearedChannels.set(channelId, lastMessage.id);
    }

    // notify all listeners that this channel was cleared
    notifyClearedChannel(channelId);
}

export function isChannelCleared(channelId: string): boolean {
    return clearedChannels.has(channelId);
}

const ChannelWrapperStyles = findCssClassesLazy("muted", "wrapper");

function getTimestampMs(ts: Message["timestamp"] | undefined): number {
    if (ts == null) return 0;
    if (typeof ts === "number") return ts;
    if (typeof (ts as any).valueOf === "function") {
        const val = (ts as any).valueOf();
        if (typeof val === "number") return val;
    }
    return new Date(ts as any).getTime();
}

export function Boo({ channel }: { channel: Channel; }) {
    const { id } = channel;

    const currentUserId = AuthenticationStore.getId() ?? UserStore.getCurrentUser()?.id;
    const lastMessage: Message | undefined = useStateFromStores(
        [MessageStore],
        () => MessageStore.getMessages(id)?.last(),
        [id]
    );

    const isCleared = React.useSyncExternalStore(
        React.useCallback(cb => subscribeClearedChannel(id, cb), [id]),
        () => clearedChannels.has(id)
    );

    const isDataProcessed = !!lastMessage && !!currentUserId;
    const isCurrentUser = isDataProcessed ? lastMessage.author.id === currentUserId : null;
    const containsQuestionMark = isDataProcessed && !isCurrentUser && lastMessage.content.includes("?");

    const maxInactiveMs = settings.store.maxInactiveTimeMs;
    const lastMessageTimestampMs = isDataProcessed && maxInactiveMs > 0 ? getTimestampMs(lastMessage.timestamp) : 0;
    const isInactive = isDataProcessed && maxInactiveMs > 0 && Number.isFinite(lastMessageTimestampMs) && Date.now() - lastMessageTimestampMs > maxInactiveMs;
    const isExempted = isDataProcessed && isChannelExempted(channel);

    useEffect(() => {
        if (!isDataProcessed) return;

        let wasManuallyCleared = clearedChannels.has(id);

        // if manually cleared, check if there's a NEW message from the other person
        if (wasManuallyCleared && !isCurrentUser) {
            const clearedAtMessageId = clearedChannels.get(id);
            const currentLastMessageId = lastMessage?.id;

            // if it's the same message, stay cleared (don't re-ghost)
            if (clearedAtMessageId === currentLastMessageId) {
                return;
            }

            // if there's a NEW message from the OTHER person, remove from cleared state
            // so it can be re-ghosted
            if (currentLastMessageId !== clearedAtMessageId) {
                clearedChannels.delete(id);
                wasManuallyCleared = false;
                notifyClearedChannel(id);
            }
        }

        // if the current user responded, clear all tracking
        if (isCurrentUser) {
            if (countedChannels.has(id)) {
                countedChannels.delete(id);
                setBooCount(getBooCount() - 1);
            }
            if (clearedChannels.has(id)) {
                clearedChannels.delete(id);
            }
            return;
        }

        // if exempted or bot (if setting enabled), remove from ghost tracking
        if (isExempted || (settings.store.ignoreBots && lastMessage?.author.bot) || isInactive) {
            if (countedChannels.has(id)) {
                countedChannels.delete(id);
                setBooCount(getBooCount() - 1);
            }
            return;
        }

        // if manually cleared, don't add back to ghost count
        if (wasManuallyCleared) {
            return;
        }

        // normal ghosting logic: last message is from other person
        if (!countedChannels.has(id)) {
            countedChannels.add(id);
            setBooCount(getBooCount() + 1);
        }
    }, [isCurrentUser, isDataProcessed, isExempted, id, lastMessage?.id, isInactive]);

    if (!isDataProcessed || isCurrentUser || isExempted || isCleared || (settings.store.ignoreBots && lastMessage.author.bot) || isInactive)
        return null;

    if (!settings.store.showDmIcons) return null;

    return (
        <div className={cl("icon", ChannelWrapperStyles.wrapper)}>
            <IconGhost fill={containsQuestionMark ? "#ff8000" : "currentColor"} />
        </div>
    );
}
