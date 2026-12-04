/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { PlainSettings, Settings, SettingsStore } from "@api/Settings";
import { findPlugin, getPluginId } from "@utils/pluginIds";
import { OptionType } from "@utils/types";

import plugins from "~plugins";

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue; }
export interface Config extends JsonObject {
    plugins: Record<string, JsonObject>;
    cloud: JsonObject;
}
export const MAX_CONFIG_BYTES = 5 * 1024 * 1024;
const RECOVERY_PREFIX = "SettingsSync:recovery:";

export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isJson(value: unknown, depth = 0): value is JsonValue {
    if (depth > 64) return false;
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(item => isJson(item, depth + 1));
    return isRecord(value) && Object.entries(value).every(([key, item]) =>
        !["__proto__", "constructor", "prototype"].includes(key) && isJson(item, depth + 1));
}

export function parseJson(text: string): JsonObject {
    if (new TextEncoder().encode(text).length > MAX_CONFIG_BYTES) throw new Error("The configuration must be smaller than 5 MiB.");
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error("Invalid JSON. Check commas, quotes and brackets.");
    }
    if (!isRecord(value) || !isJson(value)) throw new Error("Use a JSON object with safe values, at most 64 levels deep.");
    return value;
}

export function parseConfig(text: string): Config {
    const value = parseJson(text);
    if (!isRecord(value.plugins) || !isRecord(value.cloud)
        || !Object.values(value.plugins).every(plugin => isRecord(plugin)
            && (plugin.enabled === undefined || typeof plugin.enabled === "boolean"))) {
        throw new Error("The configuration needs plugins and cloud objects, with boolean plugin enabled flags.");
    }
    return value as Config;
}

export function configText(): string {
    return JSON.stringify(PlainSettings, null, 4);
}

