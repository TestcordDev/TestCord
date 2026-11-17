/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findStoreLazy } from "@webpack";
import { ChannelStore, RestAPI, showToast, Toasts, useEffect, UserStore,useState } from "@webpack/common";

import { MAX_IMAGE_BYTES, readImageBytes } from "./download";
import type { FrameMeta, SessionMeta } from "./native";
import { settings } from "./settings";
import {
    channelDisplayName,
    getBaseDir,
    getNative,
    guildNameOf,
    hourFolderName,
    hourStartOf,
    logger,
    NativeApi,
    sanitizeName,
    sleep,
    userNameOf
} from "./utils";

const VoiceStateStore = findStoreLazy("VoiceStateStore");
const ApplicationStreamPreviewStore = findStoreLazy("ApplicationStreamPreviewStore");
const ApplicationStreamingStore = findStoreLazy("ApplicationStreamingStore");
const PresenceStore = findStoreLazy("PresenceStore");

const START_DELAY_MS = 3000;
const BETWEEN_REQUESTS_MS = 250;
/**
 * How many consecutive polls a streamer may be absent before leaving the active recording list.
 * This does not close the folder: one session equals one hour (see hourStartOf), so if the streamer
 * returns within the same hour, frames continue going into the same folder.
 */
const SESSION_GRACE_TICKS = 2;
const QUOTA_PAUSE_MS = 120_000;
const LOW_DISK_PAUSE_MS = 300_000;
const MAX_LOOP_DELAY_MS = 300_000;
/** Skip re-downloading if the preview URL has not changed, up to this safety recheck interval. */
const URL_RECHECK_MS = 10 * 60_000;
const RETENTION_EVERY_MS = 6 * 3600_000;

type Source = "guild" | "channel" | "group" | "user";

interface Target {
    guildId: string | null;
    channelId: string;
    userId: string;
    sources: Set<Source>;
}

type SessionState = "pending" | "ok" | "no-preview" | "error" | "capped";
type Outcome = "new" | "same" | "idle" | "fail";

interface Session {
    key: string;
    target: Target;
    parts: string[];
    /** Start of the hour (local time) this session belongs to. One session equals one hour per streamer. */
    hourStart: number;
    isPrivate: boolean;
    sources: Set<Source>;
    guildName: string;
    channelName: string;
    userName: string;
    startedAt: number;
    frames: number;
    lastHash: string | null;
    lastFrameAt: number | null;
    missed: number;
    state: SessionState;
    capped: boolean;
    activity: string | null;
    // polling state
    nextDueAt: number;
    unchanged: number;
    lastUrl: string | null;
    lastDownloadAt: number;
}

export interface SessionStatus {
    key: string;
    userId: string;
    /** Start of the hour this session belongs to (one session equals one hour). */
    hourStart: number;
    guildName: string;
    channelName: string;
    userName: string;
    sources: string[];
    activity: string | null;
    frames: number;
    startedAt: number;
    lastFrameAt: number | null;
    state: SessionState;
}

export interface CaptureCounters {
    startedAt: number;
    ticks: number;
    requests: number;
    noPreview: number;
    rateLimited: number;
    downloads: number;
    downloadedBytes: number;
    saved: number;
    savedBytes: number;
    duplicates: number;
    /** Polls where downloading was skipped because the preview URL did not change. */
    skippedSameUrl: number;
    errors: number;
    pruned: number;
    prunedBytes: number;
}

export interface CaptureStatus {
    sessions: SessionStatus[];
    lastError: string | null;
    pausedReason: string | null;
    /** User-toggled pause state. */
    paused: boolean;
    savedThisRun: number;
    counters: CaptureCounters;
}

const freshCounters = (): CaptureCounters => ({
    startedAt: Date.now(),
    ticks: 0,
    requests: 0,
    noPreview: 0,
    rateLimited: 0,
    downloads: 0,
    downloadedBytes: 0,
    saved: 0,
    savedBytes: 0,
    duplicates: 0,
    skippedSameUrl: 0,
    errors: 0,
    pruned: 0,
    prunedBytes: 0
});

const sessions = new Map<string, Session>();
/**
 * Streamers who stopped mid-hour. Their counters (frame count, last hash) are kept until the hour ends
 * so resuming within the same hour continues in the same folder instead of starting a new short session.
 */
