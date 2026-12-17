/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { FluxDispatcher, GuildStore, PermissionsBits, PermissionStore, React, RestAPI, UserStore } from "@webpack/common";

import { diffSnapshots, sevRank } from "./diff";
import { notifyRun, showBanner } from "./notify";
import { settings } from "./settings";
import { getMemberCount, takeSnapshot } from "./snapshot";
import { Actor, Batch, Change, Config, FocusTarget, GuildCfg, Kind, Snapshot, Source } from "./types";
import { rid, sleep, snowflakeTs } from "./util";

const L = new Logger("ServerDiff");

/* ======================= state ======================= */
let uid = "";
let running = false;
let cfg: Config = { paused: false, guilds: {} };
let log: Batch[] = [];
let leader = false;
let scanningCount = 0;
let lastScan = 0;
let version = 0;

const snapCache = new Map<string, Snapshot[]>();
const memberCache = new Map<string, [number, number][]>();
const selfUntil = new Map<string, number>();
const listeners = new Set<() => void>();
let bc: BroadcastChannel | null = null;
let tickTimer: any;
let saveTimer: any;
let chain: Promise<unknown> = Promise.resolve();
let generation = 0;
let lockPending = false;
let releaseLeader: (() => void) | undefined;

const K = (s: string) => `ServerDiff:${uid}:${s}`;
const LEADER_KEY = () => `ServerDiff:leader:${uid}`;

function emit() { version++; listeners.forEach(f => { try { f(); } catch { /* ignore */ } }); }
export const subscribe = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); };
export const getVersion = () => version;
export const useEngine = () => React.useSyncExternalStore(subscribe, getVersion);

/* ======================= getters ======================= */
export const getLog = () => log;
export const getCfg = () => cfg;
export const isPaused = () => cfg.paused;
export const isLeader = () => leader;
export const isScanning = () => scanningCount > 0;
export const getLastScan = () => lastScan;
export const unreadCount = () => log.reduce((n, b) => n + (b.read ? 0 : 1), 0);
export const currentUid = () => uid;

export function getGuildCfg(gid: string): GuildCfg { return cfg.guilds[gid] ?? {}; }
export function isMonitored(gid: string) {
    const c = cfg.guilds[gid];
    if (c?.enabled !== undefined) return c.enabled;
    return settings.store.mode !== "selected";
}
export const kindEnabled = (gid: string, k: Kind) => cfg.guilds[gid]?.kinds?.[k] !== false;

/* ======================= persistence ======================= */
async function loadAll() {
    cfg = { paused: false, guilds: {}, ...((await DataStore.get(K("cfg"))) ?? {}) };
    log = (await DataStore.get(K("log"))) ?? [];
    snapCache.clear();
    memberCache.clear();
}

function saveLog() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
        try { await DataStore.set(K("log"), log); bc?.postMessage({ t: "sync" }); } catch (e) { L.error("saveLog", e); }
    }, 700);
}

async function flushLog() {
    clearTimeout(saveTimer);
    try { await DataStore.set(K("log"), log); } catch { /* ignore */ }
}

async function saveCfg() {
    try { await DataStore.set(K("cfg"), cfg); bc?.postMessage({ t: "sync" }); } catch (e) { L.error("saveCfg", e); }
    emit();
}

export async function getSnaps(gid: string): Promise<Snapshot[]> {
    const owner = generation;
    let s = snapCache.get(gid);
    if (!s) {
        s = (await DataStore.get(K(`snaps:${gid}`))) ?? [];
        if (running && owner === generation) snapCache.set(gid, s);
    }
    return s;
}
const saveSnaps = (gid: string) => DataStore.set(K(`snaps:${gid}`), snapCache.get(gid) ?? []);

export async function getMembers(gid: string): Promise<[number, number][]> {
    const owner = generation;
    let m = memberCache.get(gid);
    if (!m) {
        m = (await DataStore.get(K(`members:${gid}`))) ?? [];
        if (running && owner === generation) memberCache.set(gid, m);
    }
    return m;
}

async function recordMembers(gid: string) {
    const c = getMemberCount(gid);
    if (c == null) return;
    const arr = await getMembers(gid);
    const last = arr[arr.length - 1];
    if (last && Date.now() - last[0] < 30 * 60e3) return;
    arr.push([Date.now(), c]);
    if (arr.length > 600) arr.splice(0, arr.length - 600);
    await DataStore.set(K(`members:${gid}`), arr);
}

/* ======================= config mutators ======================= */
export async function setPaused(v: boolean) { cfg.paused = v; await saveCfg(); }

