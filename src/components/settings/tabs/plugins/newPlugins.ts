/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const NEW_PLUGIN_WINDOW_SECONDS = 60 * 60 * 24 * 2;

export interface NewPluginsResolution {
    existingTimestamps: Record<string, number>;
    newPlugins: Set<string> | null;
    changed: boolean;
}

function hasSameEntries(a: Record<string, number> | undefined, b: Record<string, number>): boolean {
    if (!a) return false;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of bKeys) {
        if (!Object.prototype.hasOwnProperty.call(a, key) || a[key] !== b[key]) return false;
    }
    return true;
}

function isValidTimestamp(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function resolveNewPlugins(
    pluginNames: readonly string[],
    cachedPlugins: Record<string, number> | undefined,
    nowSeconds = Date.now() / 1000
): NewPluginsResolution {
    const existingTimestamps: Record<string, number> = {};

    if (!pluginNames.length) {
        return { existingTimestamps, newPlugins: null, changed: false };
    }

    const validCache = cachedPlugins && typeof cachedPlugins === "object" && !Array.isArray(cachedPlugins)
        ? cachedPlugins
        : undefined;

    if (!validCache || Object.keys(validCache).length === 0) {
        // Genuine first run: establish the baseline at 0 so initial plugins never
        // fall inside the recency window, while any plugin added later does.
        for (const p of pluginNames) existingTimestamps[p] = 0;
        return {
            existingTimestamps,
            newPlugins: null,
            changed: !hasSameEntries(validCache, existingTimestamps)
        };
    }

    const newPlugins: string[] = [];
    for (const p of pluginNames) {
        const cached = Object.prototype.hasOwnProperty.call(validCache, p)
            ? validCache[p]
            : undefined;
        const time = isValidTimestamp(cached) ? cached : nowSeconds;
        existingTimestamps[p] = time;

        if (time > 0 && (time + NEW_PLUGIN_WINDOW_SECONDS) > nowSeconds) {
            newPlugins.push(p);
        }
    }

    // Migrate legacy first-run profiles that stamped every baseline plugin with `now`
    // within the last 2 days: normalize the earliest cached baseline group to 0 while
    // keeping any plugins added after that baseline marked as new.
    if (newPlugins.length === pluginNames.length) {
        let minCachedTime = Infinity;
        for (const p of pluginNames) {
            if (!Object.prototype.hasOwnProperty.call(validCache, p)) continue;
            const cached = validCache[p];
            if (isValidTimestamp(cached) && cached > 0 && cached < minCachedTime) {
                minCachedTime = cached;
            }
        }

        if (minCachedTime < Infinity) {
            const filteredNew: string[] = [];
            for (const p of pluginNames) {
                const wasBaseline =
                    Object.prototype.hasOwnProperty.call(validCache, p) &&
                    validCache[p] === minCachedTime;
                if (wasBaseline) {
                    existingTimestamps[p] = 0;
                } else {
                    filteredNew.push(p);
                }
            }
            newPlugins.length = 0;
            newPlugins.push(...filteredNew);
        }
    }

    return {
        existingTimestamps,
        newPlugins: newPlugins.length ? new Set(newPlugins) : null,
        changed: !hasSameEntries(validCache, existingTimestamps)
    };
}
