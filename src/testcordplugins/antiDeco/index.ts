/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { AuthenticationStore, ChannelStore, PermissionsBits, PermissionStore, UserStore } from "@webpack/common";

// Retrieval of necessary stores and actions
const VoiceStateStore = findStoreLazy("VoiceStateStore");
const ChannelActions = findByPropsLazy("selectVoiceChannel");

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

const MAX_RETRIES = 3;
const RETRY_WINDOW_MS = 30_000;

// Variables to detect voluntary disconnections
let isVoluntaryDisconnect = false;
let disconnectTimeout: ReturnType<typeof setTimeout> | null = null;
let lastChannelId: string | null = null;
let isChannelSwitching = false;
let switchTimeout: ReturnType<typeof setTimeout> | null = null;
let isReconnecting = false;
let isActive = false;
let retryCount = 0;
let retryWindowStart = 0;
const reconnectTimeouts = new Set<ReturnType<typeof setTimeout>>();

function scheduleReconnectTimeout(callback: () => void, ms: number) {
    const timeout = setTimeout(() => {
        reconnectTimeouts.delete(timeout);
        if (isActive) callback();
    }, ms);
    reconnectTimeouts.add(timeout);
}

function canReconnectToChannel(channelId: string): boolean {
    const ch = ChannelStore.getChannel(channelId);
    if (!ch) return false;
    return !ch.guild_id || PermissionStore.can(PermissionsBits.CONNECT, ch);
}

// Function to mark a disconnection as voluntary
function markVoluntaryDisconnect() {
    isVoluntaryDisconnect = true;
    console.log("[AntiDéco] Voluntary disconnection marked");
    // Reset the flag after a longer delay
    if (disconnectTimeout) clearTimeout(disconnectTimeout);
    disconnectTimeout = setTimeout(() => {
        disconnectTimeout = null;
        isVoluntaryDisconnect = false;
        console.log("[AntiDéco] Voluntary disconnection flag reset");
    }, 3000);
}

// Function to mark a channel change
function markChannelSwitch() {
    isChannelSwitching = true;
    console.log("[AntiDéco] Channel change in progress");
    if (switchTimeout) clearTimeout(switchTimeout);
    switchTimeout = setTimeout(() => {
        switchTimeout = null;
        isChannelSwitching = false;
        console.log("[AntiDéco] Channel change flag reset");
    }, 3000);
}

