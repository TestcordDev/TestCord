/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { PermissionsBits, PermissionStore, SelectedChannelStore, UserStore } from "@webpack/common";

const MediaEngineActions = findByPropsLazy("toggleSelfMute");
const GuildVoiceActions = findByPropsLazy("setServerMute");

const SELF_MUTE_COOLDOWN_MS = 1000;
const SERVER_UNMUTE_COOLDOWN_MS = 3000;

let lastSelfMuteAt = 0;
let lastServerUnmuteAt = 0;

interface VoiceState {
    guildId?: string;
    channelId?: string;
    mute: boolean;
    selfMute: boolean;
    userId: string;
}

export default definePlugin({
    id: "AskMeToMute",
    name: "AskMeToMute",
    description: "Mute yourself when moderators server mute you, and automatically remove your server mute if you have permission.",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],

    stop() {
        lastSelfMuteAt = 0;
        lastServerUnmuteAt = 0;
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            if (!Array.isArray(voiceStates)) return;
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return;

            for (const state of voiceStates) {
                if (state?.userId !== currentUserId) continue;
                if (!state.channelId || SelectedChannelStore.getVoiceChannelId() !== state.channelId) continue;
                if (!state.guildId) continue;
                if (!(state.mute && !state.selfMute)) continue;

                const now = Date.now();
                if (now - lastSelfMuteAt >= SELF_MUTE_COOLDOWN_MS) {
                    lastSelfMuteAt = now;
                    MediaEngineActions?.toggleSelfMute?.({ playSoundEffect: true });
                }

                if (!PermissionStore.canWithPartialContext(PermissionsBits.MUTE_MEMBERS, { channelId: state.channelId })) continue;
                if (now - lastServerUnmuteAt < SERVER_UNMUTE_COOLDOWN_MS) continue;

                lastServerUnmuteAt = now;
                Promise.resolve(GuildVoiceActions?.setServerMute?.(state.guildId, state.userId, false)).catch(err => {
                    console.error("[AskMeToMute] Failed to remove server mute:", err);
                });
            }
        }
    }
});
