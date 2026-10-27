/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

export interface CatchLog {
    id: string;
    ballName: string;
    isShiny: boolean;
    isSpecial: boolean;
    cardStats?: string;
    rarity?: number;
    channelId?: string;
    messageId?: string;
    guildId?: string | null;
    channelName?: string;
    guildName?: string | null;
    timestamp: number;
}

const STORE_KEY = "Balldex_catches";
const MAX_CATCHES = 5000;
const listeners = new Set<() => void>();
let catches: CatchLog[] = [];
let loaded = false;
let loadPromise: Promise<CatchLog[]> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persistWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void; }> = [];

const notify = () => {
    for (const l of listeners) l();
};

function persistCatches() {
    return new Promise<void>((resolve, reject) => {
        persistWaiters.push({ resolve, reject });
        if (persistTimer !== undefined) return;
        persistTimer = setTimeout(() => {
            persistTimer = undefined;
            const snapshot = catches;
            const waiters = persistWaiters.splice(0);
            void Promise.resolve().then(() => DataStore.set(STORE_KEY, snapshot)).then(
                () => {
                    for (const waiter of waiters) waiter.resolve();
                },
                error => {
                    for (const waiter of waiters) waiter.reject(error);
                },
            );
        }, 100);
    });
}

export const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const getCatches = () => catches;

export async function loadCatches() {
    if (loaded) return catches;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        const saved = await DataStore.get<CatchLog[]>(STORE_KEY).catch(() => []);
        if (!loaded) {
            const savedCatches = Array.isArray(saved) ? saved : [];
            const existingIds = new Set(catches.map(c => c.id));
            catches = [...catches, ...savedCatches.filter(c => !existingIds.has(c.id))].slice(0, MAX_CATCHES);
            loaded = true;
            notify();
            if (catches.length !== savedCatches.length) void persistCatches().catch(() => {});
        }
        return catches;
    })();
    try {
        return await loadPromise;
    } finally {
        loadPromise = null;
    }
}

export function addCatch(entry: Omit<CatchLog, "id" | "timestamp">) {
    catches = [{ ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, timestamp: Date.now() }, ...catches].slice(0, MAX_CATCHES);
    notify();
    void persistCatches().catch(() => {});
}

export async function clearCatches() {
    catches = [];
    loaded = true;
    notify();
    await persistCatches();
}