export async function setGuildCfg(gid: string, patch: Partial<GuildCfg>) {
    cfg.guilds[gid] = { ...(cfg.guilds[gid] ?? {}), ...patch };
    await saveCfg();
}
export async function setKind(gid: string, k: Kind, v: boolean) {
    const kinds = { ...(cfg.guilds[gid]?.kinds ?? {}), [k]: v };
    await setGuildCfg(gid, { kinds });
}
export async function bulkEnable(v: boolean) {
    for (const id of GuildStore.getGuildIds()) cfg.guilds[id] = { ...(cfg.guilds[id] ?? {}), enabled: v };
    await saveCfg();
}
export async function addFocus(gid: string, t: FocusTarget) {
    const list = (cfg.guilds[gid]?.focus ?? []).filter(f => f.id !== t.id);
    await setGuildCfg(gid, { focus: [...list, t] });
}
export async function removeFocus(gid: string, id: string) {
    await setGuildCfg(gid, { focus: (cfg.guilds[gid]?.focus ?? []).filter(f => f.id !== id) });
}

/* ======================= log mutators ======================= */
export function markRead(ids: string[] | "all") {
    for (const b of log) if (ids === "all" || ids.includes(b.id)) b.read = true;
    saveLog(); emit();
}
export function deleteBatch(id: string) { log = log.filter(b => b.id !== id); saveLog(); emit(); }
export function clearLog(gid?: string) { log = gid ? log.filter(b => b.guildId !== gid) : []; saveLog(); emit(); }

export async function clearSnaps(gid?: string) {
    if (gid) { snapCache.delete(gid); await DataStore.del(K(`snaps:${gid}`)); await DataStore.del(K(`members:${gid}`)); memberCache.delete(gid); }
    else {
        for (const key of await DataStore.keys()) {
            if (typeof key === "string" && (key.startsWith(K("snaps:")) || key.startsWith(K("members:")))) await DataStore.del(key);
        }
        snapCache.clear(); memberCache.clear();
    }
    emit();
}

export function importLog(batches: Batch[]) {
    const have = new Set(log.map(b => b.id));
    const fresh = batches.filter(b => b && b.id && !have.has(b.id) && Array.isArray(b.changes));
    log = [...log, ...fresh].sort((a, b) => b.ts - a.ts).slice(0, Number(settings.store.maxLog) || 1000);
    saveLog(); emit();
    return fresh.length;
}
export const exportAll = () => ({ app: "ServerDiff", version: 1, exportedAt: Date.now(), log, cfg });

export async function storageEstimate() {
    let bytes = JSON.stringify(log).length;
    for (const id of GuildStore.getGuildIds()) {
        const s = await DataStore.get(K(`snaps:${id}`));
        if (s) bytes += JSON.stringify(s).length;
    }
    return bytes;
}

/* ======================= scanning ======================= */
export function markSelfAction(gid: string, ms = 20000) { selfUntil.set(gid, Date.now() + ms); }

export function scan(reason: Source, gids?: string[]): Promise<void> {
    const owner = generation;
    const p = chain.then(() => doScan(reason, gids, owner)).catch(e => L.error("scan failed", e));
    chain = p;
    return p as Promise<void>;
}

async function doScan(reason: Source, only: string[] | undefined, owner: number) {
    const automatic = reason !== "manual" && reason !== "revert";
    const active = () => running && owner === generation && (!automatic || (leader && !cfg.paused));
    if (!uid || !active()) return;
    scanningCount++; emit();
    try {
        const ids = only ?? GuildStore.getGuildIds();
        const force = !!only && (reason === "manual" || reason === "revert");
        const made: Batch[] = [];
        for (const gid of ids) {
            if (!active()) return;
            if (!force && !isMonitored(gid)) continue;
            try {
                const b = await checkGuild(gid, reason, active);
                if (b) made.push(b);
            } catch (e) { L.error("checkGuild", gid, e); }
        }
        if (!active()) return;
        lastScan = Date.now();
        if (made.length) {
            made.sort((a, b) => b.ts - a.ts);
            log = [...made, ...log].slice(0, Math.max(100, Number(settings.store.maxLog) || 1000));
            saveLog();
            const loud = made.filter(shouldNotify);
            if (loud.length) notifyRun(loud, reason);
        }
    } finally {
        scanningCount--; emit();
    }
}

function shouldNotify(b: Batch) {
    if (b.silent) return false;
    const focus = b.changes.some(c => c.focus);
    if (cfg.guilds[b.guildId]?.mute && !focus) return false;
    if (focus) return true;
    const top = Math.max(...b.changes.map(c => sevRank(c.severity)));
    return top >= sevRank(settings.store.minSeverity as any);
}

