/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface LastMessageResult {
    id: string;
    timestamp: string | number;
}

interface CacheEntry {
    expiresAt: number;
    value?: LastMessageResult | null;
    pending?: Promise<LastMessageResult | null>;
}

const CACHE_LIMIT = 100;
const CACHE_TTL_MS = 2 * 60_000;
const cache = new Map<string, CacheEntry>();
let cacheGeneration = 0;

export function getCachedLastMessage(
    key: string,
    load: () => Promise<LastMessageResult | null>,
    now: () => number = Date.now
): Promise<LastMessageResult | null> {
    const current = cache.get(key);
    if (current?.pending) return current.pending;
    if (current && current.expiresAt > now()) return Promise.resolve(current.value ?? null);
    if (current) cache.delete(key);

    const generation = cacheGeneration;
    const entry: CacheEntry = { expiresAt: Number.POSITIVE_INFINITY };
    cache.set(key, entry);
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);

    const pending = Promise.resolve().then(load).then(value => {
        if (generation === cacheGeneration && cache.get(key) === entry) {
            entry.value = value;
            entry.expiresAt = now() + CACHE_TTL_MS;
            entry.pending = undefined;
        }
        return value;
    }, error => {
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
    });
    entry.pending = pending;
    return pending;
}

export function clearLastMessageCache() {
    cacheGeneration++;
    cache.clear();
}

export function isProfilePlacementEnabled(placement: "sidebar" | "modal" | "popout", placements: { sidebar: boolean; modal: boolean; popout: boolean; }) {
    return placement === "sidebar" ? placements.sidebar : placement === "modal" ? placements.modal : placements.popout;
}

export function formatLastMessageDate(timestamp: string | number) {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime())
        ? "Unknown date"
        : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}
