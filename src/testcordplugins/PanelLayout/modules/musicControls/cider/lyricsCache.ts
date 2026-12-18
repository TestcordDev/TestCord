/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { request } from "./api";

export interface LyricWord {
    start: number;
    end: number;
    text: string;
}

export interface LyricLine {
    start: number;
    end: number;
    text: string;
    empty: boolean;
    words?: LyricWord[];
}

export interface LyricSheet {
    id: string;
    source: {
        provider: string;
        timingType: "Line" | "Word" | "None";
        contributorName?: string;
    };
    writers?: string[];
    lines: LyricLine[];
}

export interface LyricsVariation {
    variationId: number;
    contributorName?: string;
    language?: string;
}

interface CacheEntry {
    at: number;
    promise: Promise<LyricSheet>;
}

const CACHE_TTL = 5 * 60_000;
const cache = new Map<string, CacheEntry>();

export function lyricsPath(id?: string) {
    return id ? `lyrics/${encodeURIComponent(id)}?words=true` : "lyrics/current?words=true";
}

/**
 * Shared so the modal, panel lyrics, and Rich Presence all reuse the same sheet and
 * in-flight request instead of asking Cider multiple times for the same track.
 */
export function loadLyricsSheet(path: string, token: string, force = false): Promise<LyricSheet> {
    const key = `${token}\u0000${path}`;
    const hit = cache.get(key);

    if (!force && hit && Date.now() - hit.at < CACHE_TTL) return hit.promise;

    const promise = request<LyricSheet>(path, token).then(({ data }) => data);
    cache.set(key, { at: Date.now(), promise });
    promise.catch(() => {
        const current = cache.get(key);
        if (current?.promise === promise) cache.delete(key);
    });

    return promise;
}

export function clearCiderLyricsCache() {
    cache.clear();
}

export function lyricIndexAt(sheet: LyricSheet | undefined, position: number) {
    if (!sheet || sheet.source.timingType === "None") return -1;

    return sheet.lines.findLastIndex(line =>
        !line.empty
        && line.text.trim().length > 0
        && line.start <= position
        && position < line.end
    );
}

export function nearbyLyricLines(sheet: LyricSheet | undefined, position: number, before = 1, after = 2) {
    const index = lyricIndexAt(sheet, position);

    if (!sheet) return { index, current: undefined, lines: [] as LyricLine[] };

    if (index < 0) {
        // Intro or instrumental break: preview the next line instead of
        // claiming the track has no lyrics.
        const next = sheet.lines
            .filter(line => !line.empty && line.text.trim() && line.start > position)
            .slice(0, after + 1);

        return { index, current: undefined, lines: next };
    }

    const lines: LyricLine[] = [];
    let seen = 0;

    for (let i = index; i < sheet.lines.length && seen < after + 1; i++) {
        const line = sheet.lines[i];
        if (line.empty || !line.text.trim()) continue;
        lines.push(line);
        seen++;
    }

    for (let i = index - 1; i >= 0 && lines.length < before + after + 1; i--) {
        const line = sheet.lines[i];
        if (line.empty || !line.text.trim()) continue;
        lines.unshift(line);
    }

    return { index, current: sheet.lines[index], lines };
}