async function checkGuild(gid: string, reason: Source, active: () => boolean): Promise<Batch | null> {
    const next = takeSnapshot(gid);
    if (!next) return null;
    await recordMembers(gid).catch(() => { });

    const list = await getSnaps(gid);
    if (!active()) return null;
    const prev = list[list.length - 1];
    if (!prev) { list.push(next); await saveSnaps(gid); return null; }
    if (prev.hash === next.hash) return null;

    /* guard against half-loaded client state */
    const pc = Object.keys(prev.channels).length, nc = Object.keys(next.channels).length;
    if (pc >= 5 && nc < pc * 0.25) { L.warn(`skip ${gid}: channels ${pc}→${nc}, state looks incomplete`); return null; }

    list.push(next);
    const max = Math.max(5, Number(settings.store.maxSnapshots) || 40);
    if (list.length > max) list.splice(0, list.length - max);
    await saveSnaps(gid);

    const changes = diffSnapshots(prev, next).filter(c => kindEnabled(gid, c.kind));
    if (!changes.length) return null;

    applyFocus(gid, changes);
    if (settings.store.attribution) await attribute(gid, changes, prev.ts, active).catch(() => { });
    if (!active()) return null;

    const me = UserStore.getCurrentUser()?.id;
    const selfRevert = (selfUntil.get(gid) ?? 0) > Date.now();
    const allMine = !!me && changes.every(c => c.actor?.id === me);
    const g: any = GuildStore.getGuild(gid);

    return {
        id: rid(), guildId: gid, guildName: next.guild.name, ts: next.ts, prevTs: prev.ts,
        guildIcon: g?.icon ? `https://cdn.discordapp.com/icons/${gid}/${g.icon}.png?size=64` : null,
        source: selfRevert ? "revert" : reason, changes, read: false,
        silent: selfRevert || (allMine && !settings.store.notifyOwn),
        note: selfRevert ? "reverted via ServerDiff" : undefined
    };
}

function applyFocus(gid: string, changes: Change[]) {
    const focus = cfg.guilds[gid]?.focus;
    if (!focus?.length) return;
    const ids = new Set(focus.map(f => f.id));
    for (const c of changes) {
        if (ids.has(c.targetId) || (c.subjectId && ids.has(c.subjectId)) || (c.channelId && ids.has(c.channelId))) {
            c.focus = true;
            c.severity = "danger";
        }
    }
}

/* ======================= audit-log attribution ======================= */
function actionTypes(c: Change): number[] {
    switch (c.kind) {
        case "channel": return c.action === "create" ? [10] : c.action === "delete" ? [12] : [11];
        case "permission": return [11, 13, 14, 15];
        case "role": return c.action === "create" ? [30] : c.action === "delete" ? [32] : [31];
        case "guild": return [1];
        case "event": return c.action === "create" ? [100] : c.action === "delete" ? [102] : [101];
        case "emoji": return c.action === "create" ? [60] : c.action === "delete" ? [62] : [61];
        case "sticker": return c.action === "create" ? [90] : c.action === "delete" ? [92] : [91];
    }
}

async function attribute(gid: string, changes: Change[], since: number, active: () => boolean) {
    const guild = GuildStore.getGuild(gid);
    try { if (!PermissionStore.can(PermissionsBits.VIEW_AUDIT_LOG, guild)) return; } catch { return; }
    await sleep(1300);
    if (!active()) return;
    const r = await (RestAPI as any).get({ url: `/guilds/${gid}/audit-logs`, query: { limit: 100 } });
    const body = r?.body;
    if (!body?.audit_log_entries) return;
    const users = new Map<string, any>((body.users ?? []).map((u: any) => [u.id, u]));
    const entries: any[] = body.audit_log_entries.filter((e: any) => snowflakeTs(e.id) >= since - 90000);

    for (const c of changes) {
        if (c.targetId.startsWith("order") || c.targetId === "order") continue;
        const types = actionTypes(c);
        const e = entries.find(en => {
            if (!types.includes(en.action_type)) return false;
            if (c.kind === "permission") {
                return en.target_id === c.channelId && (en.action_type === 11 || en.options?.id === c.subjectId);
            }
            return en.target_id === c.targetId;
        });
        if (!e) continue;
        const u = users.get(e.user_id);
        if (!u) continue;
        const actor: Actor = {
            id: u.id,
            name: u.global_name ?? u.username,
            avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null
        };
        c.actor = actor;
    }
}

/* ======================= live triggers ======================= */
const FLUX_EVENTS = [
    "CHANNEL_CREATE", "CHANNEL_UPDATE", "CHANNEL_DELETE", "CHANNEL_UPDATES",
    "GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE", "GUILD_UPDATE",
    "GUILD_SCHEDULED_EVENT_CREATE", "GUILD_SCHEDULED_EVENT_UPDATE", "GUILD_SCHEDULED_EVENT_DELETE",
    "GUILD_EMOJIS_UPDATE", "GUILD_STICKERS_UPDATE"
];
const liveTimers = new Map<string, any>();
const liveFirst = new Map<string, number>();

