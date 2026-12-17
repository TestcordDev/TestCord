/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DBSchema, IDBPDatabase, openDB } from "idb";

export interface PresenceStatus {
    hasBeenOnline: boolean;
    lastOffline: number | null;
}

interface LastOnlineDB extends DBSchema {
    presence: {
        key: string;
        value: PresenceStatus & { userId: string; };
    };
}

const DB_NAME = "LastOnlineIDB";
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<LastOnlineDB>> | undefined;

export function getDb() {
    return dbPromise ??= openDB<LastOnlineDB>(DB_NAME, DB_VERSION, {
        upgrade(db) {
            db.createObjectStore("presence", { keyPath: "userId" });
        }
    });
}

export async function getAllPresence(): Promise<Record<string, PresenceStatus>> {
    const db = await getDb();
    const records = await db.getAll("presence");
    return Object.fromEntries(records.map(r => [r.userId, { hasBeenOnline: r.hasBeenOnline, lastOffline: r.lastOffline }]));
}

export interface LoadPresenceOptions {
    maxAgeMs?: number;
    maxEntries?: number;
    onlyUserIds?: Set<string> | null;
}

export async function loadPresenceIntoMap(
    target: Map<string, PresenceStatus>,
    options: LoadPresenceOptions = {}
): Promise<void> {
    const db = await getDb();
    const { maxAgeMs, maxEntries = 4000, onlyUserIds = null } = options;
    const now = Date.now();
    const expiredKeys: string[] = [];

    if (onlyUserIds && onlyUserIds.size > 0) {
        const tx = db.transaction("presence", "readonly");
        for (const userId of onlyUserIds) {
            if (target.has(userId)) continue;
            const r = await tx.store.get(userId);
            if (!r) continue;
            if (maxAgeMs != null && r.lastOffline !== null && now - r.lastOffline > maxAgeMs) {
                expiredKeys.push(r.userId);
                continue;
            }
            if (target.size >= maxEntries) {
                const oldestKey = target.keys().next().value;
                if (oldestKey !== undefined) target.delete(oldestKey);
            }
            target.set(r.userId, { hasBeenOnline: r.hasBeenOnline, lastOffline: r.lastOffline });
        }
        await tx.done;
    } else {
        const tx = db.transaction("presence", "readonly");
        let cursor = await tx.store.openCursor();
        while (cursor) {
            const r = cursor.value;
            if (maxAgeMs != null && r.lastOffline !== null && now - r.lastOffline > maxAgeMs) {
                expiredKeys.push(r.userId);
            } else if (!target.has(r.userId)) {
                if (target.size >= maxEntries) {
                    const oldestKey = target.keys().next().value;
                    if (oldestKey !== undefined) target.delete(oldestKey);
                }
                target.set(r.userId, { hasBeenOnline: r.hasBeenOnline, lastOffline: r.lastOffline });
            }
            cursor = await cursor.continue();
        }
        await tx.done;
    }

    if (expiredKeys.length > 0) {
        void delPresenceBatch(expiredKeys).catch(() => undefined);
    }
}

export async function getPresenceFromDb(userId: string): Promise<PresenceStatus | null> {
    const db = await getDb();
    const r = await db.get("presence", userId);
    if (!r) return null;
    return { hasBeenOnline: r.hasBeenOnline, lastOffline: r.lastOffline };
}

export async function putPresenceBatch(entries: Array<[string, PresenceStatus]>) {
    if (!entries.length) return;
    const db = await getDb();
    const tx = db.transaction("presence", "readwrite");
    await Promise.all([
        ...entries.map(([userId, status]) => tx.store.put({ userId, ...status })),
        tx.done
    ]);
}

export async function delPresenceBatch(userIds: Array<string>) {
    if (!userIds.length) return;
    const db = await getDb();
    const tx = db.transaction("presence", "readwrite");
    await Promise.all([
        ...userIds.map(userId => tx.store.delete(userId)),
        tx.done
    ]);
}
