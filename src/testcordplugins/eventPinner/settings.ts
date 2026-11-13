/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

const inRange = (min: number, max: number, message: string) => (value: unknown) => {
    const n = Number(value);
    return (Number.isFinite(n) && n >= min && n <= max) || message;
};

export const settings = definePluginSettings({
    enabled: {
        type: OptionType.BOOLEAN,
        description: "Automatically recreate pinned events when deleted and revert edits on protected events.",
        default: true,
    },
    shiftMinutes: {
        type: OptionType.NUMBER,
        description: "When the start time has already passed, schedule the start N minutes ahead of the current time while preserving the duration.",
        default: 15,
        isValid: inRange(1, 10080, "Must be between 1 and 10080 minutes."),
    },
    showToasts: {
        type: OptionType.BOOLEAN,
        description: "Show toast notifications when events are recreated, fail, or pause automatically.",
        default: true,
    },
    maxLogEntries: {
        type: OptionType.NUMBER,
        description: "Maximum number of recreation log entries to keep.",
        default: 50,
        isValid: inRange(1, 1000, "Must be between 1 and 1000 entries."),
    },
    protectByDefault: {
        type: OptionType.BOOLEAN,
        description: "Enable edit protection by default for newly pinned events so external changes revert to the saved version. Can also be toggled per event.",
        default: false,
    },
    trackEdits: {
        type: OptionType.BOOLEAN,
        description: "Update the saved snapshot when an unprotected pinned event is edited, instead of keeping the version from when it was pinned.",
        default: true,
    },
});

function readInt(raw: unknown, min: number, max: number, fallback: number) {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

// settings.store is only available after plugin initialization, so use getters instead of constants.
export const getShiftMinutes = () => readInt(settings.store.shiftMinutes, 1, 10080, 15);
export const getMaxLogEntries = () => readInt(settings.store.maxLogEntries, 1, 1000, 50);