const retired = new Map<string, Session>();
const listeners = new Set<(s: CaptureStatus) => void>();
const reported = new Set<string>();
const counters: CaptureCounters = freshCounters();

let generation = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let retentionTimer: ReturnType<typeof setInterval> | null = null;
let retentionFirst: ReturnType<typeof setTimeout> | null = null;
let backoffUntil = 0;
let pausedUntil = 0;
let pausedReason: string | null = null;
let lastError: string | null = null;
let quotaWarned = false;
let lowDiskWarned = false;
let failStreak = 0;
/** Poll loop callback for the active run and whether a tick is currently executing. */
let loopFn: (() => void) | null = null;
let ticking = false;
let lastTickEnd = 0;
let voiceDebounce: ReturnType<typeof setTimeout> | null = null;
let captureCtrl: AbortController | null = null;

// ───────────── clamped settings ─────────────

const clampNum = (v: unknown, min: number, def: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.max(min, n) : def;
};

export const getIntervalSec = () => clampNum(settings.store.intervalSec, 10, 30);
export const getMaxTotalBytes = () => clampNum(settings.store.maxTotalMB, 50, 2048) * 1024 * 1024;
export const getMaxFrames = () => Math.floor(clampNum(settings.store.maxFramesPerSession, 10, 3000));
export const getMinFreeBytes = () => clampNum(settings.store.minFreeMB, 100, 500) * 1024 * 1024;

// ───────────── status / subscriptions ─────────────

export const isPaused = () => !!settings.store.paused;

export function getCaptureStatus(): CaptureStatus {
    return {
        sessions: [...sessions.values()].map(s => ({
            key: s.key,
            userId: s.target.userId,
            hourStart: s.hourStart,
            guildName: s.guildName,
            channelName: s.channelName,
            userName: s.userName,
            sources: [...s.sources],
            activity: s.activity,
            frames: s.frames,
            startedAt: s.startedAt,
            lastFrameAt: s.lastFrameAt,
            state: s.state
        })),
        lastError,
        pausedReason: Date.now() < pausedUntil ? pausedReason : null,
        paused: isPaused(),
        savedThisRun: counters.saved,
        counters: { ...counters }
    };
}

export function subscribeStatus(cb: (s: CaptureStatus) => void): () => void {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
}

/** React hook that updates after every poll tick and on pause or resume. */
export function useCaptureStatus(): CaptureStatus {
    const [s, setS] = useState<CaptureStatus>(getCaptureStatus);
    useEffect(() => subscribeStatus(setS), []);
    return s;
}

/**
 * Like useCaptureStatus, but only re-renders when the selected value changes.
 * Avoids re-rendering the entire plugin modal every 30 seconds for a single badge.
 * `select` must be pure and stable across renders (captured on mount).
 */
export function useCaptureSelector<T>(select: (s: CaptureStatus) => T): T {
    const [v, setV] = useState<T>(() => select(getCaptureStatus()));
    useEffect(() => {
        setV(select(getCaptureStatus()));
        return subscribeStatus(st => {
            const next = select(st);
            setV(prev => Object.is(prev, next) ? prev : next);
        });
    }, []);
    return v;
}

export function statusLabel(s: CaptureStatus): string {
    if (s.paused) return "Paused";
    if (s.pausedReason) return `Paused: ${s.pausedReason}`;
    if (s.sessions.length) return `Recording (${s.sessions.length})`;
    return trackedCount() ? "Waiting for streams" : "Nothing tracked";
}

export function trackedCount(): number {
    const st = settings.store;
    return (st.trackedGuilds?.length ?? 0) + (st.trackedChannels?.length ?? 0)
        + (st.trackedGroups?.length ?? 0) + (st.trackedUsers?.length ?? 0);
}

function emit() {
    if (!listeners.size) return; // skip building status when there are no subscribers
    const st = getCaptureStatus();
    for (const l of [...listeners]) {
        try { l(st); } catch (e) { logger.error("status listener failed", e); }
    }
}

/**
 * Schedules the next poll sooner than usual, throttled to once per 8 seconds
 * unless forced, and never while a tick is running or capture is paused.
 */
