/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { SettingsActions } from "./ui/SettingsActions";

export const settings = definePluginSettings({
    mode: {
        type: OptionType.SELECT,
        description: "Which servers to monitor by default (can be overridden per server in the Servers tab).",
        options: [
            { label: "All servers", value: "all", default: true },
            { label: "Selected servers only", value: "selected" }
        ]
    },
    live: {
        type: OptionType.BOOLEAN,
        description: "React immediately by checking a server a few seconds after any change (otherwise checks run on the timer only).",
        default: true
    },
    interval: {
        type: OptionType.NUMBER,
        description: "Fallback scan interval for all servers in minutes (1-240).",
        default: 10
    },
    askOnStartup: {
        type: OptionType.BOOLEAN,
        description: "Ask on client startup whether to begin monitoring (useful when running multiple windows).",
        default: false
    },
    attribution: {
        type: OptionType.BOOLEAN,
        description: "Identify who made a change using the audit log (requires View Audit Log permission).",
        default: true
    },
    notifyOwn: {
        type: OptionType.BOOLEAN,
        description: "Notify about your own changes too (by default they are only recorded in the feed).",
        default: false
    },
    minSeverity: {
        type: OptionType.SELECT,
        description: "Minimum change severity for sound and banner alerts.",
        options: [
            { label: "All changes", value: "info", default: true },
            { label: "Important and critical", value: "warn" },
            { label: "Critical only", value: "danger" }
        ]
    },
    banner: {
        type: OptionType.BOOLEAN,
        description: "Show a notification banner when changes are detected.",
        default: true
    },
    bannerPersistent: {
        type: OptionType.BOOLEAN,
        description: "Keep banners open until dismissed manually (otherwise they close after ~15 seconds).",
        default: true
    },
    toasts: {
        type: OptionType.BOOLEAN,
        description: "Also show a brief Discord toast notification.",
        default: false
    },
    sound: {
        type: OptionType.BOOLEAN,
        description: "Play a sound on changes (more important changes play a longer alert).",
        default: true
    },
    volume: {
        type: OptionType.SLIDER,
        description: "Alert sound volume.",
        markers: [0, 25, 50, 75, 100],
        default: 50,
        stickToMarkers: false
    },
    unreadBadge: {
        type: OptionType.BOOLEAN,
        description: "Show an unread counter badge on the header bar button.",
        default: true
    },
    maxLog: {
        type: OptionType.NUMBER,
        description: "Maximum number of feed entries to keep (100-5000).",
        default: 1000
    },
    maxSnapshots: {
        type: OptionType.NUMBER,
        description: "Maximum number of snapshots to keep per server (5-200).",
        default: 40
    },
    actions: {
        type: OptionType.COMPONENT,
        component: () => <SettingsActions />
    }
});
