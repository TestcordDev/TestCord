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

export interface SessionInfo {
    heartbeatSession: string;
    launchSignature: string;
    superProps: string;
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
    currentBatch: number;
    totalBatches: number;
    isRunning: boolean;
    status: string;
}

export interface SpoofOptions {
    count: number;
    hours: number;
    streamHours?: number;
    includeStreaming?: boolean;
    batchSize?: number;
    batchDelay?: number;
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
    version: 1;
    id: string;
    createdAt: number;
    updatedAt: number;
    games: Game[];
    nextIndex: number;
    options: {
        hours: number;
        streamHours: number;
        batchSize: number;
        batchDelay: number;
        fingerprint?: string;
    };
}

export interface ServerProgress {
    games: number;
    hours: number;
    streamHours: number;
    gameVarietyLabel: string | null;
    gameTimeLabel: string | null;
    streamingLabel: string | null;
    fetchedAt: number;
}