function scheduleSoon(delay: number, force = false) {
    if (ticking || !loopFn || isPaused()) return;
    if (!force && Date.now() - lastTickEnd < 8000) return;
    if (timer != null) clearTimeout(timer);
    const gen = generation;
    timer = setTimeout(() => { if (gen === generation) loopFn?.(); }, delay);
}

/** Resets adaptive polling delays and triggers an immediate capture tick. */
export function captureNow() {
    for (const s of sessions.values()) s.nextDueAt = 0;
    scheduleSoon(300, true);
}

/**
 * Handles VOICE_STATE_UPDATES (subscribed via plugin flux). Refreshes LIVE badges in the UI
 * within ~0.6s and schedules an early poll when a newly live tracked streamer has no active session.
 */
export function onVoiceStateUpdates() {
    if (voiceDebounce != null) return;
    voiceDebounce = setTimeout(() => {
        voiceDebounce = null;
        try {
            emit();
            if (loopFn && collectTargets().some(t => !sessions.has(`${t.channelId}:${t.userId}`))) scheduleSoon(2500);
        } catch (e) {
            logger.warn("voice state refresh failed", e);
        }
    }, 600);
}

export function setPaused(v: boolean) {
    settings.store.paused = v;
    if (v) {
        captureCtrl?.abort();
        captureCtrl = new AbortController();
        retireAll();
    }
    emit();
}

function reportOnce(id: string, message: string) {
    lastError = message;
    if (reported.has(id)) return;
    reported.add(id);
    logger.warn(message);
    try { showToast(`StreamPreviewCapture: ${message}`, Toasts.Type.FAILURE); } catch { /* ignore */ }
}

// ───────────── helpers ─────────────

async function hashBytes(b: Uint8Array): Promise<string> {
    try {
        if (typeof crypto !== "undefined" && crypto.subtle) {
            const d = await crypto.subtle.digest("SHA-256", b as BufferSource);
            return Array.from(new Uint8Array(d), x => x.toString(16).padStart(2, "0")).join("");
        }
    } catch { /* fallback below */ }
    let h = 0x811c9dc5;
    for (let i = 0; i < b.length; i++) {
        h ^= b[i];
        h = Math.imul(h, 0x01000193);
    }
    return `fnv-${b.length}-${(h >>> 0).toString(16)}`;
}

function decodeDataUrl(url: string): Uint8Array | null {
    const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url);
    if (!m) return null;
    try {
        if (m[2]) {
            const bin = atob(m[3]);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        }
        return new TextEncoder().encode(decodeURIComponent(m[3]));
    } catch {
        return null;
    }
}

async function downloadBytes(url: string, native: NativeApi, signal: AbortSignal): Promise<Uint8Array | null> {
    if (url.startsWith("data:")) {
        const decoded = decodeDataUrl(url);
        return decoded && decoded.byteLength <= MAX_IMAGE_BYTES ? decoded : null;
    }

    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
        const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
        if (r.ok) return await readImageBytes(r, ctrl.signal);
    } catch {
        if (signal.aborted) return null;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
    }

    if (signal.aborted) return null;
    const requestId = crypto.randomUUID();
    const cancelNative = () => { void native.cancelFetch(requestId).catch(() => undefined); };
    signal.addEventListener("abort", cancelNative, { once: true });
    try {
        const r = await native.fetchUrl(url, requestId);
        if (signal.aborted) return null;
        if (r?.ok && r.data) {
            const d: any = r.data;
            const bytes = d instanceof Uint8Array ? d : new Uint8Array(d);
            return bytes.byteLength <= MAX_IMAGE_BYTES ? bytes : null;
        }
    } catch { /* ignore */ } finally {
        signal.removeEventListener("abort", cancelNative);
    }
    return null;
}

const streamKeyOf = (t: { guildId: string | null; channelId: string; userId: string; }) =>
    t.guildId ? `guild:${t.guildId}:${t.channelId}:${t.userId}` : `call:${t.channelId}:${t.userId}`;

function activityOf(userId: string): string | null {
    try {
        const acts: any[] = PresenceStore.getActivities(userId) ?? [];
        const a = acts.find(x => x?.type === 0 && x?.name) ?? acts.find(x => x?.type === 1 && x?.name);
        return a?.name ? String(a.name).slice(0, 80) : null;
    } catch {
        return null;
    }
}