function onFlux(a: any) {
    const gid = a.guildId ?? a.channel?.guild_id ?? a.guild?.id ?? a.guildScheduledEvent?.guild_id ?? a.channels?.[0]?.guild_id;
    if (gid) queueLive(String(gid));
}

function queueLive(gid: string) {
    if (!running || cfg.paused || !leader || !settings.store.live || !isMonitored(gid)) return;
    const now = Date.now();
    const first = liveFirst.get(gid) ?? now;
    liveFirst.set(gid, first);
    clearTimeout(liveTimers.get(gid));
    const wait = Math.min(2500, Math.max(0, first + 10000 - now));
    liveTimers.set(gid, setTimeout(() => {
        liveTimers.delete(gid); liveFirst.delete(gid);
        void scan("live", [gid]);
    }, wait));
}

/* ======================= leader election (several windows, same account) ======================= */
async function tryLead() {
    if (!running || leader || lockPending) return;
    if (!navigator.locks) {
        L.warn("Automatic monitoring requires Web Locks. Manual comparisons remain available.");
        return;
    }
    const owner = generation;
    lockPending = true;
    return new Promise<void>(acquired => {
        void navigator.locks.request(LEADER_KEY(), { ifAvailable: true }, async lock => {
            if (!lock || !running || owner !== generation) { acquired(); return; }
            leader = true;
            emit();
            acquired();
            if (startedWork && !cfg.paused) void scan("startup");
            await new Promise<void>(resolve => { releaseLeader = resolve; });
            if (owner === generation) {
                leader = false;
                releaseLeader = undefined;
                emit();
            }
        }).catch(error => L.warn("Could not acquire the monitoring lock.", error)).finally(() => {
            acquired();
            if (owner === generation) lockPending = false;
        });
    });
}

/* ======================= lifecycle ======================= */
let startedWork = false;

async function beginWork() {
    if (!running || startedWork) return;
    startedWork = true;
    for (const e of FLUX_EVENTS) FluxDispatcher.subscribe(e, onFlux);
    void startupScan();
    emit();
}

async function startupScan() {
    const owner = generation;
    for (let i = 0; running && owner === generation && i < 12 && GuildStore.getGuildIds().length === 0; i++) await sleep(5000);
    await sleep(6000);
    if (running && owner === generation && leader && !cfg.paused) void scan("startup");
}

async function init() {
    const owner = generation;
    const u = UserStore.getCurrentUser();
    if (!u) { FluxDispatcher.subscribe("CONNECTION_OPEN", onOpen); return; }
    uid = u.id;
    await loadAll();
    if (!running || owner !== generation) return;
    lastScan = Date.now();
    try {
        bc = new BroadcastChannel(`ServerDiff:${uid}`);
        bc.onmessage = async m => {
            if (m.data?.t === "sync" && running && owner === generation && !leader) { await loadAll(); if (running && owner === generation) emit(); }
        };
    } catch { /* unsupported */ }
    await tryLead();
    if (!running || owner !== generation) return;
    tickTimer = setInterval(() => {
        void tryLead();
        const every = Math.min(240, Math.max(1, Number(settings.store.interval) || 10)) * 60000;
        if (running && startedWork && leader && !cfg.paused && Date.now() - lastScan >= every) void scan("interval");
        emit();
    }, 30000);

    if (settings.store.askOnStartup && leader) {
        showBanner({
            title: "ServerDiff", severity: "info", persistent: true,
            lines: ["Start monitoring server changes in this window?"],
            actions: [
                { label: "Start", primary: true, onClick: () => { if (running && owner === generation) void beginWork(); } },
                { label: "Not Now", onClick: () => { if (running && owner === generation) { cfg.paused = true; emit(); } } }
            ]
        });
    } else void beginWork();
    emit();
}

function onOpen() {
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
    if (running) void init();
}

export function start() { running = true; generation++; void init(); }

export function stop() {
    running = false;
    generation++;
    startedWork = false;
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
    for (const e of FLUX_EVENTS) FluxDispatcher.unsubscribe(e, onFlux);
    clearInterval(tickTimer);
    liveTimers.forEach(clearTimeout); liveTimers.clear(); liveFirst.clear();
    snapCache.clear(); memberCache.clear(); selfUntil.clear();
    void flushLog();
    releaseLeader?.();
    releaseLeader = undefined;
    lockPending = false;
    bc?.close(); bc = null;
    leader = false;
    listeners.clear();
}
