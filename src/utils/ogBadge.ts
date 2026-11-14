/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { localStorage } from "./localStorage";

/** Key used to persist per-user join timestamps in localStorage. */
export const OG_JOIN_TIMESTAMPS_KEY = "tc_user_join_timestamps";

function readTimestamps(): Record<string, number> {
    try {
        const raw = localStorage.getItem(OG_JOIN_TIMESTAMPS_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, number>) : {};
    } catch {
        return {};
    }
}

/** Return the stored join timestamp (ms) for a user, if any. */
export function getJoinTimestamp(userId: string): number | undefined {
    return readTimestamps()[userId];
}

/** Persist a user's join timestamp (ms). Only stored once per user. */
export function storeJoinTimestamp(userId: string, joinedAt: number): void {
    try {
        const timestamps = readTimestamps();
        if (userId in timestamps) return;
        timestamps[userId] = joinedAt;
        localStorage.setItem(OG_JOIN_TIMESTAMPS_KEY, JSON.stringify(timestamps));
    } catch {
        // localStorage unavailable — ignore.
    }
}

/** Return a copy of all stored join timestamps. */
export function getJoinTimestamps(): Record<string, number> {
    return { ...readTimestamps() };
}
