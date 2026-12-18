/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Activity } from "@vencord/discord-types";
import { ActivityFlags, ActivityStatusDisplayType, ActivityType } from "@vencord/discord-types/enums";
import { ApplicationAssetUtils, FluxDispatcher } from "@webpack/common";

import { settings } from "../settings";
import { type Connection, type Track } from "./api";
import { loadLyricsSheet, lyricIndexAt, type LyricSheet, lyricsPath } from "./lyricsCache";
import {
    ensurePlaybackConnection,
    getPlaybackSnapshot,
    positionAt,
    subscribePlayback,
    trackId,
    trackKey
} from "./playback";

/**
 * Cider 2's public Discord application. Reusing it means the combined activity
 * is branded as Cider and can use Cider's artwork, without Music Controls having
 * to ship its own Discord application. Cider's own Rich Presence must be turned
 * off in Cider's settings when this is enabled so the two do not compete.
 */
const APP_ID = "1020414178047041627";
const SOCKET_ID = "CiderControls";
const TICK_INTERVAL = 1_000;
const MIN_DISPATCH_INTERVAL = 2_000;
const CONNECTION_RETRY = 10_000;
const LYRICS_RETRY = 30_000;
const MAX_DETAIL = 100;
const MAX_STATE = 120;
const MAX_TOOLTIP = 128;
const MAX_ASSET_CACHE = 64;

let running = false;
let shareLyrics = false;
let unsubscribe: (() => void) | undefined;
let ticker: ReturnType<typeof setInterval> | undefined;
let trailingTimer: ReturnType<typeof setTimeout> | undefined;

let updating = false;
let pending = false;
let generation = 0;

let lastKey: string | null = null;
let lastDispatchAt = 0;
let connectionRetryAt = 0;

let currentTrack = "";
let sheet: LyricSheet | undefined;
let sheetKey = "";
let lyricsAttemptKey = "";
let lyricsAttemptAt = 0;

const assetCache = new Map<string, Promise<string | undefined>>();

const graphemeSegmenter = typeof (Intl as any).Segmenter === "function"
    ? new (Intl as any).Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

function clip(value: string, max: number) {
    const text = value
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    if (!text) return "";

    const units: string[] = graphemeSegmenter
        ? Array.from(graphemeSegmenter.segment(text), (part: { segment: string; }) => part.segment)
        : Array.from(text);

    return units.length <= max ? text : units.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "…";
}

function field(value: string | undefined, max: number) {
    const text = clip(value ?? "", max);
    return text.length >= 2 ? text : undefined;
}

function clearActivity() {
    if (lastKey === null) return;

    lastKey = null;
    lastDispatchAt = 0;
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity: null,
        socketId: SOCKET_ID
    });
}

function coverAsset(url: string | undefined) {
    if (!url) return Promise.resolve(undefined);

    const resized = url.replaceAll("{w}", "512").replaceAll("{h}", "512");
    let asset = assetCache.get(resized);

    if (!asset) {
        if (assetCache.size >= MAX_ASSET_CACHE) {
            const oldest = assetCache.keys().next().value;
            if (oldest) assetCache.delete(oldest);
        }

        const created = ApplicationAssetUtils.fetchAssetIds(APP_ID, [resized])
            .then(ids => ids[0])
            .catch(() => undefined);
        asset = created;
        assetCache.set(resized, created);
    }

    return asset;
}

function resetLyrics() {
    sheet = undefined;
    sheetKey = "";
    lyricsAttemptKey = "";
    lyricsAttemptAt = 0;
}

async function loadCurrentLyrics(track: Track, connection: Connection) {
    if (!shareLyrics || !connection.scopes.includes("lyrics")) return;

    const key = `${trackKey(track)}\u0000${connection.token}`;
    if (sheetKey === key && sheet) return;
    if (lyricsAttemptKey === key && Date.now() - lyricsAttemptAt < LYRICS_RETRY) return;

    lyricsAttemptKey = key;
    lyricsAttemptAt = Date.now();
    const id = trackId(track);

    try {
        const loaded = await loadLyricsSheet(lyricsPath(id), connection.token, !id);
        if (!running || currentTrack !== trackKey(track)) return;

        sheet = loaded;
        sheetKey = key;
        lyricsAttemptKey = "";
        scheduleUpdate();
    } catch {
        // Keep the song/artist fallback; retry after the cooldown.
    }
}