function viewersOf(key: string): number | null {
    try {
        const v = ApplicationStreamingStore.getViewerIds?.(key);
        return Array.isArray(v) ? v.length : null;
    } catch {
        return null;
    }
}

// ───────────── Discord data sources ─────────────

function voiceStatesOfGuild(guildId: string): any[] {
    try {
        if (typeof VoiceStateStore.getVoiceStates === "function")
            return Object.values(VoiceStateStore.getVoiceStates(guildId) ?? {});
        const all = VoiceStateStore.getAllVoiceStates?.();
        return Object.values(all?.[guildId] ?? {});
    } catch {
        return [];
    }
}

function voiceStatesOfChannel(channelId: string): any[] {
    try {
        if (typeof VoiceStateStore.getVoiceStatesForChannel === "function")
            return Object.values(VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {});
    } catch { /* fallback below */ }
    const ch: any = ChannelStore.getChannel(channelId);
    if (!ch?.guild_id) return [];
    return voiceStatesOfGuild(ch.guild_id).filter(s => (s.channelId ?? s.channel_id) === channelId);
}

/** Finds a user's voice state across all servers and private calls. */
function voiceStateOfUser(userId: string): any | null {
    let found: any = null;
    try {
        const all = VoiceStateStore.getAllVoiceStates?.();
        if (all && typeof all === "object") {
            for (const gid in all) {
                const st = all[gid]?.[userId];
                if (st && (st.channelId ?? st.channel_id)) { found = st; break; }
            }
        }
    } catch { /* fallback below */ }
    if (!found) {
        try { found = VoiceStateStore.getVoiceStateForUser?.(userId) ?? null; } catch { /* ignore */ }
    }
    return found;
}

/** Returns the number of live streamers in a server, whether tracked or not. */
export function getLiveStreamers(guildId: string): number {
    try {
        return voiceStatesOfGuild(guildId).filter(s => s?.selfStream && (s.channelId ?? s.channel_id)).length;
    } catch {
        return 0;
    }
}

export function getLiveStreamersInChannel(channelId: string): number {
    try {
        return voiceStatesOfChannel(channelId).filter(s => s?.selfStream).length;
    } catch {
        return 0;
    }
}

export function isUserLive(userId: string): boolean {
    try {
        return !!voiceStateOfUser(userId)?.selfStream;
    } catch {
        return false;
    }
}

function collectTargets(): Target[] {
    const out = new Map<string, Target>();
    const selfId = UserStore.getCurrentUser()?.id;
    const skipSelf = !!settings.store.skipSelf;

    const add = (src: Source, fallbackGuildId: string | null, st: any) => {
        if (!st?.selfStream) return;
        const channelId: string | undefined = st.channelId ?? st.channel_id;
        const userId: string | undefined = st.userId ?? st.user_id;
        if (!channelId || !userId) return;
        if (skipSelf && userId === selfId) return;
        const ch: any = ChannelStore.getChannel(channelId);
        // private and group calls have no guild_id, so they use the `call:` stream key
        const guildId: string | null = ch ? (ch.guild_id ?? null) : fallbackGuildId;
        const key = `${channelId}:${userId}`;
        const ex = out.get(key);
        if (ex) ex.sources.add(src);
        else out.set(key, { guildId, channelId, userId, sources: new Set([src]) });
    };

    for (const gid of settings.store.trackedGuilds ?? [])
        for (const st of voiceStatesOfGuild(gid)) add("guild", gid, st);

    for (const cid of settings.store.trackedChannels ?? []) {
        const ch: any = ChannelStore.getChannel(cid);
        if (!ch) continue;
        for (const st of voiceStatesOfChannel(cid)) add("channel", ch.guild_id ?? null, st);
    }

    for (const cid of settings.store.trackedGroups ?? []) {
        if (!ChannelStore.getChannel(cid)) continue;
        for (const st of voiceStatesOfChannel(cid)) add("group", null, st);
    }

    for (const uid of settings.store.trackedUsers ?? []) {
        const st = voiceStateOfUser(uid);
        if (st) add("user", st.guildId ?? null, st);
    }

    return [...out.values()];
}

