/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";

const startSound = "https://raw.githubusercontent.com/redbaron2k7/videoStartNotifier/117738bff76699a89531a067e321b6406bffbc88/start.mp3";
const stopSound = "https://raw.githubusercontent.com/redbaron2k7/videoStartNotifier/117738bff76699a89531a067e321b6406bffbc88/stop.mp3";

const videoStates = new Map<string, boolean>();
let trackedChannelId: string | null = null;

function playNotification(isVideoOn: boolean) {
    new Audio(isVideoOn ? startSound : stopSound).play().catch(() => {});
}

function syncChannel(channelId: string | null | undefined) {
    const nextChannelId = channelId ?? null;
    trackedChannelId = nextChannelId;
    videoStates.clear();
    if (!nextChannelId) return;

    const selfId = UserStore.getCurrentUser()?.id;
    const states = VoiceStateStore.getVoiceStatesForChannel(nextChannelId);
    if (!states) return;

    for (const state of Object.values(states) as Array<{ userId: string; selfVideo?: boolean; }>) {
        if (!state?.userId || state.userId === selfId) continue;
        videoStates.set(state.userId, state.selfVideo ?? false);
    }
}

const settings = definePluginSettings({
    playInPrivate: {
        type: OptionType.BOOLEAN,
        description: "Play notification sound in private voice calls (DMs)",
        default: true
    },
    playInServer: {
        type: OptionType.BOOLEAN,
        description: "Play notification sound in server voice channels",
        default: true
    }
});

export default definePlugin({
    id: "WebcamStartNotifier",
    name: "WebcamStartNotifier",
    description: "Plays a sound when someone enables/disables their camera in a voice channel",
    tags: ["Voice", "Notifications"],
    authors: [TestcordDevs.x2b],
    settings,

    flux: {
        VOICE_CHANNEL_SELECT({ channelId }: { channelId: string | null; }) {
            if (channelId !== trackedChannelId) {
                syncChannel(channelId);
            }
        },
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: Array<{ userId: string; channelId: string | null; selfVideo?: boolean; }>; }) {
            const currentChannelId = SelectedChannelStore.getVoiceChannelId();
            if (!currentChannelId) {
                if (trackedChannelId !== null || videoStates.size > 0) syncChannel(null);
                return;
            }

            if (currentChannelId !== trackedChannelId) {
                syncChannel(currentChannelId);
            }

            const currentChannel = ChannelStore.getChannel(currentChannelId);
            if (!currentChannel) return;

            const isPrivateChannel = currentChannel.type === 1 || currentChannel.type === 3;
            const shouldPlay = isPrivateChannel ? settings.store.playInPrivate : settings.store.playInServer;
            const selfId = UserStore.getCurrentUser()?.id;

            for (const state of voiceStates) {
                if (state.userId === selfId) continue;

                if (state.channelId !== currentChannelId) {
                    videoStates.delete(state.userId);
                    continue;
                }

                const prevVideoState = videoStates.get(state.userId);
                if (shouldPlay && state.selfVideo !== undefined && prevVideoState !== undefined && prevVideoState !== state.selfVideo) {
                    playNotification(state.selfVideo);
                }
                videoStates.set(state.userId, state.selfVideo ?? false);
            }
        }
    },

    start() {
        syncChannel(SelectedChannelStore.getVoiceChannelId());
    },

    stop() {
        trackedChannelId = null;
        videoStates.clear();
    },
});