function activityFor(snapshot: ReturnType<typeof getPlaybackSnapshot>): { activity: Activity | null; key?: string; } {
    const { playback, connection } = snapshot;
    const track = playback?.nowPlaying;

    if (!connection?.scopes.includes("playback") || !playback || !track || playback.state === "stopped") {
        return { activity: null };
    }

    const playing = playback.state === "playing";
    const position = positionAt(snapshot);
    const lyricPosition = Math.max(0, position + (settings.store.lyricDelay ?? 0) / 1000);
    const duration = playback.time?.duration ?? 0;
    const artist = track.artistName ?? "";
    const album = track.albumName ?? "";

    const detail = field(track.name, MAX_DETAIL);
    let state: string | undefined;

    if (!playing) {
        state = "Paused";
    } else {
        if (shareLyrics && sheet && sheet.source.timingType !== "None") {
            const line = lyricIndexAt(sheet, lyricPosition);
            const text = line >= 0 ? sheet.lines[line]?.text?.trim() : undefined;
            if (text) state = field([artist, `\u201c${text}\u201d`].filter(Boolean).join(" · "), MAX_STATE);
        }

        state ??= field(artist || album, MAX_STATE);
    }

    if (!detail && !state) return { activity: null };

    const activity: Activity = {
        application_id: APP_ID,
        name: "Cider",
        type: ActivityType.LISTENING,
        status_display_type: ActivityStatusDisplayType.DETAILS,
        details: detail,
        state,
        flags: ActivityFlags.INSTANCE
    };

    if (track.url?.startsWith("https://music.apple.com/")) {
        activity.details_url = track.url;
        activity.buttons = ["Open in Apple Music"];
        activity.metadata = { button_urls: [track.url] };
    }

    if (playing && duration > 0) {
        const now = Date.now();
        activity.timestamps = {
            start: Math.round(now - position * 1000),
            end: Math.round(now + (duration - position) * 1000)
        };
    }

    const key = JSON.stringify(activity, (name, value) => name === "timestamps" ? undefined : value);
    return { activity, key };
}

async function buildActivity() {
    const snapshot = getPlaybackSnapshot();
    const { activity, key } = activityFor(snapshot);

    if (!activity) return { activity: null, key: undefined };

    const track = snapshot.playback?.nowPlaying;
    const largeImage = await coverAsset(track?.artwork?.url);
    const tooltip = field(
        track?.albumName || [track?.name, track?.artistName].filter(Boolean).join(" — "),
        MAX_TOOLTIP
    );

    if (largeImage) {
        activity.assets = {
            large_image: largeImage,
            ...(tooltip ? { large_text: tooltip } : {})
        };
    }

    const finalKey = JSON.stringify(activity, (name, value) => name === "timestamps" ? undefined : value);
    return { activity, key: finalKey || key };
}

async function updatePresence() {
    if (!running) return;

    if (updating) {
        pending = true;
        return;
    }

    updating = true;
    const updateGeneration = ++generation;

    try {
        let snapshot = getPlaybackSnapshot();

        if (!snapshot.connection && Date.now() >= connectionRetryAt) {
            connectionRetryAt = Date.now() + CONNECTION_RETRY;
            await ensurePlaybackConnection();
            if (!running || updateGeneration !== generation) return;
            snapshot = getPlaybackSnapshot();
        }

        const track = snapshot.playback?.nowPlaying;
        const { connection } = snapshot;

        if (!track || !connection || snapshot.playback?.state === "stopped") {
            currentTrack = "";
            resetLyrics();
            clearActivity();
            return;
        }

        const key = trackKey(track);
        if (key !== currentTrack) {
            currentTrack = key;
            resetLyrics();
        }

        if (connection.scopes.includes("lyrics")) {
            void loadCurrentLyrics(track, connection);
        }

        const { activity, key: activityKey } = await buildActivity();
        if (!running || updateGeneration !== generation) return;

        // The track changed while artwork/lyrics were resolving. Let the newer
        // update publish the new track instead of briefly showing the old one.
        if (trackKey(getPlaybackSnapshot().playback?.nowPlaying) !== key) {
            pending = true;
            return;
        }

        if (!activity) {
            clearActivity();
            return;
        }

        if (activityKey === lastKey) return;

        const since = Date.now() - lastDispatchAt;
        if (lastDispatchAt && since < MIN_DISPATCH_INTERVAL) {
            clearTimeout(trailingTimer);
            trailingTimer = setTimeout(() => {
                trailingTimer = undefined;
                void updatePresence();
            }, MIN_DISPATCH_INTERVAL - since);
            return;
        }

        lastKey = activityKey ?? null;
        lastDispatchAt = Date.now();
        FluxDispatcher.dispatch({
            type: "LOCAL_ACTIVITY_UPDATE",
            activity,
            socketId: SOCKET_ID
        });
    } finally {
        if (updateGeneration === generation) {
            updating = false;
            if (pending && running) {
                pending = false;
                void updatePresence();
            }
        }
    }
}

function scheduleUpdate() {
    if (!running) return;
    if (updating) {
        pending = true;
        return;
    }
    void updatePresence();
}

export function configureCiderPresence(includeLyrics: boolean) {
    shareLyrics = includeLyrics;
    if (running) scheduleUpdate();
}

export function startCiderPresence(includeLyrics: boolean) {
    shareLyrics = includeLyrics;

    if (running) {
        scheduleUpdate();
        return;
    }

    running = true;
    lastKey = null;
    lastDispatchAt = 0;
    connectionRetryAt = 0;
    currentTrack = "";
    resetLyrics();
    unsubscribe = subscribePlayback(scheduleUpdate);
    ticker = setInterval(() => void updatePresence(), TICK_INTERVAL);
    void ensurePlaybackConnection();
    void updatePresence();
}

export function stopCiderPresence() {
    if (!running) return;

    running = false;
    generation++;
    updating = false;
    pending = false;
    unsubscribe?.();
    unsubscribe = undefined;
    clearInterval(ticker);
    ticker = undefined;
    clearTimeout(trailingTimer);
    trailingTimer = undefined;
    currentTrack = "";
    resetLyrics();
    clearActivity();
}
