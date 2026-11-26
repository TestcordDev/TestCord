/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { lookupVerifiedTestcordUser } from "@plugins/_api/badges/userBadgeAuth";
import { Logger } from "@utils/Logger";
import { Constants, RestAPI, UserStore } from "@webpack/common";

const logger = new Logger("TestcordWatch");

// ───────────────────────────── types ─────────────────────────────

export interface Rec {
    id: string;
    name?: string;
    avatar?: string | null;
    lastChecked?: number;
    lastAttempt?: number;
    lastError?: string;
    unavailable?: boolean;
    hasBadge?: boolean;
}

export interface PendingAlert {
    id: string;
    name: string;
    avatar: string | null;
    detectedAt: number;
}

export interface WatchConfig {
    watchIds: string;
    intervalMinutes: number;
}

export type WatchStatus = "waiting" | "found" | "confirmed" | "unavailable" | "error";
export type Reason = "start" | "timer" | "manual" | "sync" | "retry" | "focus";

export interface Handlers {
    /** Called right when new users are detected (restored = alerts that survived a restart). */
    onAlert?(alerts: PendingAlert[], restored: boolean): void;
}

interface Token { cancelled: boolean; }

type CheckResult =
    | { kind: "ok"; hasBadge: boolean; name?: string; avatar?: string | null; }
    | { kind: "unavailable"; status: number; }
    | { kind: "failed"; message: string; fatal?: boolean; }
    | { kind: "cancelled"; };

interface Persisted {
    v: 1;
    records: Rec[];
    pending: PendingAlert[];
    confirmed: [string, number][];
}

// ───────────────────────────── state ─────────────────────────────

export const state = {
    version: 0,
    loaded: false,
    ids: [] as string[],
    invalid: [] as string[],
    records: new Map<string, Rec>(),
    pending: new Map<string, PendingAlert>(),
    confirmed: new Map<string, number>(),
    running: false,
    currentId: null as string | null,
    message: "",
    lastCycleAt: 0,
    nextAt: 0
};

/** Timings; tests shrink them, production values are the defaults. */
export const _internals = {
    pauseMs: 1500, // pause between two users inside a cycle
    readyDelayMs: 4000, // wait after the client is logged in
    readyPollMs: 1500,
    minIntervalMs: 5 * 60 * 1000,
    quickRetryMs: 60 * 1000, // re-run after a cycle with failures
    quickRetryMax: 5,
    netRetryBaseMs: 1000,
    netRetryMax: 5,
    rateLimitMinMs: 1000,
    rateLimitMaxMs: 10 * 60 * 1000,
    saveDebounceMs: 400,
    settingsDebounceMs: 1500
};

const STORE_KEY = "TestcordWatch_v1";
const MAX_IDS = 100;
let activeAccountId = "";

function currentAccountId(): string {
    try {
        const id = (UserStore as any).getCurrentUser?.()?.id;
        return typeof id === "string" ? id : "";
    } catch {
        return "";
    }
}

function storeKey(accountId = activeAccountId || currentAccountId()): string {
    return accountId ? `${STORE_KEY}:${accountId}` : STORE_KEY;
}

// ───────────────────────────── helpers ─────────────────────────────

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const isSnowflake = (s: unknown): s is string => typeof s === "string" && /^\d{15,25}$/.test(s);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function num(v: unknown, d: number) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
}

let getConfig: () => Partial<WatchConfig> = () => ({});
let handlers: Handlers = {};

export function configure(fn: () => Partial<WatchConfig>) {
    getConfig = fn;
}

export function setHandlers(h: Handlers) {
    handlers = h;
}

function cfg() {
    let c: Partial<WatchConfig> = {};
    try { c = getConfig() ?? {}; } catch { /* defaults */ }
    const minutes = num(c.intervalMinutes, 15);
    return {
        watchIds: typeof c.watchIds === "string" ? c.watchIds : "",
        intervalMs: Math.max(_internals.minIntervalMs, Math.round(clamp(minutes, 0, 1440) * 60000))
    };
}

