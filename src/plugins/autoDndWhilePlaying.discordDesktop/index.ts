/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, RunningGameStore, SelectedChannelStore, UserSettingsProtoStore, UserStore } from "@webpack/common";

import { type StatusSession, transitionStatus } from "./statusSession";

let session: StatusSession = { saved: null, applied: null, active: false };
let generation = 0;
let running = false;
let pending = Promise.resolve();
let playing = false;
let voiceChannel: string | null = null;

const StatusSettings = getUserSettingLazy<string>("status", "status")!;

const settings = definePluginSettings({
    statusToSet: {
        type: OptionType.SELECT,
        description: "Status to set while playing a game",
        options: [
            {
                label: "Online",
                value: "online",
            },
            {
                label: "Idle",
                value: "idle",
            },
            {
                label: "Do Not Disturb",
                value: "dnd",
                default: true
            },
            {
                label: "Invisible",
                value: "invisible",
            }
        ]
    },
    privateCall: {
        type: OptionType.BOOLEAN,
        description: "Also change presence while in a private call.",
        default: false,
        onChange: requestUpdate
    },
    voiceChannel: {
        type: OptionType.BOOLEAN,
        description: "Also change presence while in a server voice channel.",
        default: false,
        onChange: requestUpdate
    }
});

function handleUserSettingsChange() {
    if (session.applied !== null && StatusSettings.getSetting() !== session.applied) {
        session = { ...session, saved: null, applied: null };
    }
}

function requestUpdate() {
    const currentGeneration = generation;
    pending = pending.then(async () => {
        if (!running || currentGeneration !== generation) return;
        const channel = voiceChannel ? ChannelStore.getChannel(voiceChannel) : null;
        const callActive = channel && (channel.guild_id ? settings.store.voiceChannel : settings.store.privateCall);
        const before = session;
        const next = transitionStatus(session, StatusSettings.getSetting(), playing || !!callActive, settings.store.statusToSet);
        session = next.state;
        if (next.status === null) return;
        try {
            await StatusSettings.updateSetting(next.status);
        } catch (error) {
            if (generation === currentGeneration && session === next.state) session = before;
            console.error("[AutoDNDWhilePlaying] Could not update presence", error);
        }
    }).catch(error => console.error("[AutoDNDWhilePlaying] Could not resolve presence", error));
}

export default definePlugin({
    id: "AutoDNDWhilePlaying",
    name: "AutoDNDWhilePlaying",
    description: "Automatically updates your online status (online, idle, dnd) when launching games",
    tags: ["Activity", "Utility"],
    authors: [Devs.thororen],
    settings,
    dependencies: ["UserSettingsAPI"],

    flux: {
        RUNNING_GAMES_CHANGE({ games }) {
            playing = games.length > 0;
            requestUpdate();
        },
        VOICE_CHANNEL_SELECT({ channelId }: { channelId?: string | null; }) {
            voiceChannel = channelId ?? null;
            requestUpdate();
        },
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: { userId: string; channelId?: string | null; }[]; }) {
            const mine = voiceStates.find(state => state.userId === UserStore.getCurrentUser()?.id);
            if (!mine) return;
            voiceChannel = mine.channelId ?? null;
            requestUpdate();
        }
    },

    start() {
        generation++;
        running = true;
        playing = RunningGameStore.getRunningGames().length > 0;
        voiceChannel = SelectedChannelStore.getVoiceChannelId() ?? null;
        session = { saved: null, applied: null, active: false };
        UserSettingsProtoStore.addChangeListener(handleUserSettingsChange);
        requestUpdate();
    },

    stop() {
        running = false;
        generation++;
        UserSettingsProtoStore.removeChangeListener(handleUserSettingsChange);
        const restore = session.saved;
        const applied = session.applied;
        session = { saved: null, applied: null, active: false };
        if (restore !== null && applied === StatusSettings.getSetting()) {
            return StatusSettings.updateSetting(restore).catch(error => console.error("[AutoDNDWhilePlaying] Could not restore presence", error));
        }
    }
});
