/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { STYLE_IDS, STYLES } from "./dataStyles";
import { Manager } from "./Manager";

export interface LockEntry {
    /** "default" uses global settings */
    style: "default" | "mix" | (typeof STYLE_IDS)[number];
    /** 0 uses global settings */
    intensity: 0 | 1 | 2 | 3;
    lang: "default" | "auto" | "en" | "ru";
    /** Empty = active on all servers */
    guildIds: string[];
    addedAt: number;
}

const styleOptions = [
    ...STYLE_IDS.map((id, i) => ({ label: STYLES[id].label, value: id, default: i === 0 })),
    { label: "Mix (random style per message)", value: "mix" }
];

export const settings = definePluginSettings({
    enabled: {
        type: OptionType.BOOLEAN,
        description: "Master toggle for uwulock.",
        default: true
    },
    confirmOnStart: {
        type: OptionType.BOOLEAN,
        description: "Ask for confirmation on client startup (prevents duplicate sends when multiple clients are open).",
        default: true
    },
    manager: {
        type: OptionType.COMPONENT,
        component: () => <Manager />
    },
    locked: {
        type: OptionType.CUSTOM,
        description: "Users selected for message transformation.",
        hidden: true,
        default: {} as Record<string, LockEntry>
    },
    defaultStyle: {
        type: OptionType.SELECT,
        description: "Default UwU style.",
        options: styleOptions
    },
    defaultIntensity: {
        type: OptionType.SELECT,
        description: "Default transformation intensity.",
        options: [
            { label: "1 - Gentle", value: 1 },
            { label: "2 - Standard", value: 2, default: true },
            { label: "3 - Maximum cuteness", value: 3 }
        ]
    },
    defaultLang: {
        type: OptionType.SELECT,
        description: "Decoration language (words are always transformed based on their own script).",
        options: [
            { label: "Auto (match dominant script)", value: "auto", default: true },
            { label: "English", value: "en" },
            { label: "Russian", value: "ru" }
        ]
    },
    emotes: { type: OptionType.BOOLEAN, description: "Add emoticons and kaomoji at the end of sentences.", default: true },
    tails: { type: OptionType.BOOLEAN, description: "Add sentence tails (nya~, desu~, uwu…).", default: true },
    prefixes: { type: OptionType.BOOLEAN, description: "Add message openers (\"Hewwo~\", \"A-ano...\").", default: true },
    actions: { type: OptionType.BOOLEAN, description: "Add *roleplay actions* (*nuzzles*, *purrs*).", default: true },
    stutter: { type: OptionType.BOOLEAN, description: "Add stuttering (w-want, h-hewwo).", default: true },
    elongate: { type: OptionType.BOOLEAN, description: "Stretch vowels at the end of sentences.", default: true },
    punctuation: { type: OptionType.BOOLEAN, description: "Amplify punctuation (! -> !!).", default: true },
    lowercase: { type: OptionType.BOOLEAN, description: "Convert all text to lowercase.", default: false },
    nameMode: {
        type: OptionType.SELECT,
        description: "Webhook display name.",
        options: [
            { label: "Match user's server nickname / display name", value: "original", default: true },
            { label: "UwU-ified name", value: "uwu" }
        ]
    },
    namePrefix: { type: OptionType.STRING, description: "Prefix added before the webhook name.", default: "" },
    nameSuffix: { type: OptionType.STRING, description: "Suffix added after the webhook name (for example \" 🐾\").", default: "" },
    useGuildAvatar: { type: OptionType.BOOLEAN, description: "Use the user's server avatar when available.", default: true },
    deleteOriginal: {
        type: OptionType.BOOLEAN,
        description: "Delete the original message (requires Manage Messages permission). Disable for testing to keep both messages.",
        default: true
    },
    copyAttachments: { type: OptionType.BOOLEAN, description: "Forward attachments by downloading and re-uploading them.", default: true },
    showReplyHeader: { type: OptionType.BOOLEAN, description: "Show a \"↪ reply to ...\" header on replies.", default: true },
    allowRoleMentions: { type: OptionType.BOOLEAN, description: "Allow role mentions from the original message.", default: false },
    allowEveryone: { type: OptionType.BOOLEAN, description: "Allow @everyone and @here mentions from the original message.", default: false },
    keepWords: {
        type: OptionType.STRING,
        description: "Words that are NEVER modified (usernames, proper nouns; space- or comma-separated).",
        default: ""
    },
    skipPrefixes: {
        type: OptionType.STRING,
        description: "Skip messages starting with these prefixes (space-separated, e.g. \", ! $\").",
        default: ""
    }
});

export function addLock(userId: string, guildId?: string) {
    const cur = settings.store.locked;
    const old = cur[userId];
    const guildIds = guildId ? Array.from(new Set([...(old?.guildIds ?? []), guildId])) : [];
    const base: LockEntry = old ?? { style: "default", intensity: 0, lang: "default", addedAt: Date.now(), guildIds: [] };
    settings.store.locked = {
        ...cur,
        [userId]: { ...base, guildIds }
    };
}

export function removeLock(userId: string) {
    const { [userId]: _, ...rest } = settings.store.locked;
    settings.store.locked = rest;
}

export function updateLock(userId: string, patch: Partial<LockEntry>) {
    const cur = settings.store.locked;
    if (!cur[userId]) return;
    settings.store.locked = { ...cur, [userId]: { ...cur[userId], ...patch } };
}

export function clearLocks() {
    settings.store.locked = {};
}