/** Accepts raw IDs and <@id> mentions separated by spaces, commas, semicolons or newlines. */
export function parseIds(raw: string): { ids: string[]; invalid: string[]; } {
    const ids: string[] = [];
    const invalid: string[] = [];
    for (const tok of String(raw ?? "").split(/[\s,;]+/)) {
        if (!tok) continue;
        const m = /^<@!?(\d+)>$/.exec(tok);
        const id = m ? m[1] : tok;
        if (isSnowflake(id)) {
            if (!ids.includes(id)) ids.push(id);
        } else if (!invalid.includes(tok)) {
            invalid.push(tok);
        }
    }
    if (ids.length > MAX_IDS) {
        invalid.push(...ids.splice(MAX_IDS).map(i => `${i} (limit ${MAX_IDS})`));
    }
    return { ids, invalid };
}

// ───────────────────────────── notifications ─────────────────────────────

const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function emit() {
    for (const l of [...listeners]) {
        try { l(); } catch (e) { logger.error("listener failed", e); }
    }
}

function notify(immediate = false) {
    state.version++;
    if (immediate) {
        if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; }
        emit();
        return;
    }
    if (notifyTimer) return;
    notifyTimer = setTimeout(() => { notifyTimer = null; emit(); }, 120);
}

export function subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

function emitAlert(alerts: PendingAlert[], restored: boolean) {
    if (!alerts.length) return;
    try { handlers.onAlert?.(alerts, restored); } catch (e) { logger.error("alert handler failed", e); }
}

// ───────────────────────────── persistence ─────────────────────────────

let dirty = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function markDirty() {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; void flush(); }, _internals.saveDebounceMs);
}

export async function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!dirty) return;
    dirty = false;
    try {
        const payload: Persisted = {
            v: 1,
            records: [...state.records.values()],
            pending: [...state.pending.values()],
            confirmed: [...state.confirmed.entries()]
        };
        await DataStore.set(storeKey(), payload);
    } catch (e) {
        dirty = true;
        logger.error("failed to save data", e);
    }
}

export async function load(accountId = currentAccountId()) {
    activeAccountId = accountId;
    state.records.clear();
    state.pending.clear();
    state.confirmed.clear();
    try {
        const data = await DataStore.get<Persisted>(storeKey(accountId));
        if (data && data.v === 1) {
            for (const r of data.records ?? []) {
                if (!r || !isSnowflake(r.id) || state.records.has(r.id)) continue;
                state.records.set(r.id, {
                    id: r.id,
                    name: typeof r.name === "string" ? r.name : undefined,
                    avatar: typeof r.avatar === "string" ? r.avatar : null,
                    lastChecked: typeof r.lastChecked === "number" ? r.lastChecked : undefined,
                    lastAttempt: typeof r.lastAttempt === "number" ? r.lastAttempt : undefined,
                    lastError: typeof r.lastError === "string" ? r.lastError : undefined,
                    unavailable: !!r.unavailable,
                    hasBadge: !!r.hasBadge
                });
            }
            for (const p of data.pending ?? []) {
                if (!p || !isSnowflake(p.id) || typeof p.detectedAt !== "number" || state.pending.has(p.id)) continue;
                state.pending.set(p.id, {
                    id: p.id,
                    name: typeof p.name === "string" && p.name ? p.name : p.id,
                    avatar: typeof p.avatar === "string" ? p.avatar : null,
                    detectedAt: p.detectedAt
                });
            }
            for (const pair of data.confirmed ?? []) {
                if (!Array.isArray(pair)) continue;
                const [id, ts] = pair;
                if (isSnowflake(id) && typeof ts === "number" && !state.confirmed.has(id)) state.confirmed.set(id, ts);
            }
        }
    } catch (e) {
        logger.error("failed to load saved data", e);
    }
    state.loaded = true;
    notify();
}

// ───────────────────────────── the watch list ─────────────────────────────

let syncTimer: ReturnType<typeof setTimeout> | null = null;

