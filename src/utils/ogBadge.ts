/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { localStorage } from "./localStorage";

/** Key used to persist per-user join timestamps in localStorage. */
export const OG_JOIN_TIMESTAMPS_KEY = "tc_user_join_timestamps";

let cachedTimestamps: Record<string, number> | null = null;

function readTimestamps(): Record<string, number> {
    if (cachedTimestamps !== null) return cachedTimestamps;
    try {
        const raw = localStorage.getItem(OG_JOIN_TIMESTAMPS_KEY);
        if (!raw) return (cachedTimestamps = {});
        const parsed = JSON.parse(raw);
        cachedTimestamps = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, number>)
            : {};
        return cachedTimestamps;
    } catch {
        return (cachedTimestamps = {});
    }
}

/** Return the stored join timestamp (ms) for a user, if any. */
export function getJoinTimestamp(userId: string): number | undefined {
    return readTimestamps()[userId];
}

/** Persist a user's join timestamp (ms). Only stored once per user. */
export function storeJoinTimestamp(userId: string, joinedAt: number): void {
    const timestamps = readTimestamps();
    if (userId in timestamps) return;
    timestamps[userId] = joinedAt;
    try {
        localStorage.setItem(OG_JOIN_TIMESTAMPS_KEY, JSON.stringify(timestamps));
    } catch {
        // localStorage unavailable — keep in-memory cache intact.
    }
}

/** Return a copy of all stored join timestamps. */
export function getJoinTimestamps(): Record<string, number> {
    return { ...readTimestamps() };
}