export function configSnapshot(): string {
    const { cloud } = PlainSettings;
    return JSON.stringify({ ...PlainSettings, cloud: { ...cloud, settingsSyncVersion: undefined } }, (_, value) =>
        isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
}

export function preserveConfigPreferences(next: Config, current: Config): Config {
    function retain(target: JsonObject, source: JsonObject, keys: string[]) {
        for (const key of keys) {
            if (Object.hasOwn(source, key)) target[key] = structuredClone(source[key]);
            else delete target[key];
        }
    }
    retain(next, current, ["separateSettingsByClient", "customConfigDir"]);
    for (const name of new Set([...Object.keys(next.plugins), ...Object.keys(current.plugins)])) {
        if (getPluginId(findPlugin(name, plugins) ?? { name }) !== "TestcordHelper") continue;
        const previous = current.plugins[name] ?? {};
        if (next.plugins[name] || "configFolder" in previous || "customConfigDir" in previous) {
            retain(next.plugins[name] ??= { enabled: previous.enabled ?? false }, previous, ["configFolder", "customConfigDir"]);
        }
    }
    return next;
}

function validateShape(current: JsonObject, next: JsonObject, path = "") {
    for (const [key, value] of Object.entries(current)) {
        if (!path && key === "plugins") continue;
        const label = path ? `${path}.${key}` : key;
        const proposed = next[key];
        if (proposed === undefined) throw new Error(`${label} is missing. Keep the client settings structure.`);
        if (Array.isArray(value)) {
            if (!Array.isArray(proposed) || value.length && proposed.some(item => typeof item !== typeof value[0])) throw new Error(`${label} must keep its array value types.`);
        } else if (isRecord(value)) {
            if (!isRecord(proposed)) throw new Error(`${label} must be an object.`);
            if (["cloud", "notifications", "uiElements"].includes(label)) validateShape(value as JsonObject, proposed as JsonObject, label);
        } else if (value !== null && typeof value !== typeof proposed) throw new Error(`${label} must be a ${typeof value}.`);
    }
}

export function validateConfig(text: string): Config {
    const next = parseConfig(text);
    const current = parseConfig(configText());
    next.cloud.settingsSyncVersion = current.cloud.settingsSyncVersion;
    const retained = preserveConfigPreferences(structuredClone(next), current);
    if (JSON.stringify(retained) !== JSON.stringify(next)) throw new Error("Keep the current config folder preferences. Change them in the Testcord settings tab instead.");
    validateShape(current, next);
    for (const key of ["themeLinks", "enabledThemes", "enabledThemeLinks", "pinnedThemes"]) {
        if (key in next && (!Array.isArray(next[key]) || next[key].some(value => typeof value !== "string"))) throw new Error(`${key} must be an array of strings.`);
    }
    for (const [name, proposed] of Object.entries(next.plugins)) {
        const plugin = findPlugin(name, plugins);
        if (!plugin) continue;
        if ((plugin.required || plugin.isDependency) && proposed.enabled === false) throw new Error(`${name} is required and cannot be disabled.`);
        const pluginSettings = plugin.settings;
        for (const [key, definition] of Object.entries(pluginSettings?.def ?? {})) {
            if (!Object.hasOwn(proposed, key) || JSON.stringify(proposed[key]) === JSON.stringify(current.plugins[name]?.[key])) continue;
            const value = proposed[key];
            let valid = true;
            switch (definition.type) {
                case OptionType.STRING: valid = typeof value === "string"; break;
                case OptionType.BOOLEAN: valid = typeof value === "boolean"; break;
                case OptionType.NUMBER:
                    valid = typeof value === "number" && value >= (definition.min ?? -Infinity) && value <= (definition.max ?? Infinity);
                    break;
                case OptionType.SLIDER:
                    valid = typeof value === "number" && value >= definition.markers[0] && value <= definition.markers[definition.markers.length - 1]
                        && (definition.stickToMarkers === false || definition.markers.includes(value));
                    break;
                case OptionType.SELECT: valid = definition.options.some(option => option.value === value); break;
                case OptionType.BIGINT: valid = false; break;
            }
            if (!valid) throw new Error(`${name}.${key} has an invalid value.`);
            const context = Object.create(pluginSettings ?? null);
            Object.defineProperties(context, { store: { value: proposed }, plain: { value: proposed } });
            const result = definition.isValid && pluginSettings
                ? definition.isValid.call(context, value)
                : true;
            if (result !== true) throw new Error(`${name}.${key}: ${typeof result === "string" ? result : "Value failed validation."}`);
        }
    }
    for (const name of Object.keys(current.plugins)) {
        const plugin = findPlugin(name, plugins);
        if ((plugin?.required || plugin?.isDependency) && !Object.hasOwn(next.plugins, name)) throw new Error(`Keep the required ${name} configuration.`);
    }
    return next;
}

export interface RecoveryCopy {
    id: string;
    name: string;
    createdAt: number;
    text: string;
}

export async function saveRecoveryCopy(name: string): Promise<RecoveryCopy> {
    const label = name.trim();
    if (!label || label.length > 80 || /[\u0000-\u001f]/.test(label)) throw new Error("Enter a recovery name of 1 to 80 characters.");
    const text = configText();
    parseConfig(text);
    const copy: RecoveryCopy = { id: RECOVERY_PREFIX + crypto.randomUUID(), name: label, createdAt: Date.now(), text };
    await DataStore.set(copy.id, copy);
    return copy;
}

export async function loadRecoveryCopy(id: string): Promise<RecoveryCopy> {
    if (!id.startsWith(RECOVERY_PREFIX)) throw new Error("Invalid recovery identifier.");
    const copy = await DataStore.get<unknown>(id);
    if (!isRecord(copy) || copy.id !== id || typeof copy.name !== "string" || typeof copy.createdAt !== "number" || !Number.isFinite(copy.createdAt) || typeof copy.text !== "string") {
        throw new Error("This recovery copy is missing or unreadable. It has not been changed.");
    }
    parseConfig(copy.text);
    return { id, name: copy.name, createdAt: copy.createdAt, text: copy.text };
}

export async function listRecoveryCopies(): Promise<RecoveryCopy[]> {
    const keys = (await DataStore.keys()).filter((key): key is string => typeof key === "string" && key.startsWith(RECOVERY_PREFIX));
    return (await Promise.all(keys.map(loadRecoveryCopy))).sort((a, b) => b.createdAt - a.createdAt);
}

function syncObject(target: object, next: JsonObject, path = ""): void {
    for (const key of Object.keys(target)) if (!Object.hasOwn(next, key)) Reflect.deleteProperty(target, key);
    for (const [key, value] of Object.entries(next)) {
        const previous: unknown = Reflect.get(target, key);
        if (isRecord(previous) && isRecord(value) && !(path === "plugins" && value.enabled === false)) syncObject(previous, value as JsonObject, path ? `${path}.${key}` : key);
        else if (JSON.stringify(previous) !== JSON.stringify(value)) Reflect.set(target, key, value);
    }
}

let applying = false;
export async function applyConfig(text: string, base: string, reason: string, canApply = () => true): Promise<RecoveryCopy> {
    if (applying) throw new Error("Another configuration change is still running.");
    applying = true;
    try {
        const next = validateConfig(text);
        const check = () => {
            if (!canApply()) throw new Error("The preview was closed. No configuration changes were applied.");
            if (base !== configSnapshot()) throw new Error("Settings changed elsewhere. Reload the current configuration before applying this draft.");
        };
        check();
        const previous = parseConfig(configText());
        const copy = await saveRecoveryCopy(reason);
        check();
        try {
            syncObject(Settings, next);
            await VencordNative.settings.set(PlainSettings);
        } catch {
            syncObject(Settings, previous);
            SettingsStore.markAsChanged();
            throw new Error("Could not save the configuration. Previous values were restored in memory; the recovery copy is available.");
        }
        return copy;
    } finally {
        applying = false;
    }
}

export function cleanupCandidates(config: Config) {
    const enabled = new Set(Object.entries(config.plugins).filter(([, options]) => options.enabled === true)
        .map(([name]) => getPluginId(findPlugin(name, plugins) ?? { name })));
    return Object.entries(config.plugins).flatMap<{ name: string; kind: "removed" | "disabled"; }>(([name, options]) => {
        const plugin = findPlugin(name, plugins);
        if (!plugin) return [{ name, kind: "removed" }];
        if (getPluginId(plugin) === "TestcordHelper" || plugin.required || plugin.isDependency
            || enabled.has(getPluginId(plugin)) || options.enabled !== false
            || Object.keys(options).every(key => key === "enabled" || key === "isFavorite")) return [];
        return [{ name, kind: "disabled" }];
    });
}

export function cleanConfig(config: Config, selected: string[]): Config {
    const next = structuredClone(config);
    for (const { name, kind } of cleanupCandidates(config)) {
        if (!selected.includes(name)) continue;
        if (kind === "removed") delete next.plugins[name];
        else {
            next.plugins[name] = { enabled: false };
            if (Object.hasOwn(config.plugins[name], "isFavorite")) next.plugins[name].isFavorite = config.plugins[name].isFavorite;
        }
    }
    return next;
}
