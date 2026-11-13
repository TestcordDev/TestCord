/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { GuildMember, Role } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import { FluxDispatcher, GuildMemberStore, GuildRoleStore, GuildStore, Toasts, UserStore } from "@webpack/common";

const VoiceStateStore = findStoreLazy("VoiceStateStore");

const alarm = "https://www.myinstants.com/media/sounds/tmp_7901-951678082.mp3";
let audioElement: HTMLAudioElement | null = null;

export default definePlugin({
    id: "AntiMod",
    name: "AntiMod",
    description: "Alerts you with a sound and toast whenever someone with staff or mod permissions joins your voice channel.",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.dot],
    start() { FluxDispatcher.subscribe("VOICE_STATE_UPDATES", cb); },
    stop() {
        FluxDispatcher.unsubscribe("VOICE_STATE_UPDATES", cb);
        if (audioElement) {
            audioElement.pause();
            audioElement.src = "";
            audioElement = null;
        }
    }
});

const avoidPermission: bigint[] = [
    (BigInt(1) << 3n),
    (BigInt(1) << 2n),
    (BigInt(1) << 1n),
    (BigInt(1) << 24n),
    (BigInt(1) << 22n),
    (BigInt(1) << 23n),
    (BigInt(1) << 7n),
    (BigInt(1) << 5n),
    (BigInt(1) << 28n),
    (BigInt(1) << 40n),
    (BigInt(1) << 4n),
];

const cb = (e: { voiceStates?: any[]; }) => {
    const myId = UserStore.getCurrentUser()?.id;
    if (!myId) return;

    const alertedUsers = new Set<string>();

    for (const state of e?.voiceStates ?? []) {
        if (!state?.channelId || !state?.guildId || !state.userId) continue;
        if (state.userId === myId || alertedUsers.has(state.userId)) continue;
        if (state.channelId === state.oldChannelId) continue;

        const channelVoiceStates = VoiceStateStore?.getVoiceStatesForChannel?.(state.channelId) ?? {};
        if (!Object.prototype.hasOwnProperty.call(channelVoiceStates, myId)) continue;

        const guild = GuildStore.getGuild(state.guildId);
        let isMod = guild?.ownerId === state.userId;

        if (!isMod) {
            const member = GuildMemberStore.getMember(state.guildId, state.userId);
            if (!member) continue;

            const roles = getSortedRoles(state.guildId, member);
            for (const role of roles) {
                const perms = BigInt(role.permissions);
                if (avoidPermission.some(permission => (perms & permission) === permission)) {
                    isMod = true;
                    break;
                }
            }
        }

        if (isMod) {
            alertedUsers.add(state.userId);
            Toasts.show({
                message: `MOD ALERT  ${state.userId} detected`,
                id: "Vc-permissions",
                type: Toasts.Type.FAILURE,
                options: {
                    position: Toasts.Position.BOTTOM,
                }
            });
            audio();
        }
    }
};

function getSortedRoles(guildId: string, member: GuildMember): Role[] {
    const roles = GuildRoleStore?.getRolesSnapshot?.(guildId) ?? {};

    return [...(member.roles ?? []), guildId]
        .map(id => roles[id])
        .filter((r): r is Role => Boolean(r))
        .sort((a, b) => b.position - a.position);
}

function audio() {
    if (!audioElement) {
        audioElement = document.createElement("audio");
        audioElement.src = alarm;
        audioElement.volume = 1;
    }
    audioElement.currentTime = 0;
    audioElement.play().catch(() => { });
}