export default definePlugin({
    id: "AntiDisconnect",
    name: "AntiDisconnect",
    description:
        "Automatically reconnects to voice channel in case of forced disconnection",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.x2b],

    // Using the flux system to listen to voice events
    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            // Security check for current user
            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) {
                console.warn("[AntiDéco] Current user not available");
                return;
            }

            const mySessionId = AuthenticationStore?.getSessionId?.();
            if (!mySessionId) return;

            const currentUserId = currentUser.id;

            // Process each voice state change
            for (const state of voiceStates ?? []) {
                const { userId, channelId, oldChannelId, sessionId } = state;

                // Only interested in events for the current user on THIS client session
                if (userId !== currentUserId || sessionId !== mySessionId) continue;

                // Store the current channel for next time
                if (channelId) {
                    lastChannelId = channelId;
                }

                // Detection of a disconnection:
                // User was in a channel (oldChannelId exists)
                // but is no longer in any channel (channelId is null/undefined)
                if (oldChannelId && !channelId) {
                    console.log(
                        `[AntiDéco] Disconnection detected from channel ${oldChannelId}`
                    );

                    // Check if it's a voluntary disconnection
                    if (isVoluntaryDisconnect) {
                        lastChannelId = null;
                        console.log(
                            "[AntiDéco] Voluntary disconnection confirmed, no reconnection"
                        );
                        return;
                    }

                    // Check if it's a channel change in progress
                    if (isChannelSwitching) {
                        console.log(
                            "[AntiDéco] Channel change in progress, no reconnection"
                        );
                        return;
                    }

                    if (!canReconnectToChannel(oldChannelId)) {
                        lastChannelId = null;
                        return;
                    }

                    const now = Date.now();
                    if (now - retryWindowStart > RETRY_WINDOW_MS) {
                        retryCount = 0;
                        retryWindowStart = now;
                    }
                    if (retryCount >= MAX_RETRIES) {
                        console.warn("[AntiDéco] Max reconnect retries reached within 30s, backing off");
                        return;
                    }

                    const attempt = retryCount++;
                    const waitDelay = 200 * (2 ** attempt);

                    // Wait a bit (with exponential backoff) to see if a new channel is selected
                    scheduleReconnectTimeout(() => {
                        // Check again if it's not a voluntary disconnection
                        if (isVoluntaryDisconnect || isChannelSwitching) {
                            console.log(
                                "[AntiDéco] Voluntary disconnection or channel change detected during wait"
                            );
                            return;
                        }

                        const currentState =
                            VoiceStateStore.getVoiceStateForUser(currentUserId);

                        // If user is now in another channel, it was a change
                        if (currentState?.channelId) {
                            console.log(
                                `[AntiDéco] Channel change detected (${oldChannelId} -> ${currentState.channelId}), no reconnection`
                            );
                            return;
                        }

                        if (!canReconnectToChannel(oldChannelId)) {
                            lastChannelId = null;
                            return;
                        }

                        // If we get here, it's really a forced disconnection
                        console.log(
                            `[AntiDéco] FORCED disconnection confirmed from channel ${oldChannelId}`
                        );

                        // Attempt reconnection
                        scheduleReconnectTimeout(() => {
                            if (!canReconnectToChannel(oldChannelId)) return;
                            isReconnecting = true;
                            try {
                                console.log(
                                    `[AntiDéco] Attempting reconnection to channel ${oldChannelId}`
                                );
                                ChannelActions.selectVoiceChannel(oldChannelId);
                            } catch (error) {
                                console.error("[AntiDéco] Error during reconnection:", error);
                            } finally {
                                isReconnecting = false;
                            }
                        }, 100);
                    }, waitDelay);
                }
            }
        },

        // Listen to voluntary disconnection actions
        VOICE_CHANNEL_SELECT({ channelId }: { channelId: string | null; }) {
            if (isReconnecting) return;

            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return;

            const currentUserId = currentUser.id;
            const currentVoiceState =
                VoiceStateStore.getVoiceStateForUser(currentUserId);
            const activeChannelId = currentVoiceState?.channelId ?? lastChannelId;

            if (activeChannelId) {
                if (channelId === null) {
                    // Voluntary disconnection
                    lastChannelId = null;
                    console.log(
                        "[AntiDéco] Voluntary disconnection action detected via VOICE_CHANNEL_SELECT"
                    );
                    markVoluntaryDisconnect();
                } else if (channelId !== activeChannelId) {
                    // Channel change
                    console.log(
                        `[AntiDéco] Channel change detected via VOICE_CHANNEL_SELECT (${activeChannelId} -> ${channelId})`
                    );
                    markChannelSwitch();
                }
            }
        },
    },

    start() {
        isActive = true;
        isReconnecting = false;
        retryCount = 0;
        retryWindowStart = 0;

        // Check that stores are available
        if (!ChannelActions || !VoiceStateStore || !UserStore) {
            console.error("[AntiDéco] Error: Discord stores not available");
            return;
        }

        const currentUserId = UserStore.getCurrentUser()?.id;
        lastChannelId = currentUserId
            ? VoiceStateStore.getVoiceStateForUser(currentUserId)?.channelId ?? null
            : null;
    },

    stop() {
        isActive = false;
        isReconnecting = false;
        retryCount = 0;
        retryWindowStart = 0;
        console.log("[AntiDéco] AntiDisconnection plugin stopped");

        if (disconnectTimeout) {
            clearTimeout(disconnectTimeout);
            disconnectTimeout = null;
        }
        if (switchTimeout) {
            clearTimeout(switchTimeout);
            switchTimeout = null;
        }
        for (const timeout of reconnectTimeouts) clearTimeout(timeout);
        reconnectTimeouts.clear();
        isVoluntaryDisconnect = false;
        isChannelSwitching = false;
        lastChannelId = null;
    },
});