async function fetchPreviewUrl(t: Target): Promise<string | null> {
    const key = streamKeyOf(t);
    try {
        const res: any = await RestAPI.get({ url: `/streams/${key}/preview` });
        const url = res?.body?.url;
        if (typeof url === "string" && url) return url;
    } catch (e: any) {
        const status = e?.status ?? e?.statusCode;
        if (status === 429) {
            const ra = Number(e?.body?.retry_after);
            backoffUntil = Date.now() + (ra > 0 ? ra * 1000 : 30_000) + 1000;
            throw e;
        }
        // 404 means no preview is available yet; for other errors fall back to the internal store
    }
    try {
        const u = ApplicationStreamPreviewStore.getPreviewURL(t.guildId, t.channelId, t.userId);
        return typeof u === "string" && u ? u : null;
    } catch {
        return null;
    }
}

// ───────────── sessions ─────────────

/** Moves a streamer out of active sessions while keeping their counters until the end of the hour. */
function retireSession(key: string) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    if (s.frames > 0) retired.set(key, s);
}

function retireAll() {
    for (const key of [...sessions.keys()]) retireSession(key);
}

/**
 * A session represents one hour of recording for a streamer in a channel. Its folder is named
 * after the start of the hour (e.g. 2026-10-30_14-00-00), so brief stream restarts within the hour
 * stay in the same session and a new folder is only opened when the next hour begins.
 * `prev` is a retired session from the same hour whose folder and counters are resumed.
 */
function createSession(t: Target, hourStart: number, prev?: Session): Session {
    const isPrivate = !t.guildId;
    const ch: any = ChannelStore.getChannel(t.channelId);
    const guildName = isPrivate ? (ch?.type === 3 ? "Group Chats" : "Direct Messages") : guildNameOf(t.guildId!);
    const level0 = isPrivate ? `${guildName}__${ch?.type === 3 ? "gdm" : "dm"}` : `${sanitizeName(guildName)}__${t.guildId}`;
    const channelName = channelDisplayName(t.channelId);
    const userName = userNameOf(t.guildId, t.userId);
    const resume = prev && prev.hourStart === hourStart ? prev : null;

    return {
        key: `${t.channelId}:${t.userId}`,
        target: t,
        // reuse previous folder names on resume so a mid-hour nickname change does not split the session
        parts: resume
            ? resume.parts
            : [level0, `${sanitizeName(channelName)}__${t.channelId}`, `${sanitizeName(userName)}__${t.userId}`, hourFolderName(hourStart)],
        hourStart,
        isPrivate,
        sources: new Set(t.sources),
        guildName,
        channelName,
        userName,
        startedAt: resume?.startedAt ?? Date.now(),
        frames: resume?.frames ?? 0,
        lastHash: resume?.lastHash ?? null,
        lastFrameAt: resume?.lastFrameAt ?? null,
        missed: 0,
        state: resume?.capped ? "capped" : "pending",
        capped: resume?.capped ?? false,
        activity: resume?.activity ?? null,
        nextDueAt: 0,
        unchanged: 0,
        lastUrl: resume?.lastUrl ?? null,
        lastDownloadAt: resume?.lastDownloadAt ?? 0
    };
}

function sessionMeta(s: Session): SessionMeta {
    return {
        startedAt: s.startedAt,
        sources: [...s.sources],
        guildId: s.target.guildId,
        guildName: s.isPrivate ? null : s.guildName,
        channelId: s.target.channelId,
        channelName: s.channelName,
        userId: s.target.userId,
        userName: s.userName,
        isPrivate: s.isPrivate
    };
}

/** Adaptive polling: slows down polling for unchanged previews up to 4x the base interval. */
function scheduleNext(s: Session, r: Outcome) {
    if (r === "new") s.unchanged = 0;
    else if (r !== "fail") s.unchanged++;

    if (!settings.store.adaptivePolling || r === "fail") {
        s.nextDueAt = 0;
        return;
    }
    const mult = Math.min(4, 1 + Math.floor(s.unchanged / 2));
    s.nextDueAt = Date.now() + Math.max(0, getIntervalSec() * 1000 * mult - 1500);
}

// ───────────── single frame capture ─────────────

