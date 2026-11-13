/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import {
    ChannelStore,
    Constants,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    UserStore,
    VoiceStateStore,
} from "@webpack/common";

const logger = new Logger("AutoUnmute");

interface VoiceState {
    userId: string;
    channelId?: string;
    oldChannelId?: string;
    guildId?: string;
    deaf: boolean;
    mute: boolean;
    selfDeaf: boolean;
    selfMute: boolean;
    selfStream: boolean;
    selfVideo: boolean;
    sessionId: string;
    suppress: boolean;
    requestToSpeakTimestamp: string | null;
}

interface GuildUnmuteState {
    inFlight: boolean;
    cooldownUntil: number;
    failures: number;
    timer: ReturnType<typeof setTimeout> | null;
    pendingBody: { mute?: false; deaf?: false; };
}

const COOLDOWN_MS = 2000;
const FORBIDDEN_BACKOFF_MS = 60_000;
const guildStates = new Map<string, GuildUnmuteState>();

function getGuildState(guildId: string): GuildUnmuteState {
    let entry = guildStates.get(guildId);
    if (!entry) {
        entry = {
            inFlight: false,
            cooldownUntil: 0,
            failures: 0,
            timer: null,
            pendingBody: {},
        };
        guildStates.set(guildId, entry);
    }
    return entry;
}

function scheduleGuildPatch(guildId: string, body: { mute?: false; deaf?: false; }) {
    const entry = getGuildState(guildId);
    if (body.mute === false) entry.pendingBody.mute = false;
    if (body.deaf === false) entry.pendingBody.deaf = false;

    if (entry.inFlight || entry.timer !== null) return;

    const delay = Math.max(100, entry.cooldownUntil - Date.now());
    entry.timer = setTimeout(async () => {
        entry.timer = null;

        const currentUserId = UserStore.getCurrentUser()?.id;
        if (!currentUserId || entry.inFlight) return;
        if (Date.now() < entry.cooldownUntil) {
            if (entry.pendingBody.mute === false || entry.pendingBody.deaf === false) {
                scheduleGuildPatch(guildId, {});
            }
            return;
        }

        const liveState = VoiceStateStore.getVoiceStateForUser(currentUserId);
        if (!liveState?.channelId || liveState.guildId !== guildId) {
            entry.pendingBody = {};
            return;
        }

        const patchBody: { mute?: false; deaf?: false; } = {};
        if (entry.pendingBody.mute === false && liveState.mute && !liveState.selfMute) {
            patchBody.mute = false;
        }
        if (entry.pendingBody.deaf === false && liveState.deaf && !liveState.selfDeaf) {
            patchBody.deaf = false;
        }
        entry.pendingBody = {};

        if (patchBody.mute === undefined && patchBody.deaf === undefined) return;

        entry.inFlight = true;
        try {
            await RestAPI.patch({
                url: Constants.Endpoints.GUILD_MEMBER(guildId, currentUserId),
                body: patchBody,
            });
            entry.failures = 0;
            entry.cooldownUntil = Date.now() + COOLDOWN_MS;
        } catch (err: unknown) {
            entry.failures++;
            const e = err as { status?: number; httpStatus?: number; body?: { retry_after?: number; }; retry_after?: number; } | null;
            const status = e?.status ?? e?.httpStatus;
            if (status === 403 || status === 404) {
                entry.cooldownUntil = Date.now() + FORBIDDEN_BACKOFF_MS;
                entry.pendingBody = {};
            } else {
                if (status === 429) {
                    const retrySec = Number(e?.body?.retry_after ?? e?.retry_after);
                    const retryMs = Number.isFinite(retrySec) && retrySec > 0
                        ? retrySec * 1000
                        : Math.min(FORBIDDEN_BACKOFF_MS, 5000 * 2 ** (entry.failures - 1));
                    entry.cooldownUntil = Date.now() + retryMs;
                } else {
                    entry.cooldownUntil = Date.now() + Math.min(FORBIDDEN_BACKOFF_MS, 3000 * 2 ** (entry.failures - 1));
                }
                entry.pendingBody = { ...patchBody, ...entry.pendingBody };
            }
            logger.warn(`Failed to clear server mute/deaf in guild ${guildId} (status ${status ?? "unknown"})`, err);
        } finally {
            entry.inFlight = false;
            if (entry.pendingBody.mute === false || entry.pendingBody.deaf === false) {
                scheduleGuildPatch(guildId, {});
            }
        }
    }, delay);
}

export default definePlugin({
    id: "AutoUnmute",
    name: "AutoUnmute",
    description:
        "Automatically unmutes and undeafens when server mute/deafen occurs if you have permissions (no notifications)",
    tags: ["Voice", "Utility"],
    authors: [
        {
            name: "Bash",
            id: 1327483363518582784n,
        },
        TestcordDevs.x2b
    ],

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return;

            for (const state of voiceStates) {
                const { userId, channelId, guildId, mute, selfMute, deaf, selfDeaf } = state;
                if (userId !== currentUserId || !channelId || !guildId) continue;

                const channel = ChannelStore.getChannel(channelId);
                if (!channel) continue;

                const wantUnmute = mute && !selfMute && PermissionStore.can(PermissionsBits.MUTE_MEMBERS, channel);
                const wantUndeaf = deaf && !selfDeaf && PermissionStore.can(PermissionsBits.DEAFEN_MEMBERS, channel);
                if (!wantUnmute && !wantUndeaf) continue;

                scheduleGuildPatch(guildId, {
                    ...(wantUnmute ? { mute: false } : null),
                    ...(wantUndeaf ? { deaf: false } : null),
                });
            }
        },
    },

    start() {
        logger.info("AutoUnmute plugin initialized");
    },

    stop() {
        for (const entry of guildStates.values()) {
            if (entry.timer !== null) clearTimeout(entry.timer);
        }
        guildStates.clear();
        logger.info("AutoUnmute plugin stopped");
    },
});
