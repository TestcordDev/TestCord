/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const EntityType = {
    STAGE_INSTANCE: 1,
    VOICE: 2,
    EXTERNAL: 3,
} as const;

export const EventStatus = {
    SCHEDULED: 1,
    ACTIVE: 2,
    COMPLETED: 3,
    CANCELED: 4,
} as const;

/** Everything needed to recreate an event identically. */
export interface EventSnapshot {
    name: string;
    description: string | null;
    /** unix ms */
    start: number | null;
    /** unix ms */
    end: number | null;
    privacyLevel: number;
    /** 1 = stage, 2 = voice channel, 3 = external */
    entityType: number;
    channelId: string | null;
    location: string | null;
    /** Cover image hash returned by Discord */
    image: string | null;
    /** Cover image as a data URI so it survives event deletion from the CDN */
    imageData: string | null;
    recurrenceRule: Record<string, any> | null;
}

export interface PinnedEvent {
    /** Stable pin ID (does not change on recreation) */
    uid: string;
    /** Current Discord event ID (changes on recreation) */
    eventId: string;
    guildId: string;
    snapshot: EventSnapshot;
    pinnedAt: number;
    recreations: number;
    failures: number;
    lastRecreatedAt: number | null;
    /** Loop protection: automatic recreation is paused */
    paused: boolean;
    /** Event completed or was canceled normally, so skip automatic recreation */
    ended: boolean;
    /** Edit protection: external changes revert to the saved snapshot */
    protect?: boolean;
    /** Number of reverted edits */
    reverts?: number;
}

export interface LogEntry {
    ts: number;
    guildId: string;
    pinUid: string;
    name: string;
    oldId: string;
    newId: string | null;
    ok: boolean;
    shifted: boolean;
    newStart: number | null;
    note: string | null;
    /** Defaults to recreation */
    kind?: "recreate" | "revert";
}

export interface PersistedState {
    v: 1;
    pins: PinnedEvent[];
    log: LogEntry[];
}
