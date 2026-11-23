/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface Game {
    id: string;
    name: string;
    exe: string;
}

export interface VoiceContext {
    channelId: string;
    guildId: string | null;
    channelType: number;
    mediaSessionId: string | null;
    rtcConnectionId: string | null;
}

export interface SpoofLog {
    id: string;
    timestamp: number;
    type: "info" | "success" | "warn" | "error";
    message: string;
}

export interface SpoofProgress {
    total: number;
    sent: number;
    hours: number;
    streamHours?: number;
    activeSessions: number;
    isRunning: boolean;
    status: string;
}

export interface SpoofOptions {
    count: number;
    hours: number;
    streamHours?: number;
    concurrency?: number;
    fingerprint?: string;
    onProgress?: (progress: SpoofProgress) => void;
    onLog?: (log: SpoofLog) => void;
}

export interface SpooferStats {
    totalGamesClaimed: number;
    totalHoursClaimed: number;
    totalStreamHoursClaimed: number;
    usedGames: string[];
    fingerprint: string;
}

export interface SpoofJob {
    version: 2;
    id: string;
    createdAt: number;
    updatedAt: number;
    games: Game[];
    launched: number;
    completed: number;
    sessionHours: number;
    streamHours: number;
    concurrency: number;
    fingerprint?: string;
}

export interface BadgeProgress {
    owned: boolean;
    current: number;
    threshold: number | null;
    unit: string | null;
    tier: string | null;
    label: string | null;
}

export interface ServerProgress {
    variety: BadgeProgress;
    time: BadgeProgress;
    streaming: BadgeProgress;
    fetchedAt: number;
}
