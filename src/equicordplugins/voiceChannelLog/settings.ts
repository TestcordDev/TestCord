/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

const settings = definePluginSettings({
    logJoinLeave: {
        type: OptionType.BOOLEAN,
        description: "Log when users join, leave, or move between voice channels.",
        default: true
    },
    logSoundboard: {
        type: OptionType.BOOLEAN,
        description: "Log when users play soundboard sounds.",
        default: true
    },
    logMuteDeafen: {
        type: OptionType.BOOLEAN,
        description: "Log when users are server muted or deafened.",
        default: true
    },
    logVideo: {
        type: OptionType.BOOLEAN,
        description: "Log when users turn their camera on or off.",
        default: true
    },
    logStream: {
        type: OptionType.BOOLEAN,
        description: "Log when users start or stop screensharing.",
        default: true
    },
    logActivity: {
        type: OptionType.BOOLEAN,
        description: "Log when users start embedded activities.",
        default: true
    },
    ignoreBlockedUsers: {
        type: OptionType.BOOLEAN,
        description: "Do not log blocked users.",
        default: false
    },
    soundboardFileType: {
        type: OptionType.SELECT,
        description: "File format for downloading soundboard sounds.",
        options: [
            { label: ".ogg", value: ".ogg", default: true },
            { label: ".mp3", value: ".mp3" },
            { label: ".wav", value: ".wav" },
        ],
    },
    soundboardVolume: {
        type: OptionType.SLIDER,
        description: "Preview volume for soundboard sounds (0 to disable).",
        default: 0.5,
        markers: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]
    },
    notifyStream: {
        type: OptionType.BOOLEAN,
        description: "Show a native notification when someone starts screensharing.",
        default: false
    },
    notifyCamera: {
        type: OptionType.BOOLEAN,
        description: "Show a native notification when someone turns on their camera.",
        default: false
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Ignore your own screen share and camera alerts.",
        default: true
    },
    onlyCurrentChannel: {
        type: OptionType.BOOLEAN,
        description: "Only alert for users in your current voice channel.",
        default: true
    },
    permanent: {
        type: OptionType.BOOLEAN,
        description: "Keep voice alerts visible until dismissed.",
        default: false
    },
    alertCooldown: {
        type: OptionType.SLIDER,
        description: "Seconds before the same user can trigger the same alert again.",
        default: 30,
        markers: [0, 15, 30, 60, 120],
        stickToMarkers: false
    },
});

export default settings;
