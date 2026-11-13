/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, HeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelStore, FluxDispatcher, React, RelationshipStore, RestAPI, Toasts, UserStore } from "@webpack/common";

const log = new Logger("DMAway");

const settings = definePluginSettings({
    message: {
        type: OptionType.STRING,
        description: "Auto-reply message sent to DMs while you're away",
        default: "I'm away right now, I'll get back to you soon.",
    },
    idleMinutes: {
        type: OptionType.NUMBER,
        description: "Minutes of inactivity before auto-reply triggers (0 = manual toggle only)",
        default: 0,
        onChange: resetIdle,
    },
    cooldownMinutes: {
        type: OptionType.NUMBER,
        description: "Don't reply to the same person more than once per N minutes",
        default: 30,
    },
});

let afkEnabled = false;
let autoAfk = false;
const replied = new Map<string, number>();
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let _setEnabled: ((v: boolean) => void) | null = null;
let lastActivityReset = 0;

function resetIdle() {
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    if (settings.store.idleMinutes > 0 && !afkEnabled) {
        idleTimer = setTimeout(() => {
            idleTimer = null;
            afkEnabled = true;
            autoAfk = true;
            _setEnabled?.(true);
            Toasts.show({
                message: "Away — auto-replying to DMs",
                type: Toasts.Type.SUCCESS,
                id: Toasts.genId(),
            });
        }, settings.store.idleMinutes * 60 * 1000);
    }
}

function handleUserActivity() {
    if (settings.store.idleMinutes <= 0) return;
    const now = Date.now();
    if (!autoAfk && now - lastActivityReset < 5000) return;
    lastActivityReset = now;
    if (autoAfk) {
        afkEnabled = false;
        autoAfk = false;
        replied.clear();
        _setEnabled?.(false);
    }
    resetIdle();
}

function onIdleEvent(event: { idle?: boolean; }) {
    if (event?.idle === false) {
        handleUserActivity();
    }
}

async function onMessage({ message, channelId, optimistic }: any) {
    if (optimistic || !afkEnabled || !message?.author?.id) return;
    if (message.author.bot || message.author.system) return;
    if (message.type != null && message.type !== 0 && message.type !== 19) return;

    const me = UserStore.getCurrentUser();
    if (!me || message.author.id === me.id) return;
    if (RelationshipStore?.isBlocked?.(message.author.id)) return;

    const targetChannelId = channelId ?? message.channel_id;
    const channel = targetChannelId ? ChannelStore.getChannel(targetChannelId) : null;
    if (!channel || channel.type !== ChannelType.DM) return;

    const now = Date.now();
    const lastReplied = replied.get(message.author.id);
    if (lastReplied && now - lastReplied < settings.store.cooldownMinutes * 60 * 1000) return;

    replied.set(message.author.id, now);

    try {
        await RestAPI.post({
            url: `/channels/${channel.id}/messages`,
            body: { content: settings.store.message },
        });
    } catch (e) {
        log.error("Failed to send auto-reply:", e);
    }
}

function MoonIcon({ active }: { active: boolean; }) {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill={active ? "var(--brand-500)" : "currentColor"}>
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
    );
}

function AfkButton() {
    const [enabled, setEnabled] = React.useState(afkEnabled);
    _setEnabled = setEnabled;

    function toggle() {
        afkEnabled = !afkEnabled;
        autoAfk = false;
        setEnabled(afkEnabled);
        replied.clear();
        if (!afkEnabled) {
            resetIdle();
        } else if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
        Toasts.show({
            message: afkEnabled ? "Away — auto-replying to DMs" : "Away OFF",
            type: afkEnabled ? Toasts.Type.SUCCESS : Toasts.Type.MESSAGE,
            id: Toasts.genId(),
        });
    }

    return (
        <HeaderBarButton
            icon={() => <MoonIcon active={enabled} />}
            tooltip={enabled ? "Away: ON (click to disable)" : "Away: OFF (click to enable)"}
            onClick={toggle}
        />
    );
}

export default definePlugin({
    id: "DMAway",
    name: "DMAway",
    description: "Auto-replies to DMs when idle or manually toggled. Click the moon icon in the header to toggle.",
    authors: [{ name: "Sharp", id: 0n }],
    tags: ["Utility", "Notifications"],
    dependencies: ["HeaderBarAPI"],
    settings,

    start() {
        addHeaderBarButton("dmaway-btn", () => <AfkButton />, 8);
        FluxDispatcher.subscribe("MESSAGE_CREATE", onMessage);
        FluxDispatcher.subscribe("IDLE", onIdleEvent);
        window.addEventListener("keydown", handleUserActivity, { passive: true });
        window.addEventListener("pointerdown", handleUserActivity, { passive: true });
        resetIdle();
    },

    stop() {
        removeHeaderBarButton("dmaway-btn");
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessage);
        FluxDispatcher.unsubscribe("IDLE", onIdleEvent);
        window.removeEventListener("keydown", handleUserActivity);
        window.removeEventListener("pointerdown", handleUserActivity);
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
        afkEnabled = false;
        autoAfk = false;
        lastActivityReset = 0;
        replied.clear();
        _setEnabled = null;
    },
});
