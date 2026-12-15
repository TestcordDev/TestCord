/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { migratePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { EquicordDevs, TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import { installMediaEngine, uninstallMediaEngine } from "./media";
import { handlePlaybackRateUpdate, startPlaybackTracking, stopPlayback, stopPlaybackTracking, useBackgroundPlayback } from "./playback";
import { AudioHeaderIcon, AudioInBackgroundPlayer } from "./player";
import { startMediaSession, stopMediaSession } from "./session";
import { settings } from "./settings";

interface PlaybackRateUpdate {
    playbackType: string;
    rate: number;
}

const WrappedPlayer = ErrorBoundary.wrap(AudioInBackgroundPlayer, { noop: true });

migratePluginSettings("VoiceMessagesInBackground", "Voice Messages In-Background", "AudioInBackground");
export default definePlugin({
    id: "VoiceMessagesInBackground",
    name: "VoiceMessagesInBackground",
    description: "Keeps voice messages and audio files (mp3, wav, ogg...) playing across chats with a synchronized mini player.",
    authors: [EquicordDevs.ELJoOker, TestcordDevs.dsghwww_41599],
    aliases: ["AudioInBackground"],
    tags: ["Voice", "Media", "Chat"],
    dependencies: ["AudioPlayerAPI", "HeaderBarAPI"],
    settings,

    patches: [{
        find: "playbackCacheKey",
        replacement: {
            match: /(?<=\i>0\),\[(\i),(\i)\].{0,50}useState\(!1\).{0,10})(\[\i,\i\]=)(\i\.useState\(!1\))(?=.{0,100}\("none"\))/,
            replace: "$3$self.useBackgroundPlayback($4,$1,arguments[0]?.src,arguments[0]?.playbackCacheKey,$2)"
        }
    }],

    headerBarButton: {
        icon: AudioHeaderIcon,
        location: "channeltoolbar",
        priority: 30,
        render: () => <WrappedPlayer />
    },

    flux: {
        MEDIA_PLAYBACK_RATE_UPDATE({ playbackType, rate }: PlaybackRateUpdate) {
            if (playbackType === "voice_message") handlePlaybackRateUpdate(rate);
        }
    },

    start() {
        startPlaybackTracking();
        installMediaEngine();
        startMediaSession();
    },

    stop() {
        stopPlaybackTracking();
        uninstallMediaEngine();
        stopMediaSession();
        stopPlayback();
    },

    useBackgroundPlayback
});
