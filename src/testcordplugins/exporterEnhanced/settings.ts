/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import type { ExportFormat, ExportOptions, ExportTab } from "./types";

export const settings = definePluginSettings({
    location: {
        type: OptionType.SELECT,
        description: "Where to show the Exporter button (applies instantly).",
        options: [
            { label: "Chat bar", value: "chatbar", default: true },
            { label: "Header bar", value: "headerbar" },
            { label: "Channel toolbar", value: "channeltoolbar" },
            { label: "Everywhere", value: "all" },
            { label: "Hidden (use the context menu only)", value: "disabled" },
        ],
    },
    selectionFormat: {
        type: OptionType.SELECT,
        description: "Clipboard format for messages selected through the message or channel context menu.",
        options: [
            { label: "Text", value: "txt", default: true },
            { label: "Markdown", value: "md" },
            { label: "JSON", value: "json" }
        ]
    },
    defaultTab: {
        type: OptionType.SELECT,
        description: "Tab shown when the Exporter opens.",
        options: [
            { label: "Messages", value: "messages", default: true },
            { label: "Members", value: "members" },
            { label: "Both (one ZIP)", value: "both" },
        ],
    },
    chatFormat: {
        type: OptionType.SELECT,
        description: "Default format for message exports.",
        options: [
            { label: "HTML", value: "html", default: true },
            { label: "JSON", value: "json" },
            { label: "TXT", value: "txt" },
            { label: "Markdown", value: "md" },
            { label: "CSV", value: "csv" },
            { label: "JSONL", value: "jsonl" },
            { label: "XML", value: "xml" },
            { label: "YAML", value: "yaml" },
            { label: "BBCode", value: "bbcode" },
            { label: "WhatsApp chat", value: "whatsapp" },
        ],
    },
    whatsappStyle: {
        type: OptionType.SELECT,
        description: "Line style used by the WhatsApp format.",
        options: [
            { label: "Android  (31/12/2025, 14:05 - Name: text)", value: "android", default: true },
            { label: "iOS  ([31/12/2025, 14:05:09] Name: text)", value: "ios" },
        ],
    },
    memberFormat: {
        type: OptionType.SELECT,
        description: "Default format for member list exports.",
        options: [
            { label: "JSON", value: "json", default: true },
            { label: "CSV", value: "csv" },
            { label: "HTML", value: "html" },
            { label: "TXT", value: "txt" },
            { label: "Markdown", value: "md" },
            { label: "JSONL", value: "jsonl" },
            { label: "XML", value: "xml" },
            { label: "YAML", value: "yaml" },
            { label: "BBCode", value: "bbcode" },
        ],
    },
    rememberLastOptions: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Remember the options of the last export and restore them next time.",
    },
    notifyOnFinish: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show a toast when a (background) export finishes.",
    },
    lastOptions: {
        type: OptionType.CUSTOM,
        description: "Saved options for the last export.",
        hidden: true,
        default: {} as Partial<ExportOptions>,
    },
    presets: {
        type: OptionType.CUSTOM,
        description: "Saved export presets.",
        hidden: true,
        default: {} as Record<string, Partial<ExportOptions>>,
    },
});

export function getDefaultTab(): ExportTab {
    return (settings.store.defaultTab as ExportTab) ?? "messages";
}

export function getInitialOptions(defaults: ExportOptions): ExportOptions {
    const base: ExportOptions = {
        ...defaults,
        chatFormat: settings.store.chatFormat as ExportFormat,
        memberFormat: settings.store.memberFormat as ExportFormat,
    };
    if (!settings.store.rememberLastOptions) return base;
    return { ...base, ...(settings.store.lastOptions ?? {}) };
}
