/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addContextMenuPatch, removeContextMenuPatch } from "@api/ContextMenu";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { Alerts, Menu, RestAPI, Toasts } from "@webpack/common";

const GuildStoreModule = findByPropsLazy("getGuilds");
const PACE_DELAY_MS = 300;
const MAX_RETRIES = 3;

let shouldAbort = false;
let isRunning = false;
let pendingTimeout: ReturnType<typeof setTimeout> | null = null;
let pendingResolve: (() => void) | null = null;

function waitAbortable(ms: number): Promise<void> {
    if (shouldAbort) return Promise.resolve();
    return new Promise(resolve => {
        pendingResolve = resolve;
        pendingTimeout = setTimeout(() => {
            pendingTimeout = null;
            pendingResolve = null;
            resolve();
        }, ms);
    });
}

function cancelWait() {
    if (pendingTimeout !== null) {
        clearTimeout(pendingTimeout);
        pendingTimeout = null;
    }
    pendingResolve?.();
    pendingResolve = null;
}

function MuteIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
        </svg>
    );
}

function UnmuteIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM16 6.5v2.21c1.48.73 2.5 2.25 2.5 4.02 0 1.77-1.02 3.29-2.5 4.03v2.21c2.47-.83 4.5-3.24 4.5-6.24s-2.03-5.41-4.5-6.24z" />
        </svg>
    );
}

async function setAllGuildsMuted(muted: boolean) {
    if (isRunning) {
        Toasts.show({
            message: "Mute/unmute operation is already in progress.",
            type: Toasts.Type.MESSAGE,
            id: Toasts.genId(),
        });
        return;
    }

    const guilds = GuildStoreModule.getGuilds() ?? {};
    const guildIds = Object.keys(guilds);
    const label = muted ? "Muting" : "Unmuting";

    isRunning = true;
    shouldAbort = false;

    Toasts.show({
        message: `${label} all servers…`,
        type: Toasts.Type.MESSAGE,
        id: Toasts.genId(),
    });

    let count = 0;
    try {
        for (let i = 0; i < guildIds.length; i++) {
            if (shouldAbort) break;
            const id = guildIds[i];

            for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
                if (shouldAbort) break;
                try {
                    await RestAPI.patch({
                        url: `/users/@me/guilds/${id}/settings`,
                        body: { muted },
                    });
                    count++;
                    break;
                } catch (e: any) {
                    const retryAfter = e?.body?.retry_after ?? e?.retry_after;
                    if ((e?.status === 429 || typeof retryAfter === "number") && attempt < MAX_RETRIES) {
                        const waitMs = typeof retryAfter === "number" && retryAfter > 0
                            ? Math.ceil(retryAfter * 1000) + 100
                            : 1500;
                        await waitAbortable(waitMs);
                        continue;
                    }
                    console.warn(`[MuteUnmuteServers] Error ${label.toLowerCase()} ${id}:`, e);
                    break;
                }
            }

            if (i < guildIds.length - 1 && !shouldAbort) {
                await waitAbortable(PACE_DELAY_MS);
            }
        }
    } finally {
        isRunning = false;
    }

    if (!shouldAbort) {
        Toasts.show({
            message: `${label} done! ${count}/${guildIds.length} servers updated.`,
            type: Toasts.Type.SUCCESS,
            id: Toasts.genId(),
        });
    }
}

function confirmSetAllGuildsMuted(muted: boolean) {
    const guildCount = Object.keys(GuildStoreModule.getGuilds() ?? {}).length;
    const actionWord = muted ? "Mute" : "Unmute";
    Alerts.show({
        title: `${actionWord} All Servers`,
        body: `Are you sure you want to ${actionWord.toLowerCase()} all ${guildCount} servers?`,
        confirmText: `${actionWord} All`,
        cancelText: "Cancel",
        onConfirm: () => {
            void setAllGuildsMuted(muted);
        },
    });
}

const guildContextPatch = (children: any, { guild }: { guild?: any }) => {
    if (!children || !Array.isArray(children) || !guild) return;
    try {
        children.splice(-1, 0, (
            <Menu.MenuGroup key="tc-muteunmuteservers-group">
                <Menu.MenuItem
                    id="tc-muteunmuteservers-mute-all"
                    label="Mute all servers"
                    icon={() => <MuteIcon />}
                    action={() => confirmSetAllGuildsMuted(true)}
                />
                <Menu.MenuItem
                    id="tc-muteunmuteservers-unmute-all"
                    label="Unmute all servers"
                    icon={() => <UnmuteIcon />}
                    action={() => confirmSetAllGuildsMuted(false)}
                />
            </Menu.MenuGroup>
        ));
    } catch (e) {
        console.error("[MuteUnmuteServers] Context menu patch error:", e);
    }
};

export default definePlugin({
    id: "MuteUnmuteServers",
    name: "MuteUnmuteServers",
    description: "Mute or unmute all your servers at once via right-click context menu.",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["ContextMenuAPI"],

    start() {
        shouldAbort = false;
        addContextMenuPatch("guild-context", guildContextPatch);
        addContextMenuPatch("guild-header-popout", guildContextPatch);
    },

    stop() {
        shouldAbort = true;
        cancelWait();
        removeContextMenuPatch("guild-context", guildContextPatch);
        removeContextMenuPatch("guild-header-popout", guildContextPatch);
    },
});
