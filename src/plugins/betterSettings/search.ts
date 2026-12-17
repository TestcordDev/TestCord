/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isSettingHidden } from "@api/PluginManager";
import { OptionType, Plugin } from "@utils/types";

import { getSchemas, SettingsSchema } from "./registry";

export interface SettingResult {
    plugin: Plugin;
    schema: SettingsSchema;
    key?: string;
    label: string;
    description: string;
    section: string;
}

export function searchSettings(plugins: Record<string, Plugin>, query: string) {
    const byName = new Map(Object.values(plugins).map(plugin => [plugin.name, plugin]));
    const schemas = new Map(Object.values(plugins).filter(plugin => plugin.settings && !plugin.hidden).map(plugin => [plugin.name, {
        plugin: plugin.name, description: plugin.description, settings: plugin.settings
    } as SettingsSchema]));
    for (const schema of getSchemas()) schemas.set(schema.plugin, schema);
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const results: SettingResult[] = [];
    for (const schema of schemas.values()) {
        const plugin = byName.get(schema.plugin);
        if (!plugin || plugin.hidden) continue;
        const description = schema.description ?? plugin.description;
        results.push({ plugin, schema, label: schema.plugin, description, section: "" });
        for (const [key, setting] of Object.entries(schema.settings.def)) {
            if (setting.type === OptionType.CUSTOM || isSettingHidden(schema.settings, setting)) continue;
            const section = schema.sections?.find(section => section.keys.includes(key))?.label ?? "";
            results.push({ plugin, schema, key, label: "displayName" in setting ? setting.displayName ?? key : key, description: "description" in setting ? setting.description : "Custom setting", section });
        }
    }
    return results.filter(result => {
        if (!terms.length) return true;
        const text = `${result.schema.plugin} ${result.key ?? ""} ${result.label} ${result.description} ${result.section}`.toLowerCase();
        return terms.every(term => text.includes(term));
    })
        .sort((a, b) => a.schema.plugin.localeCompare(b.schema.plugin) || Number(Boolean(a.key)) - Number(Boolean(b.key)) || a.label.localeCompare(b.label));
}
