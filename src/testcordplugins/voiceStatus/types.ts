/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type PinScope = "channel" | "global";

/** text === null means "keep empty" mode */
export interface Pin {
    id: string;
    scope: PinScope;
    targetId: string | null;
    targetName: string;
    text: string | null;
    created: number;
    hits: number;
    lastHit: number;
}

export interface QueueItem { id: string; text: string; seconds: number; }
export interface Queue { items: QueueItem[]; active: boolean; loop: boolean; defaultSeconds: number; }
export interface Data { enabled: boolean; pins: Pin[]; queue: Queue; }

export interface RawChannel {
    id: string;
    name: string;
    type: number;
    guild_id?: string | null;
    parent_id?: string | null;
    status?: string | null;
    voiceChannelStatus?: string | null;
}
export interface VoiceState { userId: string; channelId?: string | null; guildId?: string | null; }
