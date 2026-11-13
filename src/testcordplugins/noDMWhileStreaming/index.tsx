/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { findByProps, findByPropsLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, React, UserStore, useStateFromStores } from "@webpack/common";

import managedStyle from "./styles.css?managed";

const StreamStore = findByPropsLazy("getActiveStreamForUser", "getAllActiveStreams");
const RTCConnectionStore = findByPropsLazy("getMediaSessionId");
const StreamerModeStore = findByPropsLazy("hidePersonalInformation");

const settings = definePluginSettings({
    hideGroups: {
        type: OptionType.BOOLEAN,
        description: "Hide Group DMs too while streaming",
        default: false
    },
    autoAckDMs: {
        type: OptionType.BOOLEAN,
        description: "Automatically mark incoming DMs as read while streaming (permanently clears unread indicators)",
        default: false
    },
    debugMode: {
        type: OptionType.BOOLEAN,
        description: "Debug Mode - Shows detailed logs in the console",
        default: false
    }
});

let originalShowNotification: any = null;
let originalMakeTextNotification: any = null;
let fluxInterceptor: ((payload: any) => boolean | void) | null = null;

function isTargetPrivateChannel(channel: any): boolean {
    if (!channel) return false;
    return channel.type === 1 || (channel.type === 3 && settings.store.hideGroups);
}

function isStreaming(): boolean {
    try {
        if (StreamerModeStore?.hidePersonalInformation) {
            return true;
        }

        const currentUser = UserStore?.getCurrentUser?.();
        if (!currentUser) return false;

        const userStream = StreamStore?.getActiveStreamForUser?.(currentUser.id);
        if (userStream) {
            if (settings.store.debugMode) console.log("[NoDMWhileStreaming] [DEBUG] Stream detected via getActiveStreamForUser", userStream);
            return true;
        }

        const allStreams = StreamStore?.getAllActiveStreams?.();
        if (allStreams && allStreams.length > 0) {
            const myStream = allStreams.find((s: any) => s.ownerId === currentUser.id);
            if (myStream) return true;
        }

        const mediaSessionId = RTCConnectionStore?.getMediaSessionId?.();
        if (mediaSessionId) {
            const state = RTCConnectionStore?.getState?.();
            if (state && state.context === "stream") return true;
        }

        return false;
    } catch (e) {
        console.error("[NoDMWhileStreaming] Error during stream check:", e);
        return false;
    }
}

