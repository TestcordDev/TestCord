/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMemberStore, GuildStore, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    showToast: {
        type: OptionType.BOOLEAN,
        description: "Show a notification when a forced nickname is removed",
        default: true,
    }
});

// Anti-loop: track guilds we're currently resetting to avoid infinite loops
// (our own PATCH will trigger GUILD_MEMBER_UPDATE with nick null, which is fine, but we avoid duplicates)
const resettingGuilds = new Set<string>();
const forbiddenGuilds = new Set<string>();
const knownNicks = new Map<string, string | null>();
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

function scheduleTimer(fn: () => void, ms: number) {
    const id = setTimeout(() => {
        pendingTimers.delete(id);
        fn();
    }, ms);
    pendingTimers.add(id);
}

function clearPendingTimers() {
    for (const id of pendingTimers) clearTimeout(id);
    pendingTimers.clear();
}

function seedKnownNicks() {
    knownNicks.clear();
    forbiddenGuilds.clear();
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;

    const guilds = GuildStore.getGuilds();
    if (!guilds) return;

    for (const guildId in guilds) {
        const member = GuildMemberStore.getMember(guildId, currentUserId);
        if (member) {
            knownNicks.set(guildId, member.nick ?? null);
        }
    }
}

async function resetNick(guildId: string, forcedNick: string) {
    if (resettingGuilds.has(guildId) || forbiddenGuilds.has(guildId)) return;
    resettingGuilds.add(guildId);

    try {
        // Method 1: "Edit Server Profile" endpoint (no permission required)
        // This is exactly what Discord calls when you click "Reset Nickname" in settings
        try {
            await RestAPI.patch({
                url: `/users/@me/guilds/${guildId}/profile`,
                body: { nick: null }
            });

            knownNicks.set(guildId, null);
            if (settings.store.showToast) {
                showToast(`AntiNickname: nickname "${forcedNick}" removed`, Toasts.Type.SUCCESS);
            }
            return; // success, no need for fallback
        } catch {
            // If it fails (e.g. server without server profiles), try method 2
        }

        // Method 2: direct PATCH on the member (works if you have "Change Nickname" permission)
        await RestAPI.patch({
            url: `/guilds/${guildId}/members/@me`,
            body: { nick: "" }
        });

        knownNicks.set(guildId, null);
        if (settings.store.showToast) {
            showToast(`AntiNickname: nickname "${forcedNick}" removed`, Toasts.Type.SUCCESS);
        }
    } catch (err: any) {
        const status = err?.status ?? err?.httpStatus;
        if (status === 403) {
            forbiddenGuilds.add(guildId);
        }
        console.warn(`[AntiNickname] Failed to reset nickname on ${guildId}:`, err);
        if (settings.store.showToast) {
            showToast(`AntiNickname: failed to reset nickname (${status ?? "?"})`, Toasts.Type.FAILURE);
        }
    } finally {
        // Release the lock after 2s to allow a future reset if re-nicknamed
        scheduleTimer(() => resettingGuilds.delete(guildId), 2000);
    }
}

export default definePlugin({
    id: "AntiNickname",
    name: "AntiNickname",
    description: "Automatically resets any nickname forcefully assigned to you in a server. Works even without admin permissions.",
    tags: ["Appearance", "Privacy", "Nightcord"],
    authors: [{ name: "Nightcord", id: 0n }],
    enabledByDefault: false,
    settings,

    flux: {
        CONNECTION_OPEN() {
            seedKnownNicks();
        },

        GUILD_MEMBER_UPDATE({ guildId, user, nick }: {
            guildId?: string;
            user?: { id?: string; };
            nick?: string | null;
        }) {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId || !guildId || user?.id !== currentUserId) return;
            if (forbiddenGuilds.has(guildId)) return;

            const currentNick = nick ?? null;

            // If no prevNick was recorded yet (lazy-loaded guild member), record current nick instead of wiping pre-existing server nicknames
            if (!knownNicks.has(guildId)) {
                knownNicks.set(guildId, currentNick);
                return;
            }

            const prevNick = knownNicks.get(guildId);
            knownNicks.set(guildId, currentNick);

            // nick null or empty = already reset (by us or the admin), nothing to do
            if (!currentNick) return;

            // If the nickname didn't change (e.g. server tag, role, avatar decoration updated), do nothing
            if (prevNick === currentNick) return;

            // Someone forced a nick on us — reset immediately
            scheduleTimer(() => void resetNick(guildId, currentNick), 300);
        }
    },

    start() {
        seedKnownNicks();
    },

    stop() {
        clearPendingTimers();
        resettingGuilds.clear();
        forbiddenGuilds.clear();
        knownNicks.clear();
    }
});