/** Re-reads the settings; returns ids that have never been checked. Forgets everything about removed ids. */
export function syncList(): string[] {
    const { watchIds } = cfg();
    const { ids, invalid } = parseIds(watchIds);
    state.ids = ids;
    state.invalid = invalid;

    const keep = new Set(ids);
    let changed = false;
    for (const id of [...state.records.keys()]) if (!keep.has(id)) { state.records.delete(id); changed = true; }
    for (const id of [...state.pending.keys()]) if (!keep.has(id)) { state.pending.delete(id); changed = true; }
    for (const id of [...state.confirmed.keys()]) if (!keep.has(id)) { state.confirmed.delete(id); changed = true; }
    if (changed) markDirty();
    notify();

    return ids.filter(id => !state.records.get(id)?.lastChecked && !state.pending.has(id) && !state.confirmed.has(id));
}

/** Call when a setting changed: debounced, so typing in the ID field doesn't fire a check per key. */
export function settingsChanged() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
        syncTimer = null;
        if (!started) return;
        const fresh = syncList();
        armScheduler();
        if (fresh.length) void runCycle("sync", fresh);
    }, _internals.settingsDebounceMs);
}

export function statusOf(id: string): WatchStatus {
    if (state.confirmed.has(id)) return "confirmed";
    if (state.pending.has(id)) return "found";
    const r = state.records.get(id);
    if (r?.unavailable) return "unavailable";
    if (r?.lastError) return "error";
    return "waiting";
}

// ───────────────────────────── network ─────────────────────────────

async function wait(ms: number, token: Token) {
    const end = Date.now() + ms;
    while (!token.cancelled && Date.now() < end) await sleep(Math.min(250, Math.max(0, end - Date.now())));
}

function errStatus(e: any): number | undefined {
    return typeof e?.status === "number" ? e.status : undefined;
}

/** Raw profile request: does not touch UserProfileStore. */
async function fetchProfile(id: string): Promise<{ hasBadge: boolean; name?: string; avatar?: string | null; }> {
    const res: any = await (RestAPI as any).get({
        url: (Constants as any).Endpoints.USER_PROFILE(id),
        query: { with_mutual_guilds: false, with_mutual_friends: false, with_mutual_friends_count: false },
        retries: 0
    });
    const body = res?.body ?? res;
    const user = body?.user && typeof body.user === "object" ? body.user : null;
    const profile = body?.user_profile && typeof body.user_profile === "object" ? body.user_profile : null;
    if (!profile && !user) throw Object.assign(new Error("Unexpected profile response"), { unexpected: true });
    const auth = await lookupVerifiedTestcordUser(id, true).catch(() => null);
    return {
        hasBadge: auth?.testcordUser === true,
        name: user ? (user.global_name || user.username || undefined) : undefined,
        avatar: user && typeof user.avatar === "string" ? user.avatar : null
    };
}

/**
 * One user. 429 is retried until Discord answers (waiting retry_after each time).
 * Network/5xx errors are retried a few times with backoff, then reported as failed.
 */
async function checkOne(id: string, token: Token): Promise<CheckResult> {
    let netFails = 0;
    let backoff = _internals.netRetryBaseMs;
    for (; ;) {
        if (token.cancelled) return { kind: "cancelled" };
        try {
            const r = await fetchProfile(id);
            return { kind: "ok", ...r };
        } catch (e: any) {
            const status = errStatus(e);
            if (status === 429) {
                const ra = Number(e?.body?.retry_after ?? e?.retry_after);
                const ms = clamp((Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000) + 250, _internals.rateLimitMinMs, _internals.rateLimitMaxMs);
                state.message = `Discord rate limit (429): retrying in ${Math.ceil(ms / 1000)}s`;
                notify();
                await wait(ms, token);
                continue;
            }
            if (status === 401) return { kind: "failed", message: "Unauthorized (401)", fatal: true };
            if (status === 403 || status === 404) return { kind: "unavailable", status };
            netFails++;
            if (netFails >= _internals.netRetryMax) {
                return { kind: "failed", message: String(e?.message ?? status ?? "Network error") };
            }
            await wait(backoff, token);
            backoff = Math.min(backoff * 2, 60000);
        }
    }
}