async function captureOne(s: Session, native: NativeApi, gen: number, signal: AbortSignal): Promise<Outcome> {
    const active = () => gen === generation && !isPaused() && !signal.aborted;
    if (!active() || s.capped) return "idle";

    if (s.frames >= getMaxFrames()) {
        s.capped = true;
        s.state = "capped";
        showToast(`StreamPreviewCapture: Reached frame limit for ${s.userName}'s session.`, Toasts.Type.MESSAGE);
        return "idle";
    }

    counters.requests++;
    const url = await fetchPreviewUrl(s.target);
    if (!active()) return "idle";
    if (!url) {
        s.state = "no-preview";
        counters.noPreview++;
        return "idle";
    }

    const isData = url.startsWith("data:");
    const now = Date.now();
    if (!isData && url === s.lastUrl && now - s.lastDownloadAt < URL_RECHECK_MS) {
        s.state = "ok";
        counters.skippedSameUrl++;
        return "same";
    }

    const t0 = performance.now();
    const bytes = await downloadBytes(url, native, signal);
    const fetchMs = Math.round(performance.now() - t0);
    if (!active()) return "idle";
    if (!bytes) {
        s.state = "error";
        counters.errors++;
        reportOnce("download", "Failed to download preview (CDN unreachable?).");
        return "fail";
    }
    counters.downloads++;
    counters.downloadedBytes += bytes.length;
    s.lastUrl = isData ? null : url;
    s.lastDownloadAt = now;

    const hash = await hashBytes(bytes);
    if (!active()) return "idle";
    if (hash === s.lastHash) {
        s.state = "ok";
        counters.duplicates++;
        return "same";
    }

    let host: string | null = null;
    if (!isData) {
        try { host = new URL(url).hostname; } catch { /* ignore */ }
    }
    s.activity = activityOf(s.target.userId) ?? s.activity;
    const meta: FrameMeta = {
        capturedAt: now,
        hash,
        activity: s.activity,
        viewers: viewersOf(streamKeyOf(s.target)),
        host,
        fetchMs
    };

    const baseDir = await getBaseDir();
    if (!active()) return "idle";
    const res = await native.saveFrame(baseDir, s.parts, bytes, {
        maxTotalBytes: getMaxTotalBytes(),
        minFreeBytes: getMinFreeBytes(),
        meta,
        session: s.frames === 0 ? sessionMeta(s) : undefined
    });

    if (res?.ok) {
        s.lastHash = hash;
        s.frames++;
        s.lastFrameAt = Date.now();
        s.state = "ok";
        counters.saved++;
        counters.savedBytes += res.bytes ?? bytes.length;
        quotaWarned = false;
        lowDiskWarned = false;
        return "new";
    }

    if (res?.error === "quota") {
        pausedUntil = Date.now() + QUOTA_PAUSE_MS;
        pausedReason = "storage limit reached";
        lastError = "Storage limit reached.";
        if (!quotaWarned) {
            quotaWarned = true;
            showToast("StreamPreviewCapture: Storage limit reached, recording paused.", Toasts.Type.FAILURE);
        }
        return "idle";
    }

    if (res?.error === "low-disk") {
        pausedUntil = Date.now() + LOW_DISK_PAUSE_MS;
        pausedReason = "low free disk space";
        lastError = "Low free disk space.";
        if (!lowDiskWarned) {
            lowDiskWarned = true;
            showToast("StreamPreviewCapture: Low disk space, recording paused.", Toasts.Type.FAILURE);
        }
        return "idle";
    }

    s.state = "error";
    counters.errors++;
    if (res?.error === "not-image") reportOnce("not-image", "Server returned non-image data instead of a preview.");
    else reportOnce(`save:${res?.error}`, `Failed to save frame (${res?.error ?? "unknown error"}).`);
    return "fail";
}

// ───────────── poll loop ─────────────

