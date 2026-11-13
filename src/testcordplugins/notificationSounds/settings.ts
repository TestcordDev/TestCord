/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors, visiuun
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { OptionType } from "@utils/types";

import { SettingsPanel } from "./SettingsPanel";

export const CATEGORIES = [
    { id: "dm", name: "Direct message", def: "message3" },
    { id: "groupdm", name: "Group DM", def: "message3" },
    { id: "mention", name: "Ping", def: "message2" },
    { id: "reply", name: "Reply ping", def: "message2" },
    { id: "role", name: "Role ping", def: "mention1" },
    { id: "everyone", name: "@everyone", def: "mention2" },
    { id: "here", name: "@here", def: "mention3" },
    { id: "thread", name: "Thread message", def: "message1" },
    { id: "server", name: "Server message", def: "message1" },
    { id: "current", name: "Current channel", def: "message3" }
] as const;

export type CategoryId = typeof CATEGORIES[number]["id"];

export interface SoundConfig {
    src: string;
    volume: number;
    muteInvisible?: boolean;
    muteStreaming?: boolean;
}

export interface FileMeta {
    name: string;
    size: number;
    added: number;
}

export const DEFAULT_CFG: SoundConfig = { src: "", volume: 100 };
const categories: Record<string, SoundConfig> = {};
const sounds: Record<string, SoundConfig> = {};
const files: Record<string, FileMeta> = {};

export const settings = definePluginSettings({
    masterVolume: {
        type: OptionType.SLIDER,
        description: "Volume multiplier for configured sounds, combined with Discord volume and per-sound volume.",
        markers: [0, 25, 50, 75, 100],
        default: 100,
        stickToMarkers: false
    },
    debug: { type: OptionType.BOOLEAN, description: "Log matched sound categories to the console.", default: false },
    categories: { type: OptionType.CUSTOM, description: "Per-category sounds.", default: categories, hidden: true },
    sounds: { type: OptionType.CUSTOM, description: "Other Discord sounds.", default: sounds, hidden: true },
    files: { type: OptionType.CUSTOM, description: "Uploaded sound metadata.", default: files, hidden: true },
    panel: { type: OptionType.COMPONENT, component: ErrorBoundary.wrap(SettingsPanel, { noop: true }) }
});