// ───────────────────────────── cycle ─────────────────────────────

let started = false;
let life: Token = { cancelled: false };
let rerun = false;
let quickRetries = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function raiseAlert(id: string, name?: string, avatar?: string | null) {
    if (state.pending.has(id) || state.confirmed.has(id)) return;
    const alert: PendingAlert = {
        id,
        name: name || state.records.get(id)?.name || id,
        avatar: avatar ?? state.records.get(id)?.avatar ?? null,
        detectedAt: Date.now()
    };
    state.pending.set(id, alert);
    markDirty();
    notify(true);
    emitAlert([alert], false);
}

export async function runCycle(reason: Reason, only?: string[]): Promise<void> {
    if (!started || !state.loaded) return;
    if (state.running) {
        if (reason === "manual") rerun = true;
        return;
    }
    state.running = true;
    const token = life; // a restart creates a new token, an old cycle must not keep running with it
    let hadFailures = false;
    try {
        const allowed = new Set(state.ids);
        const targets = (only ?? state.ids).filter(id => allowed.has(id) && !state.confirmed.has(id) && !state.pending.has(id));

        for (let i = 0; i < targets.length; i++) {
            if (token.cancelled) break;
            if (i > 0) await wait(_internals.pauseMs, token);
            if (token.cancelled) break;
            const id = targets[i];
            state.currentId = id;
            state.message = `Checking ${state.records.get(id)?.name ?? id}…`;
            notify();

            const res = await checkOne(id, token);
            if (res.kind === "cancelled") break;

            // the id may have been removed from the list while we were waiting
            if (!allowed.has(id) || !state.ids.includes(id)) continue;
            const rec: Rec = state.records.get(id) ?? { id };
            const now = Date.now();
            rec.lastAttempt = now;

            if (res.kind === "ok") {
                rec.lastChecked = now;
                rec.lastError = undefined;
                rec.unavailable = false;
                rec.hasBadge = res.hasBadge;
                if (res.name) rec.name = res.name;
                if (res.avatar !== undefined) rec.avatar = res.avatar;
                state.records.set(id, rec);
                markDirty();
                if (res.hasBadge) raiseAlert(id, rec.name, rec.avatar);
            } else if (res.kind === "unavailable") {
                rec.lastChecked = now;
                rec.unavailable = true;
                rec.lastError = undefined;
                state.records.set(id, rec);
                markDirty();
            } else {
                hadFailures = true;
                rec.lastError = res.message;
                state.records.set(id, rec);
                markDirty();
                if (res.fatal) {
                    state.message = `Stopped: ${res.message}`;
                    break;
                }
            }
            notify();
        }
    } catch (e) {
        hadFailures = true;
        logger.error("cycle failed", e);
    } finally {
        state.running = false;
        state.currentId = null;
        state.lastCycleAt = Date.now();
        state.message = hadFailures ? "Completed with errors, retrying soon" : "Check complete";
        notify(true);
        void flush();
    }

    if (token.cancelled) return;

    if (hadFailures && quickRetries < _internals.quickRetryMax) {
        quickRetries++;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; void runCycle("retry"); }, _internals.quickRetryMs);
    } else if (!hadFailures) {
        quickRetries = 0;
    }
    if (rerun) {
        rerun = false;
        void runCycle("manual");
    }
}

// ───────────────────────────── alerts: confirm / re-arm ─────────────────────────────

export function confirm(id: string) {
    const p = state.pending.get(id);
    if (!p) return;
    state.pending.delete(id);
    state.confirmed.set(id, Date.now());
    markDirty();
    notify(true);
}

export function confirmAll() {
    if (!state.pending.size) return;
    const now = Date.now();
    for (const id of state.pending.keys()) state.confirmed.set(id, now);
    state.pending.clear();
    markDirty();
    notify(true);
}

