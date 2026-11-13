/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import type { VoiceState as WebpackVoiceState } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import { RestAPI, Toasts, UserStore } from "@webpack/common";

const VoiceChannelUtils = findByPropsLazy("getVoiceChannelId");

const userJoinCounts = new Map<string, number>();
const userTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
const deleteTimeouts = new Set<ReturnType<typeof setTimeout>>();
const bannedUsers = new Set<string>();
let banQueue = Promise.resolve();
let lastUserChannelId: string | null = null;
let pluginActive = false;

const settings = definePluginSettings({
    isEnabled: {
        description: "Enable automatic banning of users who spam rejoin voice channels",
        type: OptionType.BOOLEAN,
        default: true
    },
    targetChannelId: {
        description: "Target voice channel ID to monitor (leave empty to use current VC)",
        type: OptionType.STRING,
        default: ""
    },
    joinThreshold: {
        description: "Number of joins before triggering ban",
        type: OptionType.NUMBER,
        default: 3,
        min: 2,
        max: 10
    },
    resetTimeMinutes: {
        description: "Minutes before resetting user's join count",
        type: OptionType.NUMBER,
        default: 1,
        min: 1,
        max: 10
    },
    silentDelete: {
        description: "Automatically delete ban/unban command messages",
        type: OptionType.BOOLEAN,
        default: true
    }
});

function scheduleMessageDelete(channelId: string, messageId: string) {
    const timer = setTimeout(() => {
        deleteTimeouts.delete(timer);
        RestAPI.del({
            url: `/channels/${channelId}/messages/${messageId}`
        }).catch(console.error);
    }, 1500);
    deleteTimeouts.add(timer);
}

async function executeBan(channelId: string, userId: string): Promise<void> {
    if (!pluginActive || bannedUsers.has(userId)) return;

    const banOperation = banQueue.then(async () => {
        if (!pluginActive || bannedUsers.has(userId)) return;

        if (!(Vencord.Plugins.plugins.vcOwnerDetector as any)?.settings?.store?.amivcowner) {
            console.warn("Cannot ban user: VC owner permissions not detected");
            return;
        }

        bannedUsers.add(userId);

        Toasts.show({
            message: `Auto-banning user ${userId} for voice channel spam`,
            id: "voice-auto-ban",
            type: Toasts.Type.FAILURE,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });

        try {
            const unbanResponse = await RestAPI.post({
                url: `/channels/${channelId}/messages`,
                body: {
                    content: `!voice-unban ${userId}`,
                    nonce: Math.random().toString(36).slice(2, 11)
                }
            });

            if (settings.store.silentDelete && unbanResponse?.body?.id) {
                scheduleMessageDelete(channelId, unbanResponse.body.id);
            }

            await sleep(1000);
            if (!pluginActive) return;

            const banResponse = await RestAPI.post({
                url: `/channels/${channelId}/messages`,
                body: {
                    content: `!voice-ban ${userId}`,
                    nonce: Math.random().toString(36).slice(2, 11)
                }
            });

            if (settings.store.silentDelete && banResponse?.body?.id) {
                scheduleMessageDelete(channelId, banResponse.body.id);
            }

            console.log(`Successfully banned user ${userId} for voice channel spam`);
        } catch (error) {
            console.error("Failed to ban user:", error);
            bannedUsers.delete(userId);
        }
    });

    banQueue = banOperation.then(() =>
        sleep(2000)
    );

    await banOperation;
}

function scheduleDecayTimer(userId: string): void {
    const existing = userTimeouts.get(userId);
    if (existing) clearTimeout(existing);

    const timeout = setTimeout(() => {
        resetUserCount(userId);
    }, settings.store.resetTimeMinutes * 60 * 1000);

    userTimeouts.set(userId, timeout);
}

function resetUserCount(userId: string): void {
    const timeout = userTimeouts.get(userId);
    if (timeout) {
        clearTimeout(timeout);
        userTimeouts.delete(userId);
    }

    const currentCount = userJoinCounts.get(userId) || 0;
    if (currentCount <= 1) {
        userJoinCounts.delete(userId);
    } else {
        userJoinCounts.set(userId, currentCount - 1);
        if (pluginActive) {
            scheduleDecayTimer(userId);
        }
    }
}

function handleUserVoiceActivity(userId: string, channelId: string): void {
    if (!pluginActive || bannedUsers.has(userId)) return;

    const currentCount = userJoinCounts.get(userId) || 0;
    const newCount = currentCount + 1;
    userJoinCounts.set(userId, newCount);

    console.log(`User ${userId} voice activity count: ${newCount}`);

    if (!userTimeouts.has(userId)) {
        scheduleDecayTimer(userId);
    }

    if (newCount >= settings.store.joinThreshold) {
        void executeBan(channelId, userId);
    }
}

export default definePlugin({
    id: "retardExterminator",
    aliases: ["rPunisher"],
    name: "RetardExterminator",
    description: "Automatically bans users who spam rejoin voice channels",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.dot],
    settings,

    start() {
        pluginActive = true;
        lastUserChannelId = VoiceChannelUtils.getVoiceChannelId?.() ?? null;
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: WebpackVoiceState[]; }) {
            if (!pluginActive || !settings.store.isEnabled) return;

            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return;

            voiceStates.forEach(state => {
                const { userId, channelId, oldChannelId } = state;

                if (userId === currentUserId) {
                    if (channelId !== lastUserChannelId) {
                        lastUserChannelId = channelId ?? null;
                    }
                    return;
                }

                const targetChannelId = settings.store.targetChannelId ||
                    VoiceChannelUtils.getVoiceChannelId();

                if (!targetChannelId) return;
                if (channelId === targetChannelId && oldChannelId !== targetChannelId) {
                    handleUserVoiceActivity(userId, targetChannelId);
                }
            });
        }
    },

    stop() {
        pluginActive = false;
        lastUserChannelId = null;
        userTimeouts.forEach(timeout => clearTimeout(timeout));
        userTimeouts.clear();
        deleteTimeouts.forEach(timeout => clearTimeout(timeout));
        deleteTimeouts.clear();
        userJoinCounts.clear();
        bannedUsers.clear();
    }
});
