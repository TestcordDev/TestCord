/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { UserStore } from "@webpack/common";

export interface SoundPlayRecord {
    soundId: string;
    userId: string;
    channelId: string;
    timestamp: number;
}

const MAX_PLAYS_PER_SOUND = 1000;
const MAX_PLAYS = 5000;

function isSoundPlay(play: SoundPlayRecord): boolean {
    return !!play && /^\d{1,20}$/.test(play.soundId) && /^\d{1,20}$/.test(play.userId)
        && /^\d{1,20}$/.test(play.channelId) && Number.isFinite(play.timestamp) && play.timestamp >= 0;
}

function storageKey(accountId: string | undefined) {
    if (!accountId) throw new Error("Sign in to view or save this account's sound history.");
    return `VoiceChannelLog_soundHistory:${accountId}`;
}

export function addSoundPlayToHistory(history: readonly SoundPlayRecord[], play: SoundPlayRecord): SoundPlayRecord[] {
    if (!isSoundPlay(play)) throw new Error("Invalid sound play.");
    let matching = 0;
    return [...history.filter(isSoundPlay), { ...play }].reverse()
        .filter(entry => entry.soundId !== play.soundId || ++matching <= MAX_PLAYS_PER_SOUND)
        .slice(0, MAX_PLAYS).reverse();
}

export function recordSoundPlay(play: SoundPlayRecord) {
    const key = storageKey(UserStore.getCurrentUser()?.id);
    return DataStore.update<SoundPlayRecord[]>(key, history => addSoundPlayToHistory(history ?? [], play));
}

export async function getSoundPlayHistory(soundId: string): Promise<SoundPlayRecord[]> {
    const accountId = UserStore.getCurrentUser()?.id;
    const history = await DataStore.get<SoundPlayRecord[]>(storageKey(accountId));
    if (UserStore.getCurrentUser()?.id !== accountId) throw new Error("Account changed. Open sound history again.");
    return (history ?? []).filter(play => isSoundPlay(play) && play.soundId === soundId);
}

export function getSoundPlaySummary(plays: readonly SoundPlayRecord[]): { plays: number; users: string[]; latest?: number; } {
    return {
        plays: plays.length,
        users: [...new Set(plays.map(play => play.userId))],
        latest: plays.length ? plays[plays.length - 1].timestamp : undefined
    };
}

export function formatSoundPlaySummary(summary: ReturnType<typeof getSoundPlaySummary>): string {
    if (!summary.plays) return "No saved plays";
    return `${summary.plays} plays by ${summary.users.length} ${summary.users.length === 1 ? "user" : "users"}`;
}

export function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

export function getCloneableSoundGuildIds(
    guilds: readonly { id: string; ownerId: string; }[],
    currentUserId: string,
    canCreateExpressions: (guildId: string) => boolean
): string[] {
    return guilds.filter(guild => guild.ownerId === currentUserId || canCreateExpressions(guild.id)).map(guild => guild.id);
}

export function shouldNotifyVoiceAlert(lastNotifiedAt: number | undefined, now: number, cooldownMs: number): boolean {
    return cooldownMs <= 0 || lastNotifiedAt === undefined || now - lastNotifiedAt >= cooldownMs;
}
