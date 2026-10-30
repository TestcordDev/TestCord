/* * Testcord OG badge / user join-timestamp utilities. * * Tracks when users joined (stored join timestamp) and exposes helpers to * determine whether a user qualifies for the OG badge (joined before 2027). * The badge is based on the stored join timestamp, not the current date. */

import { localStorage } from "./localStorage";

/** Key used to persist per-user join timestamps in localStorage. */
export const OG_JOIN_TIMESTAMPS_KEY = "tc_user_join_timestamps";

/** Users who joined before 2027-01-01 qualify as OG. */
export const OG_CUTOFF = new Date("2027-01-01T00:00:00Z").getTime();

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

/** Whether the user joined before 2027 (qualifies for the OG badge). */
export function isOgUser(userId: string): boolean {
    const joinedAt = getJoinTimestamp(userId);
    return joinedAt != null && joinedAt < OG_CUTOFF;
}

/** Return a copy of all stored join timestamps. */
export function getJoinTimestamps(): Record<string, number> {
    return { ...readTimestamps() };
}
