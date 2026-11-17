/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { ControlPanel } from "./SettingsPanel";
import { GuildPicker, TrackedChannelsList, TrackedGroupsList, TrackedUsersList } from "./TrackingPanels";
import { resetBaseDirCache } from "./utils";

export const settings = definePluginSettings({
    controlPanel: {
        type: OptionType.COMPONENT,
        component: () => <ControlPanel />
    },
    guildPicker: {
        type: OptionType.COMPONENT,
        component: () => <GuildPicker />
    },
    channelList: {
        type: OptionType.COMPONENT,
        component: () => <TrackedChannelsList />
    },
    groupList: {
        type: OptionType.COMPONENT,
        component: () => <TrackedGroupsList />
    },
    userList: {
        type: OptionType.COMPONENT,
        component: () => <TrackedUsersList />
    },

    intervalSec: {
        type: OptionType.NUMBER,
        description: "Preview polling interval in seconds (minimum 10). Duplicate frames are not saved.",
        default: 30
    },
    adaptivePolling: {
        type: OptionType.BOOLEAN,
        description: "Power saving mode. Polls unchanged stream previews less often (up to 4x the base interval) to reduce network and CPU usage.",
        default: true
    },
    maxTotalMB: {
        type: OptionType.NUMBER,
        description: "Maximum total size of the capture folder in MB (minimum 50). Recording pauses when this limit is reached.",
        default: 2048
    },
    minFreeMB: {
        type: OptionType.NUMBER,
        description: "Minimum free disk space to keep in MB (minimum 100). Recording pauses if free space drops below this limit.",
        default: 500
    },
    maxFramesPerSession: {
        type: OptionType.NUMBER,
        description: "Maximum frames per session (one session is one hour of a streamer's broadcast, minimum 10).",
        default: 3000
    },
    retentionDays: {
        type: OptionType.NUMBER,
        description: "Automatically delete sessions whose last frame is older than N days. Set to 0 to keep everything.",
        default: 0
    },
    skipSelf: {
        type: OptionType.BOOLEAN,
        description: "Skip capturing previews of your own streams.",
        default: false
    },
    notifyOnStart: {
        type: OptionType.BOOLEAN,
        description: "Show a toast notification when a tracked user starts streaming.",
        default: false
    },
    showHeaderButton: {
        type: OptionType.BOOLEAN,
        description: "Show the plugin button in the header bar.",
        default: true
    },
    headerButtonLocation: {
        type: OptionType.SELECT,
        description: "Where to show the plugin button.",
        options: [
            { label: "Window title bar", value: "headerbar", default: true },
            { label: "Channel toolbar (next to search)", value: "channeltoolbar" }
        ]
    },
    customDir: {
        type: OptionType.STRING,
        description: "Custom save directory (absolute path). A StreamPreviewCapture subfolder will be created inside. Leave empty to use your Pictures folder.",
        default: "",
        onChange() {
            resetBaseDirCache();
        }
    },

    // Internal state (hidden from settings UI)
    paused: { type: OptionType.CUSTOM, description: "Capture pause state.", hidden: true, default: false },
    trackedGuilds: { type: OptionType.CUSTOM, description: "Tracked servers.", hidden: true, default: [] as string[] },
    trackedChannels: { type: OptionType.CUSTOM, description: "Tracked channels.", hidden: true, default: [] as string[] },
    trackedGroups: { type: OptionType.CUSTOM, description: "Tracked group chats.", hidden: true, default: [] as string[] },
    trackedUsers: { type: OptionType.CUSTOM, description: "Tracked users.", hidden: true, default: [] as string[] }
});
