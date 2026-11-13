/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Note: Auto-translated

import { getEffectivePluginSettingsKey, isPluginEnabled, plugins } from "@api/PluginManager";
import { Settings } from "@api/Settings";

// Essential plugins that are never disabled
const TESTCORD_ESSENTIALS = ["PerformanceBoost"];

/** Determines if a plugin is essential and should not be disabled in performance mode. */
export function isEssentialPlugin(name: string): boolean {
    const p = (plugins as Record<string, { required?: boolean; isDependency?: boolean; }>)[name];
    const key = getEffectivePluginSettingsKey(name);
    return !!(p?.required || p?.isDependency) || TESTCORD_ESSENTIALS.includes(name) || TESTCORD_ESSENTIALS.includes(key);
}

/** Returns all togglable (non-essential) plugin names. */
export function togglablePlugins(): string[] {
    return Object.keys(plugins).filter(n => !isEssentialPlugin(n)).sort((a, b) => a.localeCompare(b));
}

/** Returns currently enabled togglable plugins. */
export function enabledTogglablePlugins(): string[] {
    return togglablePlugins().filter(n => isPluginEnabled(n));
}

/** Parses comma-separated keep list. */
export function parseKeep(raw: string): string[] {
    return (raw || "").split(",").map(s => s.trim()).filter(Boolean);
}

/**
 * Enters performance mode: disables non-essential plugins except exceptions, returns previously enabled list.
 */
export function enterPerformanceMode(keep: string[]): string[] {
    const keepSet = new Set(keep);
    const wasEnabled: string[] = [];
    for (const name of Object.keys(plugins)) {
        if (isEssentialPlugin(name) || !isPluginEnabled(name)) continue;
        const key = getEffectivePluginSettingsKey(name);
        wasEnabled.push(name);
        if (keepSet.has(name) || keepSet.has(key)) continue;
        const s = Settings.plugins[key];
        if (s) s.enabled = false;
    }
    return wasEnabled;
}

/** Exits performance mode: re-enables previously saved plugins. */
export function exitPerformanceMode(saved: string[]): void {
    for (const name of saved) {
        if (isEssentialPlugin(name)) continue;
        const key = getEffectivePluginSettingsKey(name);
        const s = Settings.plugins[key];
        if (s) s.enabled = true;
    }
}
