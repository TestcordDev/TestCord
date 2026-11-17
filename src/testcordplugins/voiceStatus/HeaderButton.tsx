/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { HeaderBarButton } from "@api/HeaderBar";
import { ContextMenuApi, Menu } from "@webpack/common";

import { getStatus } from "./api";
import { cleanHere, findPin, getMyChannel, pinHere, resolvePin, startQueue, stopQueue, toggleEnabled, unpin, useEngine } from "./engine";
import { openUI } from "./notify";
import { settings } from "./settings";
import { getData } from "./store";
import { isGuildVoice, rawChannel } from "./stores";

export function VoiceIcon({ className }: { className?: string; }) {
    return (
        <svg className={className} width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5V16H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
            <path d="M8 9v3M12 8v5M16 10v1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

const short = (s: string, n = 40) => (s.length > n ? s.slice(0, n) + "…" : s);

function QuickMenu() {
    useEngine();
    const d = getData();
    const my = getMyChannel();
    const ch = rawChannel(my);
    const channelId = isGuildVoice(ch) && my ? my : null;
    const cur = channelId ? getStatus(channelId) : null;

    const here = findPin("channel", channelId);
    const everywhere = findPin("global", null);
    const pinnedHere = !!here && here.text !== null;
    const cleanHereOn = !!here && here.text === null;
    const pinnedAll = !!everywhere && everywhere.text !== null;
    const cleanAll = !!everywhere && everywhere.text === null;
    const validItems = d.queue.items.filter(i => i.text.trim()).length;

    return (
        <Menu.Menu navId="vc-voicestatus" onClose={ContextMenuApi.closeContextMenu} aria-label="Voice Status">
            <Menu.MenuGroup label={channelId && ch ? `🔊 ${short(ch.name, 28)}` : "Not in a voice channel"}>
                <Menu.MenuItem id="vs-cur" label={cur ? `Status: ${short(cur)}` : "No status set"} disabled />
            </Menu.MenuGroup>
            <Menu.MenuSeparator />

            <Menu.MenuCheckboxItem id="vs-pin" label="📌 Pin Current Status" checked={pinnedHere} disabled={!channelId}
                action={() => { if (channelId) pinnedHere ? unpin("channel", channelId) : pinHere("channel", channelId); }} />
            <Menu.MenuCheckboxItem id="vs-clean" label="🧹 Keep Status Empty" checked={cleanHereOn} disabled={!channelId}
                action={() => { if (channelId) cleanHereOn ? unpin("channel", channelId) : cleanHere("channel", channelId); }} />
            <Menu.MenuCheckboxItem id="vs-queue" label={`🔁 Status Queue${validItems ? ` (${validItems})` : ""}`} checked={d.queue.active}
                disabled={!d.queue.active && !validItems} action={() => (d.queue.active ? stopQueue() : startQueue())} />
            <Menu.MenuSeparator />

            <Menu.MenuItem id="vs-all" label="All My Voice Channels">
                <Menu.MenuCheckboxItem id="vs-all-pin" label="📌 Pin Current Status Everywhere" checked={pinnedAll} disabled={!channelId && !pinnedAll}
                    action={() => { if (pinnedAll) unpin("global", null); else if (channelId) pinHere("global", channelId); }} />
                <Menu.MenuCheckboxItem id="vs-all-clean" label="🧹 Keep Empty Everywhere" checked={cleanAll} disabled={!channelId && !cleanAll}
                    action={() => { if (cleanAll) unpin("global", null); else if (channelId) cleanHere("global", channelId); }} />
            </Menu.MenuItem>
            <Menu.MenuSeparator />

            <Menu.MenuItem id="vs-open" label="Open Panel…" action={() => openUI()} />
            <Menu.MenuCheckboxItem id="vs-enabled" label="Plugin Enabled" checked={d.enabled} action={() => toggleEnabled(!d.enabled)} />
        </Menu.Menu>
    );
}

export function VoiceStatusHeaderButton() {
    useEngine();
    const d = getData();
    const my = getMyChannel();
    const guard = resolvePin(my);
    const mode = !d.enabled ? "off" : guard ? (guard.text === null ? "clean" : "pin") : d.queue.active ? "queue" : "idle";
    const icon = mode === "pin" ? "📌" : mode === "clean" ? "🧹" : mode === "queue" ? "🔁" : "";
    const tip = { off: "disabled", pin: "status pinned", clean: "kept empty", queue: "queue running", idle: "" }[mode];

    return (
        <div className="vc-vs-hb" data-mode={settings.store.buttonIndicator ? mode : "idle"}>
            <HeaderBarButton
                tooltip={`Voice Status${tip ? ` · ${tip}` : ""}`}
                icon={VoiceIcon}
                onClick={(e: React.MouseEvent) => ContextMenuApi.openContextMenu(e, () => <QuickMenu />)}
                onContextMenu={() => openUI()}
            />
            {settings.store.buttonIndicator && icon && <span className="vc-vs-hb-badge">{icon}</span>}
        </div>
    );
}