export default definePlugin({
    id: "NoDMWhileStreaming",
    name: "NoDMWhileStreaming",
    description: "Hides DM and Group DM notifications and sidebar items while you are streaming",
    authors: [{ name: "Unknown", id: 0n }],
    tags: ["Appearance", "Utility", "Privacy"],
    enabledByDefault: false,
    settings,
    managedStyle,
    patches: [
        // Filters DMs (type 1) and Group DMs (type 3) from the private channel list
        {
            find: '"dm-quick-launcher"===',
            replacement: {
                match: /privateChannelIds:([^,]+)(?=,listRef:)/,
                replace: "privateChannelIds:$self.filterChannels($1)"
            }
        },
        // Reactive hook to force re-render when stream status changes
        {
            find: ".FRIENDS},\"friends\"",
            replacement: {
                match: /let{showLibrary:\i,/,
                replace: "$self.useStreamStatus();$&"
            }
        }
    ],

    // Flux events — intercept MESSAGE_CREATE to suppress DM notifications and optionally auto-ack
    flux: {
        MESSAGE_CREATE(event: any) {
            if (!isStreaming() || event?.optimistic) return;

            const message = event?.message;
            if (!message) return;

            const channel = ChannelStore?.getChannel?.(message.channel_id);
            if (!isTargetPrivateChannel(channel)) return;

            // Do not suppress or ack own messages
            const currentUser = UserStore?.getCurrentUser?.();
            if (currentUser && message.author?.id === currentUser.id) return;

            // Suppress desktop notification & alert sound at the Flux event level
            event.isPushNotification = false;
            event.silent = true;
            if (event.message) {
                event.message.flags = (event.message.flags || 0) | 4096; // 4096 = SUPPRESS_NOTIFICATIONS
            }

            if (!settings.store.autoAckDMs) return;

            if (settings.store.debugMode) {
                console.log(`[NoDMWhileStreaming] [ACK] Auto-ack message from ${message.author?.username} in channel ${message.channel_id}`);
            }

            queueMicrotask(() => {
                try {
                    FluxDispatcher.dispatch({
                        type: "BULK_ACK",
                        context: "APP",
                        channels: [{
                            channelId: channel.id,
                            messageId: message.id,
                            readStateType: 0
                        }]
                    });
                } catch (e) {
                    if (settings.store.debugMode) {
                        console.error("[NoDMWhileStreaming] Error during ack:", e);
                    }
                }
            });
        }
    },

    useStreamStatus() {
        const streaming = useStateFromStores([StreamerModeStore, StreamStore], () => isStreaming());
        React.useEffect(() => {
            if (streaming) {
                document.body.classList.add("no-dm-while-streaming-active");
            } else {
                document.body.classList.remove("no-dm-while-streaming-active");
            }
            return () => {
                document.body.classList.remove("no-dm-while-streaming-active");
            };
        }, [streaming]);
    },

    filterChannels(ids: string[]) {
        const streaming = isStreaming();
        if (settings.store.debugMode) {
            console.log(`[NoDMWhileStreaming] [DEBUG] 🎨 filterChannels called. IDs count: ${ids?.length}, Streaming: ${streaming}`);
        }
        if (!streaming) return ids;

        const filtered = ids.filter((id: string) => {
            const channel = ChannelStore?.getChannel?.(id);
            return !isTargetPrivateChannel(channel);
        });

        if (settings.store.debugMode) {
            console.log(`[NoDMWhileStreaming] [DEBUG] 🎨 filterChannels filtered. Remaining: ${filtered.length}`);
        }

        // If streaming and filtered is empty, but we had original DMs,
        // return [ids[0]] so that privateChannelIds is non-empty.
        // This keeps the "Direct Messages" header rendering, and our CSS hides this single item!
        if (filtered.length === 0 && ids.length > 0) {
            return [ids[0]];
        }

        return filtered;
    },

    start() {
        if (settings.store.debugMode) console.log("[NoDMWhileStreaming] Plugin started");

        // Intercept MESSAGE_CREATE before notification/sound Flux listeners see it, without blocking non-DM notifications
        if (!fluxInterceptor && FluxDispatcher?.addInterceptor) {
            fluxInterceptor = (payload: any) => {
                if (payload?.type === "MESSAGE_CREATE" && !payload.optimistic && isStreaming()) {
                    const msg = payload.message;
                    const chId = payload.channelId ?? msg?.channel_id;
                    const channel = chId ? ChannelStore?.getChannel?.(chId) : null;
                    const currentUser = UserStore?.getCurrentUser?.();
                    if (isTargetPrivateChannel(channel) && (!currentUser || msg?.author?.id !== currentUser.id)) {
                        payload.isPushNotification = false;
                        payload.silent = true;
                        if (msg) {
                            msg.flags = (msg.flags || 0) | 4096;
                        }
                    }
                }
                return false;
            };
            FluxDispatcher.addInterceptor(fluxInterceptor);
        }

        // Patch Discord's internal notification actions to block only DM / Group DM notifications
        try {
            const notificationActions = findByProps("showNotification");
            if (notificationActions) {
                if (notificationActions.showNotification && !originalShowNotification) {
                    originalShowNotification = notificationActions.showNotification;
                    notificationActions.showNotification = function (...args: any[]) {
                        if (isStreaming()) {
                            const trackingChannelId = typeof args[3]?.channel_id === "string"
                                ? args[3].channel_id
                                : (typeof args[0] === "string" ? args[0] : undefined);
                            const channel = trackingChannelId ? ChannelStore?.getChannel?.(trackingChannelId) : null;
                            if (isTargetPrivateChannel(channel)) {
                                if (settings.store.debugMode) {
                                    console.log("[NoDMWhileStreaming] [Notification] Blocked native showNotification for channel:", trackingChannelId);
                                }
                                return;
                            }
                        }
                        return originalShowNotification.apply(notificationActions, args);
                    };
                }

                if (notificationActions.makeTextNotification && !originalMakeTextNotification) {
                    originalMakeTextNotification = notificationActions.makeTextNotification;
                    notificationActions.makeTextNotification = function (channel: any, ...args: any[]) {
                        if (isStreaming() && isTargetPrivateChannel(channel)) {
                            if (settings.store.debugMode) {
                                console.log("[NoDMWhileStreaming] [Notification] Blocked native makeTextNotification");
                            }
                            return;
                        }
                        return originalMakeTextNotification.call(notificationActions, channel, ...args);
                    };
                }
            }
        } catch (e) {
            console.error("[NoDMWhileStreaming] Failed to patch native notificationActions:", e);
        }
    },

    stop() {
        if (settings.store.debugMode) console.log("[NoDMWhileStreaming] Plugin stopped");

        document.body.classList.remove("no-dm-while-streaming-active");

        if (fluxInterceptor && Array.isArray(FluxDispatcher?._interceptors)) {
            const idx = FluxDispatcher._interceptors.indexOf(fluxInterceptor);
            if (idx !== -1) FluxDispatcher._interceptors.splice(idx, 1);
            fluxInterceptor = null;
        }

        // Restore notificationActions
        try {
            const notificationActions = findByProps("showNotification");
            if (notificationActions) {
                if (originalShowNotification && notificationActions.showNotification) {
                    notificationActions.showNotification = originalShowNotification;
                }
                if (originalMakeTextNotification && notificationActions.makeTextNotification) {
                    notificationActions.makeTextNotification = originalMakeTextNotification;
                }
            }
        } catch (e) {
            console.error("[NoDMWhileStreaming] Failed to restore notificationActions:", e);
        }
        originalShowNotification = null;
        originalMakeTextNotification = null;
    }
});