async function tick(gen: number) {
    const native = getNative();
    if (!native) {
        reportOnce("native", "Native helper is unavailable (requires desktop client with native.ts support).");
        return;
    }
    if (isPaused()) return;
    if (Date.now() < pausedUntil) return;
    if (Date.now() < backoffUntil) return;

    counters.ticks++;
    const targets = collectTargets();
    const seen = new Set(targets.map(t => `${t.channelId}:${t.userId}`));

    // Hourly folders from previous hours are closed, so their retired counters can be dropped.
    const hourAtStart = hourStartOf();
    for (const [k, r] of retired) {
        if (r.hourStart !== hourAtStart) retired.delete(k);
    }

    for (const [k, s] of sessions) {
        if (!seen.has(k) && ++s.missed >= SESSION_GRACE_TICKS) retireSession(k);
    }

    let attempted = 0;
    let failed = 0;

    for (const t of targets) {
        if (gen !== generation || isPaused()) return;
        if (Date.now() < backoffUntil || Date.now() < pausedUntil) break;

        const key = `${t.channelId}:${t.userId}`;
        const hourNow = hourStartOf();
        let s = sessions.get(key);
        if (s && s.hourStart !== hourNow) {
            // A new hour started while the streamer is still live, so open the next hourly session.
            s = createSession(t, hourNow);
            sessions.set(key, s);
        } else if (!s) {
            s = createSession(t, hourNow, retired.get(key));
            retired.delete(key);
            sessions.set(key, s);
            // Only notify for explicitly tracked users, and skip notifications on the initial startup tick.
            if (counters.ticks > 1 && settings.store.notifyOnStart && t.sources.has("user")) {
                showToast(`🔴 ${s.userName} started streaming in ${s.channelName}`, Toasts.Type.MESSAGE);
            }
        }
        s.missed = 0;
        for (const src of t.sources) s.sources.add(src);

        if (s.nextDueAt > Date.now()) continue; // adaptive polling: not due yet

        attempted++;
        const signal = captureCtrl?.signal ?? new AbortController().signal;
        try {
            const r = await captureOne(s, native, gen, signal);
            if (gen !== generation || isPaused() || signal.aborted) return;
            if (r === "fail") failed++;
            scheduleNext(s, r);
        } catch (e: any) {
            if ((e?.status ?? e?.statusCode) === 429) {
                counters.rateLimited++;
            } else {
                failed++;
                counters.errors++;
                s.state = "error";
                reportOnce(`err:${e?.message ?? e}`, `Capture error: ${e?.message ?? e}`);
                logger.warn("capture failed", e);
            }
        }
        await sleep(BETWEEN_REQUESTS_MS);
    }

    // back off when every attempt in the tick fails to avoid hammering network and disk
    failStreak = attempted > 0 && failed === attempted ? failStreak + 1 : 0;
}

async function runRetention() {
    const days = Math.floor(Number(settings.store.retentionDays));
    if (!(days >= 1)) return;
    const native = getNative();
    if (!native) return;
    try {
        const base = await getBaseDir();
        const r = await native.pruneOld(base, days);
        if (r.deleted) {
            counters.pruned += r.deleted;
            counters.prunedBytes += r.freedBytes;
            logger.info(`retention: deleted ${r.deleted} sessions, freed ${r.freedBytes} B`);
        }
    } catch (e) {
        logger.warn("retention failed", e);
    }
}

export function startCapture() {
    stopCapture();
    const gen = ++generation;
    captureCtrl = new AbortController();

    reported.clear();
    Object.assign(counters, freshCounters());
    lastError = null;
    quotaWarned = false;
    lowDiskWarned = false;
    failStreak = 0;
    backoffUntil = 0;
    pausedUntil = 0;
    pausedReason = null;

    const loop = async () => {
        if (gen !== generation) return;
        ticking = true;
        try {
            await tick(gen);
        } catch (e) {
            logger.error("tick failed", e);
        } finally {
            ticking = false;
            lastTickEnd = Date.now();
            if (gen === generation) {
                emit();
                const mult = Math.min(8, 2 ** Math.min(failStreak, 3));
                timer = setTimeout(loop, Math.min(MAX_LOOP_DELAY_MS, getIntervalSec() * 1000 * mult));
            }
        }
    };
    loopFn = loop;
    timer = setTimeout(loop, START_DELAY_MS);

    retentionFirst = setTimeout(runRetention, 30_000);
    retentionTimer = setInterval(runRetention, RETENTION_EVERY_MS);
}

export function stopCapture() {
    generation++;
    captureCtrl?.abort();
    captureCtrl = null;
    if (timer != null) clearTimeout(timer);
    if (retentionFirst != null) clearTimeout(retentionFirst);
    if (retentionTimer != null) clearInterval(retentionTimer);
    timer = retentionFirst = null;
    retentionTimer = null;
    if (voiceDebounce != null) clearTimeout(voiceDebounce);
    voiceDebounce = null;
    loopFn = null;
    ticking = false;
    sessions.clear();
    retired.clear();
    emit();
}
