/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { SettingsActions } from "./ui/SettingsActions";

export const settings = definePluginSettings({
    notify: {
        type: OptionType.BOOLEAN,
        description: "Show a toast notification when the plugin restores a pinned status or clears an unwanted one.",
        default: true
    },
    sound: {
        type: OptionType.BOOLEAN,
        description: "Play a subtle sound when status protection triggers.",
        default: false
    },
    guardOffline: {
        type: OptionType.BOOLEAN,
        description: "Guard pinned and kept empty rules for specific channels even when you are not in them.",
        default: true
    },
    sweepOnStartup: {
        type: OptionType.BOOLEAN,
        description: "Check protected channels on client startup and fix any statuses changed while the client was closed.",
        default: true
    },
    askOnStartup: {
        type: OptionType.BOOLEAN,
        description: "Ask before enabling protection on client startup, useful when running multiple windows.",
        default: false
    },
    buttonIndicator: {
        type: OptionType.BOOLEAN,
        description: "Show the active mode badge (📌 / 🧹 / 🔁) on the header bar button.",
        default: true
    },
    actions: {
        type: OptionType.COMPONENT,
        component: () => <SettingsActions />
    }
});
