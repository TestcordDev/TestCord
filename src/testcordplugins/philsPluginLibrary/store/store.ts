/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { Settings, useSettings } from "@api/Settings";

export type PluginSettings = {
    [key: string]: any;
};

export type PluginUse<Z extends PluginSettings> = () => Z;
export type PluginGet<Z extends PluginSettings> = () => Z;
export type PluginSet<Z extends PluginSettings> = (s: Z | ((settings: Z) => Z | undefined)) => Z;
export type PluginInitializer<Z extends PluginSettings, T = Z> = (set: PluginSet<Z>, get: PluginGet<Z>) => T;
export interface PluginStore<Z extends PluginSettings> {
    use: PluginUse<Z>,
    get: PluginGet<Z>,
    set: PluginSet<Z>;
}

function createObjectProxy<T extends object>(obj1: T, onUpdate: (updatedObject: T) => void): T {
    const handler: ProxyHandler<T> = {
        set(target, property, value, receiver) {
            const success = Reflect.set(target, property, value, receiver);
            const nestedObj = (target as any)[property];

            if (typeof nestedObj === "object" && nestedObj !== null) {
                (target as any)[property] = createObjectProxy(nestedObj, () => { onUpdate(obj1); }); // On update will call itself until the top level object
            }

            onUpdate(obj1); // This will recursively call on nested objects
            return success;
        }
    };

    return new Proxy(obj1, handler);
}

function serializeStoreValue(value: unknown): unknown {
    if (value === undefined || typeof value === "function") return undefined;
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
        return value
            .map(item => serializeStoreValue(item))
            .filter(item => item !== undefined);
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        const serialized = serializeStoreValue(entry);
        if (serialized !== undefined) result[key] = serialized;
    }
    return result;
}

function serializeStoreObject(source: Record<string, unknown>): Record<string, unknown> {
    const serialized = serializeStoreValue(source) as Record<string, unknown> | undefined;
    const base = serialized && typeof serialized === "object" ? serialized : {};
    return {
        ...base,
        simpleMode: typeof source.simpleMode === "boolean" ? source.simpleMode : false,
        profiles: Array.isArray(source.profiles)
            ? (serializeStoreValue(source.profiles) as unknown[])
            : [],
        currentProfile: source.currentProfile && typeof source.currentProfile === "object"
            ? (serializeStoreValue(source.currentProfile) as Record<string, unknown>)
            : { name: "" }
    };
}

function hydrateStoreSettings(target: Record<string, any>, saved: Record<string, unknown>) {
    if (saved.simpleMode !== undefined) target.simpleMode = saved.simpleMode;
    target.profiles = Array.isArray(saved.profiles)
        ? (serializeStoreValue(saved.profiles) as unknown[])
        : (target.profiles || []);
    target.currentProfile = saved.currentProfile && typeof saved.currentProfile === "object"
        ? (serializeStoreValue(saved.currentProfile) as Record<string, unknown>)
        : (target.currentProfile || { name: "" });

    for (const [key, val] of Object.entries(saved)) {
        if (key === "simpleMode" || key === "profiles" || key === "currentProfile") continue;
        if (val !== undefined && typeof target[key] !== "function") {
            target[key] = serializeStoreValue(val);
        }
    }
}

const startupStates: Record<string, boolean> = {};
const settingStorage = new Map<string, any>();

export function createPluginStore<Z extends PluginSettings = {}>(pluginName: string, storeName: string, f: PluginInitializer<Z>): PluginStore<Z> {
    if (!Settings.plugins[pluginName])
        throw new Error("The specified plugin does not exist");

    if (!Settings.plugins[pluginName].stores)
        Settings.plugins[pluginName].stores = {};

    if (!Settings.plugins[pluginName].stores[storeName]) // Just incase the store doesn't exist we create it here (otherwise we crash)
        Settings.plugins[pluginName].stores[storeName] = {};

    const cacheKey = `${pluginName}:${storeName}`;
    startupStates[cacheKey] = false;

    const get: PluginGet<Z> = () => {
        const storeSettings = settingStorage.get(cacheKey);
        if (storeSettings && !startupStates[cacheKey]) { // Load saved data without the proxy attempting to overwrite it first
            const startupInfo = Settings.plugins[pluginName].stores[storeName] ?? {};
            hydrateStoreSettings(storeSettings, startupInfo);
            startupStates[cacheKey] = true;
        }

        return storeSettings;
    };

    const set: PluginSet<Z> = (s: ((settings: Z) => Z | undefined) | Z) => {
        const current = get();
        const next = typeof s === "function" ? s(current) : s;
        if (next && typeof next === "object" && current && next !== current) {
            for (const [key, val] of Object.entries(next)) {
                if (typeof val !== "function" && typeof (current as any)[key] !== "function") {
                    (current as any)[key] = val;
                }
            }
        }
        return current;
    };

    const settingsPath = `plugins.${pluginName}.*` as const;
    const use: PluginUse<Z> = () => {
        useSettings([settingsPath]).plugins[pluginName]?.stores?.[storeName];
        return get();
    };

    const savedSnapshot = { ...(Settings.plugins[pluginName].stores[storeName] ?? {}) };
    const initialSettings: Z = f(set, get);
    hydrateStoreSettings(initialSettings as Record<string, any>, savedSnapshot);

    const proxiedSettings = createObjectProxy(initialSettings as Record<string, any>, updateCallback) as Z; // Setup our proxy that allows us connections to the datastore

    function updateCallback(updatedObject: any) {
        if (!startupStates[cacheKey]) return; // Wait for the startup information to overwrite the blank proxy

        Settings.plugins[pluginName].stores[storeName] = serializeStoreObject(updatedObject);
    }

    for (const key of Object.keys(initialSettings)) {
        const val = (initialSettings as any)[key];
        if (typeof val === "object" && val !== null) {
            (proxiedSettings as any)[key] = val; // Set nested objects so they also become proxies
        }
    }
    settingStorage.set(cacheKey, proxiedSettings);
    startupStates[cacheKey] = true;
    updateCallback(proxiedSettings);

    return {
        use,
        get,
        set
    };
}
