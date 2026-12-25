/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findPlugin, getPluginId } from "@utils/pluginIds";
import { OptionType } from "@utils/types";

import plugins from "~plugins";

import { applyConfig, configSnapshot, configText, isRecord, JsonObject, MAX_CONFIG_BYTES, parseConfig, parseJson, preserveConfigPreferences, validateConfig } from "./config";
import { deepMerge, exportSettings } from "./offline";

export const SHARED_CONFIG_FILENAME = "testcord-config.json";
const FORMAT = "testcord-shared-config";
const SENSITIVE_KEY = /(?:api.?key|token|secret|pass|pwd|pin|private|credential|webhook|cookie|auth|bearer|session|user.?hash|user.?name|user.?id|account|endpoint|proxy|server|channel|guild|target|path|directory|folder|url|host|address|header|key$)/i;
const CLIENT_FLAGS = ["useQuickCss", "enableOnlineThemes", "nativeTitleBar", "frameless", "noRoundCorners", "transparent", "disableMinSize", "useTestcordIcon", "useLegacyTestcordIcons", "hideThemeMarketplace", "hideSnippetMarketplace"] as const;

// ponytail: share only public scalars and declared choices; add opt-in custom/free-text sharing only with a field-level privacy schema.
export function sanitizeSharedSettings(input: JsonObject): { settings: JsonObject; omitted: number; } {
    const settings: JsonObject = { plugins: {} };
    const output = settings.plugins as JsonObject;
    let omitted = Object.keys(input).filter(key => key !== "plugins" && !CLIENT_FLAGS.includes(key as typeof CLIENT_FLAGS[number])).length;
    for (const key of CLIENT_FLAGS) {
        if (typeof input[key] === "boolean") settings[key] = input[key];
    }
    if (!isRecord(input.plugins)) throw new Error("Shared configuration needs a plugins object.");
    for (const [name, options] of Object.entries(input.plugins)) {
        const plugin = findPlugin(name, plugins);
        if (!plugin || !isRecord(options) || typeof options.enabled !== "boolean") { omitted++; continue; }
        const clean: JsonObject = { enabled: options.enabled };
        for (const [key, value] of Object.entries(options)) {
            if (key === "enabled") continue;
            const definition = plugin.settings?.def[key];
            if (!definition || definition.hidden || SENSITIVE_KEY.test(key)) { omitted++; continue; }
            const scalar = definition.type === OptionType.BOOLEAN && typeof value === "boolean"
                || (definition.type === OptionType.NUMBER || definition.type === OptionType.SLIDER) && typeof value === "number" && Number.isFinite(value)
                || definition.type === OptionType.SELECT && definition.options.some(option => option.value === value);
            const publicChoice = typeof value !== "string" || /^[a-z0-9 _-]{1,64}$/i.test(value);
            if (scalar && publicChoice && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) clean[key] = value;
            else omitted++;
        }
        output[getPluginId(plugin)] = clean;
    }
    return { settings, omitted };
}

export async function createSharedConfig(): Promise<string> {
    const exported = parseJson(await exportSettings({ type: "plugins", syncDataStore: false }));
    if (!isRecord(exported.settings)) throw new Error("Could not read settings for sharing.");
    const { settings, omitted } = sanitizeSharedSettings(exported.settings as JsonObject);
    const text = JSON.stringify({ format: FORMAT, version: 1, settings, omitted }, null, 4);
    if (new TextEncoder().encode(text).length > MAX_CONFIG_BYTES) throw new Error("The shared configuration must be smaller than 5 MiB.");
    return text;
}

export async function createSharedConfigAttachment(): Promise<File> {
    return new File([await createSharedConfig()], SHARED_CONFIG_FILENAME, { type: "application/json" });
}

export function isSharedConfigAttachment(attachment: { filename: string; size: number; }): boolean {
    return attachment.filename === SHARED_CONFIG_FILENAME && Number.isFinite(attachment.size) && attachment.size > 0 && attachment.size <= MAX_CONFIG_BYTES;
}

export interface SharedConfigPreview {
    sharedText: string;
    base: string;
    enabled: number;
    disabled: number;
    omitted: number;
}

function mergedSharedSettings(settings: JsonObject) {
    const current = parseConfig(configText());
    const next = structuredClone(current);
    deepMerge<JsonObject>(next, settings);
    preserveConfigPreferences(next, current);
    return validateConfig(JSON.stringify(next));
}

export function previewSharedConfig(raw: string): SharedConfigPreview {
    const input = parseJson(raw);
    if (input.format !== FORMAT || input.version !== 1 || !isRecord(input.settings)
        || !isRecord(input.settings.plugins) || !Object.values(input.settings.plugins).every(value => isRecord(value) && typeof value.enabled === "boolean")) {
        throw new Error("Invalid Testcord shared configuration. No settings were changed.");
    }
    const { settings, omitted } = sanitizeSharedSettings(input.settings as JsonObject);
    mergedSharedSettings(settings);
    const states = Object.values(settings.plugins as JsonObject).filter((value): value is JsonObject => isRecord(value));
    return { sharedText: JSON.stringify(settings, null, 4), base: configSnapshot(), enabled: states.filter(value => value.enabled === true).length, disabled: states.filter(value => value.enabled === false).length, omitted };
}

export async function applySharedConfig(preview: SharedConfigPreview, canApply = () => true) {
    const checked = previewSharedConfig(JSON.stringify({ format: FORMAT, version: 1, settings: parseJson(preview.sharedText) }));
    return applyConfig(JSON.stringify(mergedSharedSettings(parseJson(checked.sharedText))), preview.base, "Before shared configuration import", canApply);
}
