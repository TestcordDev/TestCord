/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { settings } from "@testcordplugins/PanelLayout/modules/musicControls/settings";
import { Track } from "@testcordplugins/PanelLayout/modules/musicControls/spotify/SpotifyStore";

import { getLyricsLrclib } from "./providers/lrclibAPI";
import { getLyricsSpicyLyrics } from "./providers/SpicyLyricsAPI";
import { getLyricsSpotify } from "./providers/SpotifyAPI";
import { LyricsData, Provider, SyncedLyric } from "./providers/types";

const LyricsCacheKey = "vc-panel-spotify-lyrics-v2";
const LegacyLyricsCacheKey = "1";
const MAX_LYRICS_CACHE_ENTRIES = 75;

function readLyricsCache(): Promise<Record<string, LyricsData | null>> {
    return DataStore.get<Record<string, LyricsData | null>>(LyricsCacheKey)
        .then(v => (v && typeof v === "object" ? v : {}))
        .catch(() => ({}));
}

async function writeLyricsCache(next: Record<string, LyricsData | null>): Promise<void> {
    const keys = Object.keys(next);
    if (keys.length > MAX_LYRICS_CACHE_ENTRIES) {
        for (const k of keys.slice(0, keys.length - MAX_LYRICS_CACHE_ENTRIES)) {
            delete next[k];
        }
    }
    await DataStore.set(LyricsCacheKey, next).catch(() => { });
}

interface NullLyricCacheEntry {
    [Provider.Lrclib]?: boolean;
    [Provider.Spotify]?: boolean;
    [Provider.SpicyLyrics]?: boolean;
}

const nullLyricCache = new Map<string, NullLyricCacheEntry>();

export const lyricFetchers = {
    [Provider.Spotify]: async (track: Track) => await getLyricsSpotify(track.id, settings.store.spotifyLyricsApiUrl),
    [Provider.Lrclib]: getLyricsLrclib,
    [Provider.SpicyLyrics]: async (track: Track) => await getLyricsSpicyLyrics(track.id, settings.store.spicyLyricsApiKey),
};

export const providers = Object.keys(lyricFetchers) as Provider[];

export async function getLyrics(track: Track | null): Promise<LyricsData | null> {
    if (!track || !track.id) return null;

    const cacheKey = track.id;
    const cached = await readLyricsCache();
    const requestedProvider = settings.store.lyricsProvider;
    const fallbackEnabled = settings.store.fallbackProvider;

    if (cached?.[cacheKey]) {
        const cachedData = cached[cacheKey]!;
        if (cachedData.lyricsVersions?.[requestedProvider]) {
            return {
                ...cachedData,
                useLyric: requestedProvider
            };
        }
        if (fallbackEnabled && cachedData.lyricsVersions?.[cachedData.useLyric]) {
            return cachedData;
        }
    }

    const nullCacheEntry = nullLyricCache.get(cacheKey);

    if (nullCacheEntry) {
        if (!fallbackEnabled && nullCacheEntry[requestedProvider]) {
            return null;
        }

        if (providers.every(p => nullCacheEntry[p])) {
            return null;
        }
    }

    const providersToTry = fallbackEnabled
        ? [requestedProvider, ...providers.filter(p => p !== requestedProvider)]
        : [requestedProvider];

    for (const provider of providersToTry) {
        const lyricsInfo = await lyricFetchers[provider](track);

        if (lyricsInfo) {
            const existingVersions = cached?.[cacheKey]?.lyricsVersions ?? {};
            const existingAttributions = cached?.[cacheKey]?.attributions ?? {};
            const mergedInfo: LyricsData = {
                ...lyricsInfo,
                useLyric: requestedProvider in lyricsInfo.lyricsVersions ? requestedProvider : lyricsInfo.useLyric,
                lyricsVersions: {
                    ...existingVersions,
                    ...lyricsInfo.lyricsVersions
                },
                attributions: {
                    ...existingAttributions,
                    ...(lyricsInfo.attributions ?? {})
                }
            };
            const nextCache = { ...cached };
            delete nextCache[cacheKey];
            nextCache[cacheKey] = mergedInfo;
            await writeLyricsCache(nextCache);
            return mergedInfo;
        }

        const updatedNullCacheEntry = nullLyricCache.get(cacheKey) || {};
        nullLyricCache.set(cacheKey, { ...updatedNullCacheEntry, [provider]: true });
    }

    return null;
}

export async function clearLyricsCache() {
    nullLyricCache.clear();
    await DataStore.set(LyricsCacheKey, {}).catch(() => { });
    await DataStore.del(LegacyLyricsCacheKey).catch(() => { });
}

export async function getLyricsCount(): Promise<number> {
    const cache = await readLyricsCache();
    return Object.keys(cache).length;
}

export async function updateLyrics(trackId: string, newLyrics: SyncedLyric[], provider: Provider) {
    const cache = await readLyricsCache();
    const current = cache[trackId];
    const nextCache = { ...cache };
    delete nextCache[trackId];
    nextCache[trackId] = {
        ...current,
        useLyric: provider,
        lyricsVersions: {
            ...current?.lyricsVersions,
            [provider]: newLyrics
        }
    };
    await writeLyricsCache(nextCache);
}

export async function removeTranslations() {
    const cache = await readLyricsCache();
    const newCache = {} as Record<string, LyricsData | null>;

    for (const [trackId, trackData] of Object.entries(cache)) {
        const { Translated, ...lyricsVersions } = trackData?.lyricsVersions || {};
        const newUseLyric = lyricsVersions[Provider.Spotify]
            ? Provider.Spotify
            : lyricsVersions[Provider.SpicyLyrics]
                ? Provider.SpicyLyrics
                : Provider.Lrclib;

        newCache[trackId] = { lyricsVersions, useLyric: newUseLyric };
    }

    await writeLyricsCache(newCache);
}

export async function migrateOldLyrics() {
    await DataStore.del(LegacyLyricsCacheKey).catch(() => { });
    const oldCache = await DataStore.get("SpotifyLyricsCache").catch(() => null);
    if (!oldCache || typeof oldCache !== "object" || !Object.entries(oldCache).length) return;

    const filteredCache = Object.entries(oldCache).filter(lrc => Array.isArray(lrc[1]));
    const result: Record<string, LyricsData | null> = {};

    filteredCache.forEach(([trackId, lyrics]) => {
        result[trackId] = {
            lyricsVersions: {
                // @ts-ignore
                LRCLIB: lyrics.map(({ time, text }) => ({ time, text }))
            },
            useLyric: Provider.Lrclib
        };
    });

    await writeLyricsCache(result);
    await DataStore.del("SpotifyLyricsCache").catch(() => { });
}
