/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type LocalRepeatMode = "off" | "playlist" | "track";

export interface ParsedTrackMeta {
    title: string;
    artist: string;
}

export function stripExtension(file: string): string {
    const base = file.split(/[\\/]/).pop() ?? file;
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
}

export function parseLocalTrackFilename(file: string): ParsedTrackMeta {
    const stem = stripExtension(file).trim();
    const sepIndex = stem.indexOf(" - ");
    if (sepIndex > 0) {
        const artist = stem.slice(0, sepIndex).trim();
        const title = stem.slice(sepIndex + 3).trim();
        if (artist && title) {
            return { artist, title };
        }
    }
    return { title: stem || file, artist: "" };
}

export function pickNextTrackIndex(
    currentIndex: number,
    length: number,
    direction: 1 | -1,
    shuffle: boolean,
    repeat: LocalRepeatMode,
    fromEnded: boolean,
    random: () => number = Math.random
): number | null {
    if (length <= 0) return null;

    const normalized = ((currentIndex % length) + length) % length;

    if (fromEnded && repeat === "track") {
        return normalized;
    }

    if (shuffle) {
        if (length === 1) {
            return fromEnded && repeat === "off" ? null : 0;
        }
        const pick = Math.floor(Math.min(Math.max(random(), 0), 0.9999999) * (length - 1));
        return pick >= normalized ? pick + 1 : pick;
    }

    if (fromEnded && repeat === "off") {
        const next = normalized + 1;
        return next < length ? next : null;
    }

    return ((normalized + direction) % length + length) % length;
}

export function formatLocalTime(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return "00:00";
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