/** Forget a confirmation so the user is watched (and can alert) again. */
export function rearm(id: string) {
    if (!state.confirmed.delete(id)) return;
    markDirty();
    notify(true);
    void runCycle("manual", [id]);
}

export function checkNow() {
    return runCycle("manual");
}

// ───────────────────────────── scheduling ─────────────────────────────

let intervalTimer: ReturnType<typeof setInterval> | null = null;
let readyPoll: ReturnType<typeof setInterval> | null = null;
let readyTimer: ReturnType<typeof setTimeout> | null = null;
let focusBound = false;

function armScheduler() {
    if (intervalTimer) clearInterval(intervalTimer);
    const ms = cfg().intervalMs;
    state.nextAt = Date.now() + ms;
    intervalTimer = setInterval(() => {
        state.nextAt = Date.now() + ms;
        notify();
        void runCycle("timer");
    }, ms);
}

function loggedIn(): boolean {
    try { return !!(UserStore as any).getCurrentUser?.(); } catch { return false; }
}

function whenReady(cb: () => void) {
    const go = () => {
        readyTimer = setTimeout(() => { readyTimer = null; if (!life.cancelled) cb(); }, _internals.readyDelayMs);
    };
    if (loggedIn()) { go(); return; }
    readyPoll = setInterval(() => {
        if (life.cancelled) { if (readyPoll) clearInterval(readyPoll); readyPoll = null; return; }
        if (loggedIn()) {
            if (readyPoll) clearInterval(readyPoll);
            readyPoll = null;
            go();
        }
    }, _internals.readyPollMs);
}

function onFocus() {
    if (!started || state.running || !state.lastCycleAt) return;
    if (Date.now() - state.lastCycleAt > cfg().intervalMs * 1.5) void runCycle("focus");
}

export async function refreshAccount() {
    const next = currentAccountId();
    if (!started || next === activeAccountId) return;
    await flush();
    await load(next);
    if (!started) return;
    syncList();
    emitAlert([...state.pending.values()], true);
}

export async function start(): Promise<void> {
    if (started) return;
    started = true;
    life = { cancelled: false };
    await load();
    if (life.cancelled) return;
    syncList();
    armScheduler();
    if (typeof window !== "undefined" && !focusBound) {
        window.addEventListener("focus", onFocus);
        focusBound = true;
    }
    whenReady(async () => {
        await refreshAccount();
        if (life.cancelled) return;
        // alerts that were never confirmed come back after a restart
        emitAlert([...state.pending.values()], true);
        void runCycle("start");
    });
}

export function dispose() {
    started = false;
    life.cancelled = true;
    for (const t of [syncTimer, retryTimer, readyTimer, notifyTimer]) if (t) clearTimeout(t);
    syncTimer = retryTimer = readyTimer = notifyTimer = null;
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
    if (readyPoll) { clearInterval(readyPoll); readyPoll = null; }
    if (typeof window !== "undefined" && focusBound) {
        window.removeEventListener("focus", onFocus);
        focusBound = false;
    }
    rerun = false;
    quickRetries = 0;
    state.running = false;
    void flush();
}

// ───────────────────────────── view helpers ─────────────────────────────

export function avatarUrl(id: string, hash?: string | null): string {
    try {
        const u: any = (UserStore as any).getUser?.(id);
        const url = u?.getAvatarURL?.(null, 64, true);
        if (typeof url === "string" && url) return url;
    } catch { /* fall through */ }
    if (hash) return `https://cdn.discordapp.com/avatars/${id}/${hash}.${String(hash).startsWith("a_") ? "gif" : "png"}?size=64`;
    let idx = 0;
    try { idx = Number((BigInt(id) >> 22n) % 6n); } catch { /* default avatar 0 */ }
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

export function displayName(id: string): string {
    const rec = state.records.get(id);
    const pend = state.pending.get(id);
    try {
        const u: any = (UserStore as any).getUser?.(id);
        const n = u?.globalName || u?.username;
        if (n) return n;
    } catch { /* ignore */ }
    return pend?.name || rec?.name || id;
}
