/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { DefinedSettings } from "@utils/types";

export interface SettingsSchema {
    plugin: string;
    description?: string;
    settings: DefinedSettings;
    sections?: readonly { id: string; label: string; keys: readonly string[]; }[];
}

export interface KeybindDefinition {
    plugin: string;
    key: string;
    label: string;
    settings: DefinedSettings;
    enabledKey?: string;
    modifiersOnly?: boolean;
    unavailableReason?: string;
}

const schemas = new Map<string, SettingsSchema>();
const keybinds = new Map<string, KeybindDefinition>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const keybindId = ({ plugin, key }: Pick<KeybindDefinition, "plugin" | "key">) => `${plugin}:${key}`;

export function registerSchema(schema: SettingsSchema) {
    if (!schema.plugin.trim() || schema.sections?.some(section => section.keys.some(key => !Object.hasOwn(schema.settings.def, key))))
        throw new Error("Settings schema contains an unknown setting.");
    schemas.set(schema.plugin, schema);
    notify();
    return () => {
        if (schemas.get(schema.plugin) !== schema) return;
        schemas.delete(schema.plugin);
        notify();
    };
}

export function registerKeybind(definition: KeybindDefinition) {
    if (!definition.plugin.trim() || !Object.hasOwn(definition.settings.def, definition.key)
        || (definition.enabledKey && !Object.hasOwn(definition.settings.def, definition.enabledKey)))
        throw new Error("Keybind contains an unknown setting.");
    const id = keybindId(definition);
    keybinds.set(id, definition);
    notify();
    return () => {
        if (keybinds.get(id) !== definition) return;
        keybinds.delete(id);
        notify();
    };
}

export const getSchemas = () => [...schemas.values()];
export const getKeybinds = () => [...keybinds.values()];
export function onRegistryChange(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const MODIFIERS: Record<string, string> = { ctrl: "ctrl", control: "ctrl", alt: "alt", shift: "shift", meta: "meta", cmd: "meta", super: "meta" };

export function parseKeybind(value: string, modifiersOnly = false): string | null {
    if (value.length > 100) return null;
    const parts = value.toLowerCase().split("+").map(part => part.trim());
    if (parts.some(part => !part)) return null;
    const mods = new Set<string>();
    let code = "";
    for (const part of parts) {
        const mod = MODIFIERS[part];
        if (mod) {
            if (mods.has(mod)) return null;
            mods.add(mod);
        } else {
            if (code || modifiersOnly) return null;
            code = /^[a-z]$/.test(part) ? `key${part}` : /^\d$/.test(part) ? `digit${part}` : part;
            if (!/^(?:key[a-z]|digit[0-9]|f(?:[1-9]|1\d|2[0-4])|arrow(?:up|down|left|right)|backquote|backslash|bracketleft|bracketright|semicolon|quote|comma|period|slash|minus|equal|space|enter|tab|escape|backspace|delete|insert|home|end|pageup|pagedown)$/.test(code)) return null;
        }
    }
    if (modifiersOnly ? mods.size === 0 : !code) return null;
    return [...["ctrl", "alt", "shift", "meta"].filter(mod => mods.has(mod)), ...(code ? [code] : [])].join("+");
}

export function matchesKeybind(event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code">, value: string, modifiersOnly = false) {
    const parsed = parseKeybind(value, modifiersOnly);
    if (!parsed) return false;
    const parts = parsed.split("+");
    return event.ctrlKey === parts.includes("ctrl") && event.altKey === parts.includes("alt")
        && event.shiftKey === parts.includes("shift") && event.metaKey === parts.includes("meta")
        && (modifiersOnly ? /^Digit[1-9]$/.test(event.code) : parts.at(-1) === event.code.toLowerCase());
}

function active(definition: KeybindDefinition) {
    return definition.settings.store.enabled !== false && (!definition.enabledKey || definition.settings.store[definition.enabledKey] === true);
}

export function keybindConflicts(definition: KeybindDefinition, value: string) {
    const parsed = parseKeybind(value, definition.modifiersOnly);
    if (!parsed) return [];
    const expanded = definition.modifiersOnly ? Array.from({ length: 9 }, (_, i) => `${parsed}+digit${i + 1}`) : [parsed];
    return getKeybinds().filter(other => keybindId(other) !== keybindId(definition) && active(other)).filter(other => {
        const current = parseKeybind(String(other.settings.store[other.key]), other.modifiersOnly);
        return current && (other.modifiersOnly
            ? expanded.some(key => Array.from({ length: 9 }, (_, i) => `${current}+digit${i + 1}`).includes(key))
            : expanded.includes(current));
    });
}

export function updateKeybind(definition: KeybindDefinition, value: string) {
    if (keybinds.get(keybindId(definition)) !== definition) return "This keybind is no longer registered.";
    if (definition.unavailableReason) return definition.unavailableReason;
    const parsed = parseKeybind(value, definition.modifiersOnly);
    if (!parsed) return definition.modifiersOnly ? "Enter modifiers only, such as ctrl+alt. The layer adds digits 1 to 9." : "Enter a shortcut such as ctrl+Backquote.";
    const conflicts = active(definition) ? keybindConflicts(definition, parsed) : [];
    if (conflicts.length) return `Already used by ${conflicts.map(other => `${other.plugin}: ${other.label}`).join(", ")}.`;
    const check = definition.settings.def[definition.key].isValid?.call(definition.settings, parsed) ?? true;
    if (check !== true) return typeof check === "string" ? check : "Invalid keybind.";
    definition.settings.store[definition.key] = parsed;
    return null;
}

export function setKeybindEnabled(definition: KeybindDefinition, enabled: boolean) {
    if (keybinds.get(keybindId(definition)) !== definition) return "This keybind is no longer registered.";
    if (!definition.enabledKey) return "This keybind has no enable setting.";
    if (enabled && !parseKeybind(String(definition.settings.store[definition.key]), definition.modifiersOnly)) return "Save a valid shortcut before enabling it.";
    const conflicts = enabled ? keybindConflicts(definition, String(definition.settings.store[definition.key])) : [];
    if (conflicts.length) return `Already used by ${conflicts.map(other => `${other.plugin}: ${other.label}`).join(", ")}.`;
    definition.settings.store[definition.enabledKey] = enabled;
    return null;
}
