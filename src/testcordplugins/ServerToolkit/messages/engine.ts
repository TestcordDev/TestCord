/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { del as dsDel, get as dsGet, set as dsSet } from "@api/DataStore";
import { sleep } from "@utils/misc";
import type { PluginNative } from "@utils/types";
import {
    ChannelStore,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    Toasts,
    UserStore,
} from "@webpack/common";

import { readResponseBytes } from "../download";
import { getMirrorPairs, logger, settings } from "../settings";
import { getImported, type ImportedChannel } from "./importer";

// Native (Electron main process) helpers: webhooks reject browser requests (error 50067 "Invalid request origin")
// and the CDN blocks fetches from the client by CORS, so both go through Node.
const Native: PluginNative<typeof import("../native")> | undefined =
    typeof VencordNative !== "undefined" ? (VencordNative as any).pluginHelpers?.ServerToolkit : undefined;

export const nativeAvailable = !!Native?.webhookRequest;

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface CloneOptions {
    mode: "webhook" | "plain";
    delayMs: number;
    timestamp: boolean;
    reupload: boolean;
    maxUploadBytes: number;
    embeds: boolean;
    reactions: boolean;
    system: boolean;
    pins: boolean;
    threads: boolean;
    silent: boolean;
    deleteWebhooks: boolean;
}

export interface ChannelRow {
    id: string;
    name: string;
    type: number;
    category: string;
    readable: boolean;
    targetId: string | null;
    include: boolean;
}

export interface TargetChoice { id: string; label: string; type: number; }
export interface GuildChoice { id: string; name: string; owned: boolean; }

export interface RunConfig {
    srcGuildId: string;
    tgtGuildId: string;
    rows: Array<{ id: string; name: string; type: number; targetId: string | null; include: boolean; }>;
}

export interface Chan {
    id: string;
    name: string;
    type: number;
    parentId: string | null;
    position: number;
    raw: any;
}

export interface ThreadProgress {
    targetId?: string;
    lastId: string | null;
    sent: number;
    done: boolean;
}

export interface ChannelProgress {
    targetId: string;
    lastId: string | null;
    sent: number;
    done: boolean;
    pinsDone?: boolean;
    threadsDone?: boolean;
    seenLast?: string;
    webhook?: { id: string; token: string; };
    threads: Record<string, ThreadProgress>;
}

export interface PairProgress {
    channels: Record<string, ChannelProgress>;
}

export interface Stats { sent: number; skipped: number; failed: number; files: number; }

export interface Run {
    srcGuildId: string;
    tgtGuildId: string;
    opts: CloneOptions;
    signal: AbortSignal;
    log: (line: string) => void;
    status: (srcChannelId: string, text: string) => void;
    progress: PairProgress;
    roles: Map<string, string>;
    channels: Map<string, string>;
    stats: Stats;
    activeThreads?: Promise<any[]>;
    progressSrc?: string;
}

export interface LoadedFile { name: string; blob: Blob; description?: string; }

export interface Built {
    username: string;
    avatarUrl?: string;
    chunks: string[];
    embeds: any[];
    files: LoadedFile[];
    replyTo?: string;
}

export interface Stream {
    srcId: string;
    rootId: string;
    label: string;
    state: { lastId: string | null; sent: number; };
    getThreadId: () => string | undefined;
    setThreadId: (id: string) => void;
    newThreadName?: string;
    /** custom page source (used by export import); defaults to the Discord API */
    fetchPage?: (after: string | null) => Promise<any[]>;
}

/* ------------------------------------------------------------------ */
/* Constants & small helpers                                           */
/* ------------------------------------------------------------------ */

export const SOURCE_TYPES = new Set([0, 2, 5, 13, 15, 16]);
const DEFAULT_ON_TYPES = new Set([0, 5, 15, 16]);
const NORMAL_MESSAGE_TYPES = new Set([0, 19, 20, 23]);

export const TYPE_LABEL: Record<number, string> = {
    0: "text", 2: "voice", 5: "announcement", 13: "stage", 15: "forum", 16: "media",
};

const normType = (t: number) => (t === 5 ? 0 : t);
export const channelsCompatible = (a: number, b: number) => normType(a) === normType(b);

const LINK_RE = /https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)(?:\/(\d+))?/g;

export function cmpId(a: string, b: string): number {
    try {
        const x = BigInt(a), y = BigInt(b);
        return x < y ? -1 : x > y ? 1 : 0;
    } catch {
        return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
    }
}

export const clamp = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

export function errMsg(e: any): string {
    const b = e?.body;
    if (b?.message) return `${b.message}${b.code ? ` (code ${b.code})` : ""}${e.status ? ` [${e.status}]` : ""}`;
    if (e?.text) return String(e.text).slice(0, 200);
    return e?.message ?? String(e);
}

export class CancelledError extends Error {
    constructor() {
        super("Cancelled");
        this.name = "CancelledError";
    }
}

const isCancel = (e: any) => e instanceof CancelledError || e?.name === "AbortError";

export function throwIfAborted(signal: AbortSignal) {
    if (signal.aborted) throw new CancelledError();
}

export async function wait(ms: number, signal: AbortSignal) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        throwIfAborted(signal);
        await sleep(Math.min(1000, Math.max(0, end - Date.now())));
    }
    throwIfAborted(signal);
}

function retryAfterMs(e: any): number {
    const raw = e?.body?.retry_after
        ?? e?.headers?.["retry-after"]
        ?? String(e?.text ?? "").match(/"retry_after":\s*([\d.]+)/)?.[1];
    const n = Number(raw);
    const ms = Number.isFinite(n) && n > 0 ? n * 1000 : 3000;
    return Math.max(ms, 500) + 250;
}

export async function withRetry<T>(run: Run, label: string, fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        throwIfAborted(run.signal);
        try {
            const result = await fn();
            throwIfAborted(run.signal);
            return result;
        } catch (e: any) {
            if (isCancel(e)) throw e;
            const status = e?.status;
            if (status === 429 && attempt < 15) {
                const ms = retryAfterMs(e);
                if (ms >= 4000) run.log(`  ⏳ Rate limited (${label}), waiting ${(ms / 1000).toFixed(1)}s`);
                await wait(ms, run.signal);
                continue;
            }
            if ((status === 0 || status >= 500) && attempt < 4) {
                await wait(2000 * (attempt + 1), run.signal);
                continue;
            }
            throw e;
        }
    }
}

export function readOptions(): CloneOptions {
    const s = settings.store;
    return {
        mode: s.sendMode === "plain" ? "plain" : "webhook",
        delayMs: Math.max(250, Number(s.delayMs) || 700),
        timestamp: !!s.addTimestamp,
        reupload: !!s.reuploadAttachments,
        maxUploadBytes: Math.max(1, Number(s.maxUploadMB) || 9) * 1024 * 1024,
        embeds: !!s.includeEmbeds,
        reactions: !!s.includeReactions,
        system: !!s.includeSystemMessages,
        pins: !!s.copyPins,
        threads: !!s.copyThreads,
        silent: !!s.silent,
        deleteWebhooks: !!s.deleteWebhooks,
    };
}

/* ------------------------------------------------------------------ */
/* Channel listing & matching                                          */
/* ------------------------------------------------------------------ */

export function guildChans(guildId: string): Chan[] {
    const all = (ChannelStore as any).getMutableGuildChannelsForGuild?.(guildId) ?? {};
    const out: Chan[] = [];
    for (const c of Object.values(all) as any[]) {
        if (!c || (c.guild_id && c.guild_id !== guildId)) continue;
        out.push({
            id: c.id,
            name: String(c.name ?? ""),
            type: c.type,
            parentId: c.parent_id ?? c.parentId ?? null,
            position: c.position ?? 0,
            raw: c,
        });
    }
    return out;
}

const byPos = (a: Chan, b: Chan) => a.position - b.position || cmpId(a.id, b.id);

function sidebarOrder(list: Chan[]): Chan[] {
    const cats = list.filter(c => c.type === 4).sort(byPos);
    const rest = list.filter(c => c.type !== 4);
    const vocal = (c: Chan) => (c.type === 2 || c.type === 13 ? 1 : 0);
    const cmp = (a: Chan, b: Chan) => vocal(a) - vocal(b) || byPos(a, b);
    const catIds = new Set(cats.map(c => c.id));
    const out = rest.filter(c => !c.parentId || !catIds.has(c.parentId)).sort(cmp);
    for (const k of cats) out.push(...rest.filter(c => c.parentId === k.id).sort(cmp));
    return out;
}

function matchChannels(src: Chan[], tgt: Chan[]): Map<string, string> {
    const catNames = (list: Chan[]) => new Map(list.filter(c => c.type === 4).map(c => [c.id, c.name] as const));
    const sCats = catNames(src);
    const tCats = catNames(tgt);
    const result = new Map<string, string>();
    const used = new Set<string>();
    const tgtSorted = tgt.filter(c => c.type !== 4).sort(byPos);
    const srcSorted = src.filter(c => SOURCE_TYPES.has(c.type)).sort(byPos);

    const passes: Array<(c: Chan, cats: Map<string, string>) => string> = [
        (c, cats) => `${cats.get(c.parentId ?? "") ?? ""}|${normType(c.type)}|${c.name.toLowerCase()}`,
        c => `${normType(c.type)}|${c.name.toLowerCase()}`,
    ];

    for (const keyOf of passes) {
        const pool = new Map<string, string[]>();
        for (const c of tgtSorted) {
            if (used.has(c.id)) continue;
            const k = keyOf(c, tCats);
            const arr = pool.get(k);
            if (arr) arr.push(c.id); else pool.set(k, [c.id]);
        }
        for (const c of srcSorted) {
            if (result.has(c.id)) continue;
            const id = pool.get(keyOf(c, sCats))?.shift();
            if (id) {
                result.set(c.id, id);
                used.add(id);
            }
        }
    }
    return result;
}

function canRead(raw: any): boolean {
    try {
        return !!PermissionStore.can(PermissionsBits.VIEW_CHANNEL, raw)
            && !!PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, raw);
    } catch {
        return true;
    }
}

export function buildRows(srcId: string, tgtId: string): ChannelRow[] {
    const src = guildChans(srcId);
    const tgt = guildChans(tgtId);
    const match = matchChannels(src, tgt);
    const cats = new Map(src.filter(c => c.type === 4).map(c => [c.id, c.name] as const));

    return sidebarOrder(src)
        .filter(c => SOURCE_TYPES.has(c.type))
        .map(c => {
            const readable = canRead(c.raw);
            const targetId = match.get(c.id) ?? null;
            return {
                id: c.id,
                name: c.name,
                type: c.type,
                category: cats.get(c.parentId ?? "") ?? "",
                readable,
                targetId,
                include: readable && !!targetId && DEFAULT_ON_TYPES.has(c.type),
            };
        });
}

export function targetChoices(tgtId: string): TargetChoice[] {
    const tgt = guildChans(tgtId);
    const cats = new Map(tgt.filter(c => c.type === 4).map(c => [c.id, c.name] as const));
    return sidebarOrder(tgt).map(c => {
        const cat = cats.get(c.parentId ?? "");
        return { id: c.id, type: c.type, label: `${cat ? `${cat} / ` : ""}${c.name}` };
    });
}

export function listTargetGuilds(excludeId: string): GuildChoice[] {
    const me = UserStore.getCurrentUser();
    const all = (GuildStore as any).getGuilds?.() ?? {};
    return (Object.values(all) as any[])
        .filter(g => g && g.id !== excludeId)
        .map(g => ({ id: g.id as string, name: String(g.name), owned: g.ownerId === me?.id }))
        .sort((a, b) => Number(b.owned) - Number(a.owned) || a.name.localeCompare(b.name));
}

export function guessTarget(srcId: string, guilds: GuildChoice[]): string {
    const src = guildChans(srcId);
    let best = "";
    let bestScore = 0;
    for (const g of guilds) {
        if (!g.owned) continue;
        const score = matchChannels(src, guildChans(g.id)).size;
        if (score > bestScore) {
            best = g.id;
            bestScore = score;
        }
    }
    return best || guilds.find(g => g.owned)?.id || guilds[0]?.id || "";
}

function buildRoleMap(srcId: string, tgtId: string): Map<string, string> {
    const map = new Map<string, string>([[srcId, tgtId]]);
    try {
        const get = (gid: string) =>
            (Object.values((GuildRoleStore as any).getRolesSnapshot(gid) ?? {}) as any[])
                .filter(r => r.id !== gid)
                .sort((a, b) => (b.position ?? 0) - (a.position ?? 0));
        const pool = new Map<string, string[]>();
        for (const r of get(tgtId)) {
            const k = String(r.name).toLowerCase();
            const arr = pool.get(k);
            if (arr) arr.push(r.id); else pool.set(k, [r.id]);
        }
        for (const r of get(srcId)) {
            const id = pool.get(String(r.name).toLowerCase())?.shift();
            if (id) map.set(r.id, id);
        }
    } catch (e) {
        logger.warn("Role mapping failed", e);
    }
    return map;
}

/* ------------------------------------------------------------------ */
/* Persistent progress                                                 */
/* ------------------------------------------------------------------ */

export const progressKey = (s: string, t: string) => `MessageCloner:v1:progress:${s}:${t}`;
export const mapKey = (t: string, srcChannel: string) => `MessageCloner:v1:map:${t}:${srcChannel}`;

export async function loadProgress(s: string, t: string): Promise<PairProgress> {
    try {
        const p = await dsGet<PairProgress>(progressKey(s, t));
        if (p && p.channels) return p;
    } catch (e) {
        logger.warn("Failed to load progress", e);
    }
    return { channels: {} };
}

export const saveProgress = (run: Run) => dsSet(progressKey(run.progressSrc ?? run.srcGuildId, run.tgtGuildId), run.progress);

export class MsgMap {
    private m = new Map<string, string>();
    private dirty = false;
    constructor(private key: string) { }

    async load() {
        try {
            const o = await dsGet<Record<string, string>>(this.key);
            if (o) for (const [k, v] of Object.entries(o)) this.m.set(k, v);
        } catch (e) {
            logger.warn("Failed to load message map", e);
        }
    }
    get(id: string) { return this.m.get(id); }
    set(id: string, v: string) { this.m.set(id, v); this.dirty = true; }
    async flush() {
        if (!this.dirty) return;
        try {
            await dsSet(this.key, Object.fromEntries(this.m));
            this.dirty = false;
        } catch (e) {
            logger.warn("Failed to save message map", e);
        }
    }
}

export function totalCopied(cp: ChannelProgress): number {
    let n = cp.sent;
    for (const t of Object.values(cp.threads)) n += t.sent;
    return n;
}

const statusText = (cp: ChannelProgress) => `${cp.done ? "✓ " : ""}${totalCopied(cp).toLocaleString()} msg`;

export async function loadSummary(src: string, tgt: string): Promise<Record<string, string>> {
    const p = await loadProgress(src, tgt);
    const out: Record<string, string> = {};
    for (const [id, cp] of Object.entries(p.channels)) out[id] = statusText(cp);
    return out;
}

export async function resetProgress(src: string, tgt: string): Promise<void> {
    const p = await loadProgress(src, tgt);
    for (const [id, cp] of Object.entries(p.channels)) {
        if (cp.webhook) {
            try { await RestAPI.del({ url: `/webhooks/${cp.webhook.id}` }); } catch { /* already gone */ }
        }
        await dsDel(mapKey(tgt, id));
    }
    await dsDel(progressKey(src, tgt));
}

/* ------------------------------------------------------------------ */
/* Message transformation                                              */
/* ------------------------------------------------------------------ */

function displayName(guildId: string, m: any): string {
    const a = m?.author ?? {};
    let nick: string | undefined = m?.member?.nick;
    if (!nick && a.id) {
        try { nick = (GuildMemberStore as any).getNick?.(guildId, a.id) ?? undefined; } catch { /* ignore */ }
    }
    return nick || a.global_name || a.username || "Unknown";
}

function sanitizeName(n: string): string {
    let s = (n || "Unknown")
        .replace(/(d)(i)(scord)/gi, "$1\u0456$3")
        .replace(/(cl)(y)(de)/gi, "$1\u0443$3")
        .trim();
    if (!s) s = "Unknown";
    return clamp(s, 80);
}

function avatarUrl(guildId: string, m: any): string | undefined {
    const a = m?.author;
    if (!a?.id) return undefined;
    if (okUrl(a.avatarUrl)) return a.avatarUrl;
    const memberAvatar = m?.member?.avatar;
    if (memberAvatar) return `https://cdn.discordapp.com/guilds/${guildId}/users/${a.id}/avatars/${memberAvatar}.png?size=256`;
    if (a.avatar) return `https://cdn.discordapp.com/avatars/${a.id}/${a.avatar}.${String(a.avatar).startsWith("a_") ? "gif" : "png"}?size=256`;
    let idx = 0;
    try {
        idx = !a.discriminator || a.discriminator === "0"
            ? Number((BigInt(a.id) >> 22n) % 6n)
            : Number(a.discriminator) % 5;
    } catch { /* default 0 */ }
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

function systemLine(type: number, name: string, m: any): string | null {
    switch (type) {
        case 7: return `👋 ${name} joined the server.`;
        case 8: return `💎 ${name} boosted the server.`;
        case 9: case 10: case 11: return `💎 ${name} boosted the server - it reached Level ${type - 8}.`;
        case 18: return `🧵 ${name} started a thread: ${m?.content ?? ""}`;
        default: return null;
    }
}

export function chunkText(text: string, max = 2000): string[] {
    const out: string[] = [];
    let rest = text;
    while (rest.length > max) {
        let cut = rest.lastIndexOf("\n", max);
        if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
        if (cut < max * 0.5) cut = max;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^[ \n]/, "");
    }
    if (rest.length || !out.length) out.push(rest);
    return out;
}

export const okUrl = (u: any): u is string => typeof u === "string" && /^https?:\/\//i.test(u);

function cleanEmbed(e: any): any | null {
    if (!e || (e.type && e.type !== "rich")) return null;
    const o: any = {};
    if (e.title) o.title = clamp(String(e.title), 256);
    if (e.description) o.description = clamp(String(e.description), 4096);
    if (okUrl(e.url)) o.url = e.url;
    if (e.timestamp) o.timestamp = e.timestamp;
    if (typeof e.color === "number") o.color = e.color;
    if (e.footer?.text) {
        o.footer = { text: clamp(String(e.footer.text), 2048) };
        if (okUrl(e.footer.icon_url)) o.footer.icon_url = e.footer.icon_url;
    }
    if (okUrl(e.image?.url)) o.image = { url: e.image.url };
    if (okUrl(e.thumbnail?.url)) o.thumbnail = { url: e.thumbnail.url };
    if (e.author?.name) {
        o.author = { name: clamp(String(e.author.name), 256) };
        if (okUrl(e.author.url)) o.author.url = e.author.url;
        if (okUrl(e.author.icon_url)) o.author.icon_url = e.author.icon_url;
    }
    if (Array.isArray(e.fields) && e.fields.length) {
        o.fields = e.fields.slice(0, 25).map((f: any) => ({
            name: clamp(String(f.name ?? ""), 256) || "\u200b",
            value: clamp(String(f.value ?? ""), 1024) || "\u200b",
            inline: !!f.inline,
        }));
    }
    return Object.keys(o).length ? o : null;
}

function embedToText(e: any): string {
    const out: string[] = [];
    if (e.author?.name) out.push(`*${e.author.name}*`);
    if (e.title) out.push(`**${e.title}**`);
    if (e.description) out.push(String(e.description));
    for (const f of e.fields ?? []) out.push(`**${f.name}**: ${f.value}`);
    if (okUrl(e.image?.url)) out.push(e.image.url);
    if (e.footer?.text) out.push(`-# ${e.footer.text}`);
    return out.join("\n");
}

async function download(url: string, signal: AbortSignal): Promise<Blob> {
    for (let i = 0; ; i++) {
        throwIfAborted(signal);
        try {
            if (Native?.downloadFile) {
                const requestId = crypto.randomUUID();
                const cancel = () => { void Native.cancelRequest(requestId); };
                signal.addEventListener("abort", cancel, { once: true });
                try {
                    const r = await Native.downloadFile(url, requestId);
                    throwIfAborted(signal);
                    if (!r.ok || !r.data) throw new Error(r.error ?? `HTTP ${r.status}`);
                    return new Blob([new Uint8Array(r.data)]);
                } finally {
                    signal.removeEventListener("abort", cancel);
                }
            }
            const ctrl = new AbortController();
            const cancel = () => ctrl.abort();
            signal.addEventListener("abort", cancel, { once: true });
            const timer = setTimeout(cancel, 30_000);
            try {
                const r = await fetch(url, { signal: ctrl.signal });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return new Blob([await readResponseBytes(r, 100 * 1024 * 1024, ctrl.signal)]);
            } finally {
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
            }
        } catch (e) {
            if (signal.aborted) throw new CancelledError();
            if (i >= 2) throw e;
            await sleep(1000 * (i + 1));
        }
    }
}

function fixText(run: Run, map: MsgMap, text: string, m: any): string {
    if (!text) return "";
    const byId = new Map<string, any>((m?.mentions ?? []).map((u: any) => [u.id, u] as const));
    return text
        .replace(/<@!?(\d+)>/g, (full, id) => {
            const u = byId.get(id);
            if (!u) return full;
            let inTarget = false;
            try { inTarget = !!(GuildMemberStore as any).isMember?.(run.tgtGuildId, id); } catch { /* ignore */ }
            return inTarget ? full : `@${u.global_name || u.username || id}`;
        })
        .replace(/<@&(\d+)>/g, (full, id) => {
            const t = run.roles.get(id);
            if (t) return `<@&${t}>`;
            const name = (GuildRoleStore as any).getRole?.(run.srcGuildId, id)?.name;
            return name ? `@${name}` : full;
        })
        .replace(/<#(\d+)>/g, (full, id) => {
            const t = run.channels.get(id);
            if (t) return `<#${t}>`;
            const name = (ChannelStore as any).getChannel?.(id)?.name;
            return name ? `#${name}` : full;
        })
        .replace(LINK_RE, (full, g, c, mid) => {
            if (g !== run.srcGuildId) return full;
            const tc = run.channels.get(c);
            if (!tc) return full;
            const tm = mid ? map.get(mid) : undefined;
            return `https://discord.com/channels/${run.tgtGuildId}/${tc}${tm ? `/${tm}` : ""}`;
        });
}

export async function buildMessage(run: Run, map: MsgMap, destChannelId: string, m: any, bo: { noFiles?: boolean; } = {}): Promise<Built | null> {
    const { opts } = run;
    const name = displayName(run.srcGuildId, m);
    const type = m.type ?? 0;
    const ts = m.timestamp ? Math.floor(Date.parse(m.timestamp) / 1000) : 0;

    let body = "";
    let replyLine: string | null = null;
    let replyTo: string | undefined;
    const extras: string[] = [];
    const files: LoadedFile[] = [];
    const rawEmbeds: any[] = [];
    const embedsOut: any[] = [];
    const atts: any[] = [...(m.attachments ?? [])];

    if (!NORMAL_MESSAGE_TYPES.has(type)) {
        if (!opts.system) return null;
        const line = systemLine(type, name, m);
        if (!line) return null;
        body = `*${line}*`;
    } else {
        body = fixText(run, map, m.content ?? "", m);

        const ref = m.message_reference;
        if (ref?.message_id && ref.type !== 1) {
            const mapped = map.get(ref.message_id);
            if (opts.mode === "plain" && mapped) {
                replyTo = mapped;
            } else {
                const refMsg = m.referenced_message;
                const rName = refMsg ? displayName(run.srcGuildId, refMsg) : null;
                const snippet = refMsg
                    ? clamp(String(refMsg.content ?? "").replace(/<[^>]+>/g, "").replace(/[[\]]/g, "").replace(/\s+/g, " ").trim(), 60)
                    : "";
                const label = rName
                    ? `${String(rName).replace(/[[\]]/g, "")}${snippet ? `: ${snippet}` : ""}`
                    : "an earlier message";
                replyLine = mapped
                    ? `-# ↩ [${label}](<https://discord.com/channels/${run.tgtGuildId}/${destChannelId}/${mapped}>)`
                    : `-# ↩ ${label}`;
            }
        }

        for (const snap of m.message_snapshots ?? []) {
            const sm = snap?.message;
            if (!sm) continue;
            const c = fixText(run, map, sm.content ?? "", sm);
            extras.push(`-# ↪ Forwarded${c ? `\n${c.split("\n").map(l => `> ${l}`).join("\n")}` : ""}`);
            atts.push(...(sm.attachments ?? []));
            rawEmbeds.push(...(sm.embeds ?? []));
        }

        if (m.poll?.question?.text) {
            const answers = (m.poll.answers ?? []).map((a: any) => `• ${a?.poll_media?.text ?? ""}`).join("\n");
            extras.push(`📊 **${m.poll.question.text}**${answers ? `\n${answers}` : ""}`);
        }

        for (const st of m.sticker_items ?? []) {
            if (st.format_type === 3) {
                extras.push(`*[sticker: ${st.name}]*`);
            } else {
                const url = `https://media.discordapp.net/stickers/${st.id}.${st.format_type === 4 ? "gif" : "png"}?size=160`;
                if (opts.mode === "webhook") embedsOut.push({ image: { url } });
                else extras.push(url);
            }
        }

        if (opts.embeds) rawEmbeds.push(...(m.embeds ?? []).filter((e: any) => e?.type === "rich"));
        for (const e of rawEmbeds) {
            if (e?.type && e.type !== "rich") continue;
            if (opts.mode === "webhook") {
                const c = cleanEmbed(e);
                if (c) embedsOut.push(c);
            } else {
                const t = embedToText(e);
                if (t) extras.push(t);
            }
        }
    }

    if (!bo.noFiles) {
        for (const a of atts) {
            const size = Number(a.size ?? a.__file?.size ?? 0);
            if (a.__file) {
                // local file from an export folder
                if (a.__file.size <= opts.maxUploadBytes) {
                    files.push({ name: a.filename ?? a.__file.name ?? "file", blob: a.__file, description: a.description || undefined });
                    run.stats.files++;
                } else {
                    extras.push(`*[attachment omitted: ${a.filename ?? a.__file.name} - too large]*`);
                }
                continue;
            }
            if (opts.reupload && size <= opts.maxUploadBytes && okUrl(a.url)) {
                try {
                    const blob = await download(a.url, run.signal);
                    files.push({ name: a.filename ?? "file", blob, description: a.description || undefined });
                    run.stats.files++;
                    continue;
                } catch (e) {
                    if (isCancel(e)) throw e;
                    run.log(`  ⚠ Download failed (${a.filename}): ${errMsg(e)} - linking instead`);
                }
            }
            if (okUrl(a.url)) extras.push(a.url);
            else if (a.filename) extras.push(`*[attachment missing: ${a.filename}]*`);
        }
    }

    const hasPayload = !!body || extras.length > 0 || files.length > 0 || embedsOut.length > 0;
    if (!hasPayload) return null;

    let reactionsLine: string | null = null;
    if (opts.reactions && Array.isArray(m.reactions) && m.reactions.length) {
        reactionsLine = "-# " + m.reactions.map((r: any) => {
            const e = r.emoji;
            const sym = e?.id ? `<${e.animated ? "a" : ""}:${e.name}:${e.id}>` : (e?.name ?? "?");
            return `${sym} ${r.count}`;
        }).join(" · ");
    }

    const lines: string[] = [];
    if (opts.mode === "plain") lines.push(opts.timestamp && ts ? `**${name}** · <t:${ts}:f>` : `**${name}**`);
    if (replyLine) lines.push(replyLine);
    if (body) lines.push(body);
    lines.push(...extras);
    if (reactionsLine) lines.push(reactionsLine);
    if (opts.mode === "webhook" && opts.timestamp && ts) lines.push(`-# <t:${ts}:f>`);

    return {
        username: sanitizeName(name),
        avatarUrl: avatarUrl(run.srcGuildId, m),
        chunks: chunkText(lines.join("\n")),
        embeds: embedsOut.slice(0, 10),
        files,
        replyTo,
    };
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

function groupFiles(files: LoadedFile[], max: number): LoadedFile[][] {
    const groups: LoadedFile[][] = [];
    let cur: LoadedFile[] = [];
    let size = 0;
    for (const f of files) {
        if (cur.length && (cur.length >= 10 || size + f.blob.size > max)) {
            groups.push(cur);
            cur = [];
            size = 0;
        }
        cur.push(f);
        size += f.blob.size;
    }
    if (cur.length) groups.push(cur);
    return groups;
}

export async function ensureWebhook(run: Run, cp: ChannelProgress): Promise<{ id: string; token: string; }> {
    if (cp.webhook) return cp.webhook;
    const { body } = await withRetry(run, "webhook", () => RestAPI.post({
        url: `/channels/${cp.targetId}/webhooks`,
        body: { name: "Message Cloner" },
    }));
    cp.webhook = { id: body.id, token: body.token };
    await saveProgress(run);
    return cp.webhook;
}

function apiBase(): string {
    const ep = (window as any).GLOBAL_ENV?.API_ENDPOINT as string | undefined;
    if (!ep) return "https://discord.com/api/v9";
    return `${ep.startsWith("//") ? `https:${ep}` : ep}/v9`;
}

async function webhookCall(
    run: Run,
    method: "POST" | "PATCH" | "DELETE",
    wh: { id: string; token: string; },
    query: Record<string, any>,
    json: any | null,
    files: LoadedFile[],
    messageId?: string
) {
    if (json && files.length) {
        json.attachments = files.map((f, i) => ({
            id: i,
            filename: f.name,
            ...(f.description ? { description: f.description } : {}),
        }));
    }
    const path = `/webhooks/${wh.id}/${wh.token}${messageId ? `/messages/${messageId}` : ""}`;

    if (Native?.webhookRequest) {
        const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
        const nativeFiles = await Promise.all(files.map(async f => ({
            name: f.name,
            type: f.blob.type,
            data: new Uint8Array(await f.blob.arrayBuffer()),
        })));
        throwIfAborted(run.signal);
        const requestId = crypto.randomUUID();
        const cancel = () => { void Native.cancelRequest(requestId); };
        run.signal.addEventListener("abort", cancel, { once: true });
        let res: Awaited<ReturnType<typeof Native.webhookRequest>>;
        try {
            res = await Native.webhookRequest(method, `${apiBase()}${path}${qs ? `?${qs}` : ""}`, json ? JSON.stringify(json) : null, nativeFiles, requestId);
            throwIfAborted(run.signal);
        } finally {
            run.signal.removeEventListener("abort", cancel);
        }
        let parsed: any;
        try { parsed = JSON.parse(res.text); } catch { /* not json */ }
        if (res.status < 200 || res.status >= 300) {
            throw {
                status: res.status,
                body: parsed ?? (res.retryAfter ? { retry_after: Number(res.retryAfter) } : undefined),
                text: res.error ?? res.text,
            };
        }
        return { body: parsed };
    }

    // No native module (web client): Discord rejects this with 50067 from a browser origin.
    if (method === "POST") return RestAPI.post({ url: path, query, body: withFiles(json, files) });
    if (method === "PATCH") return RestAPI.patch({ url: path, query, body: json });
    return RestAPI.del({ url: path, query });
}

interface PostParams {
    content: string;
    embeds: any[];
    files: LoadedFile[];
    replyTo?: string;
    threadId?: string;
    newThreadName?: string;
}

function withFiles(json: any, files: LoadedFile[]): any {
    if (!files.length) return json;
    const fd = new FormData();
    json.attachments = files.map((f, i) => ({
        id: i,
        filename: f.name,
        ...(f.description ? { description: f.description } : {}),
    }));
    fd.append("payload_json", JSON.stringify(json));
    files.forEach((f, i) => fd.append(`files[${i}]`, f.blob, f.name));
    return fd;
}

async function postWebhook(run: Run, cp: ChannelProgress, built: Built, p: PostParams): Promise<{ id: string; channelId: string; }> {
    const wh = await ensureWebhook(run, cp);
    const json: any = {
        content: p.content,
        username: built.username,
        allowed_mentions: { parse: [] },
    };
    if (built.avatarUrl) json.avatar_url = built.avatarUrl;
    if (p.embeds.length) json.embeds = p.embeds;
    if (run.opts.silent) json.flags = 4096;
    if (p.newThreadName) json.thread_name = clamp(p.newThreadName, 100);
    const query: Record<string, any> = { wait: true };
    if (p.threadId) query.thread_id = p.threadId;
    const res = await webhookCall(run, "POST", wh, query, json, p.files);
    return { id: res.body.id, channelId: res.body.channel_id };
}

async function postPlain(run: Run, cp: ChannelProgress, p: PostParams): Promise<{ id: string; channelId: string; }> {
    const flags = run.opts.silent ? 4096 : undefined;
    if (p.newThreadName) {
        const message: any = { content: p.content, allowed_mentions: { parse: [] } };
        if (flags) message.flags = flags;
        const { body } = await RestAPI.post({
            url: `/channels/${cp.targetId}/threads`,
            body: { name: clamp(p.newThreadName, 100), auto_archive_duration: 1440, message },
        });
        // forum post: the starter message id equals the thread id
        if (p.files.length) {
            const json: any = { content: "", allowed_mentions: { parse: [] } };
            if (flags) json.flags = flags;
            await RestAPI.post({ url: `/channels/${body.id}/messages`, body: withFiles(json, p.files) });
        }
        return { id: body.message?.id ?? body.id, channelId: body.id };
    }
    const json: any = { content: p.content, allowed_mentions: { parse: [], replied_user: false } };
    if (flags) json.flags = flags;
    const channelId = p.threadId ?? cp.targetId;
    if (p.replyTo) {
        json.message_reference = {
            channel_id: channelId,
            message_id: p.replyTo,
            guild_id: run.tgtGuildId,
            fail_if_not_exists: false,
        };
    }
    const { body } = await RestAPI.post({ url: `/channels/${channelId}/messages`, body: withFiles(json, p.files) });
    return { id: body.id, channelId: body.channel_id ?? channelId };
}

function postOnce(run: Run, cp: ChannelProgress, built: Built, p: PostParams) {
    return withRetry(run, "send", async () => {
        if (run.opts.mode !== "webhook") return postPlain(run, cp, p);
        try {
            return await postWebhook(run, cp, built, p);
        } catch (e: any) {
            if (e?.status === 404 && e?.body?.code === 10015) {
                // webhook was deleted - recreate once
                cp.webhook = undefined;
                await saveProgress(run);
                return await postWebhook(run, cp, built, p);
            }
            throw e;
        }
    });
}

export async function editCloneMessage(run: Run, cp: ChannelProgress, built: Built, targetMsgId: string, threadId?: string) {
    await withRetry(run, "edit", async () => {
        if (run.opts.mode === "webhook") {
            const wh = await ensureWebhook(run, cp);
            const json: any = { content: built.chunks[0], allowed_mentions: { parse: [] }, embeds: built.embeds };
            const query: Record<string, any> = {};
            if (threadId) query.thread_id = threadId;
            return webhookCall(run, "PATCH", wh, query, json, [], targetMsgId);
        }
        const channelId = threadId ?? cp.targetId;
        return RestAPI.patch({
            url: `/channels/${channelId}/messages/${targetMsgId}`,
            body: { content: built.chunks[0], allowed_mentions: { parse: [] } },
        });
    });
}

export async function deleteCloneMessage(run: Run, cp: ChannelProgress, targetMsgId: string, threadId?: string) {
    await withRetry(run, "delete", async () => {
        if (run.opts.mode === "webhook" && cp.webhook) {
            try {
                const query: Record<string, any> = {};
                if (threadId) query.thread_id = threadId;
                return await webhookCall(run, "DELETE", cp.webhook, query, null, [], targetMsgId);
            } catch (e: any) {
                if (e?.status !== 404 && e?.status !== 401 && e?.status !== 403) throw e;
                // created by a webhook that no longer exists - fall back to a normal delete
            }
        }
        return RestAPI.del({ url: `/channels/${threadId ?? cp.targetId}/messages/${targetMsgId}` });
    });
}

export async function sendBuilt(
    run: Run,
    cp: ChannelProgress,
    built: Built,
    target: { threadId?: string; newThreadName?: string; }
): Promise<{ firstId: string; threadId?: string; }> {
    const groups = groupFiles(built.files, run.opts.maxUploadBytes);
    let { threadId } = target;
    let newName = target.newThreadName;
    let firstId = "";

    for (let i = 0; i < built.chunks.length; i++) {
        const last = i === built.chunks.length - 1;
        const res = await postOnce(run, cp, built, {
            content: built.chunks[i],
            embeds: last ? built.embeds : [],
            files: last ? (groups[0] ?? []) : [],
            replyTo: i === 0 ? built.replyTo : undefined,
            threadId,
            newThreadName: newName,
        });
        if (!firstId) firstId = res.id;
        if (newName) {
            threadId = res.channelId;
            newName = undefined;
        }
        if (!last) await wait(run.opts.delayMs, run.signal);
    }

    for (let g = 1; g < groups.length; g++) {
        await wait(run.opts.delayMs, run.signal);
        await postOnce(run, cp, built, { content: "", embeds: [], files: groups[g], threadId });
    }

    return { firstId, threadId };
}

/* ------------------------------------------------------------------ */
/* Fetching, streams, threads, pins                                    */
/* ------------------------------------------------------------------ */

async function fetchPage(run: Run, channelId: string, after: string | null): Promise<any[]> {
    const { body } = await withRetry(run, "fetch", () => RestAPI.get({
        url: `/channels/${channelId}/messages`,
        query: { limit: 100, after: after ?? "0" },
        retries: 2,
    }));
    const arr: any[] = Array.isArray(body) ? body : [];
    return arr.sort((a, b) => cmpId(a.id, b.id));
}

/** Copies every message of one source channel/thread, resuming after state.lastId. Returns false when unreadable. */
export async function cloneStream(run: Run, cp: ChannelProgress, map: MsgMap, s: Stream): Promise<boolean> {
    let sinceSave = 0;
    let fails = 0;
    let streakPrev: string | null = null;

    for (; ;) {
        throwIfAborted(run.signal);
        let page: any[];
        try {
            page = await (s.fetchPage ? s.fetchPage(s.state.lastId) : fetchPage(run, s.srcId, s.state.lastId));
        } catch (e: any) {
            if (isCancel(e)) throw e;
            if (e?.status === 403 || e?.status === 404) {
                run.log(`  ⚠ ${s.label}: no access (${e.status}) - skipped`);
                return false;
            }
            throw e;
        }
        if (!page.length) return true;

        for (const m of page) {
            throwIfAborted(run.signal);
            try {
                const dest = s.getThreadId() ?? cp.targetId;
                const built = await buildMessage(run, map, dest, m);
                if (!built) {
                    run.stats.skipped++;
                } else {
                    const threadId = s.getThreadId();
                    const creating = !threadId && !!s.newThreadName;
                    const res = await sendBuilt(run, cp, built, {
                        threadId,
                        newThreadName: creating ? s.newThreadName : undefined,
                    });
                    map.set(m.id, res.firstId);
                    if (creating && res.threadId) {
                        s.setThreadId(res.threadId);
                        await saveProgress(run);
                    }
                    s.state.sent++;
                    run.stats.sent++;
                    if (s.state.sent % 500 === 0) run.log(`  · ${s.label}: ${s.state.sent.toLocaleString()} copied`);
                    await wait(run.opts.delayMs, run.signal);
                }
                fails = 0;
                streakPrev = null;
                s.state.lastId = m.id;
            } catch (e: any) {
                if (isCancel(e)) throw e;
                run.stats.failed++;
                if (fails === 0) streakPrev = s.state.lastId;
                fails++;
                run.log(`  ✗ ${s.label}: message ${m.id} failed - ${errMsg(e)}`);
                if (fails >= 8) {
                    s.state.lastId = streakPrev;
                    throw new Error(`Too many consecutive failures in ${s.label} - stopped (fix the cause and resume)`);
                }
                s.state.lastId = m.id;
            }

            if (++sinceSave % 20 === 0) {
                await map.flush();
                await saveProgress(run);
                run.status(s.rootId, statusText(cp));
            }
        }

        await map.flush();
        await saveProgress(run);
        run.status(s.rootId, statusText(cp));
        if (page.length < 100) return true;
    }
}

export async function getActiveThreads(run: Run): Promise<any[]> {
    if (!run.activeThreads) {
        run.activeThreads = (async () => {
            try {
                const r = await RestAPI.get({ url: `/guilds/${run.srcGuildId}/threads/active` });
                return (r.body?.threads ?? []) as any[];
            } catch {
                return [] as any[];
            }
        })();
    }
    return run.activeThreads;
}

export async function listThreads(run: Run, parentId: string): Promise<any[]> {
    const found = new Map<string, any>();
    for (const t of await getActiveThreads(run)) if (t.parent_id === parentId) found.set(t.id, t);

    try {
        const cached = (ChannelStore as any).getAllThreadsForParent?.(parentId) ?? [];
        for (const t of cached) {
            if (found.has(t.id) || (t.type !== 11 && t.type !== 10)) continue;
            found.set(t.id, {
                id: t.id,
                name: t.name,
                type: t.type,
                parent_id: parentId,
                thread_metadata: t.threadMetadata
                    ? { archived: t.threadMetadata.archived, locked: t.threadMetadata.locked }
                    : undefined,
            });
        }
    } catch { /* cache is best effort */ }

    let before: string | undefined;
    for (let page = 0; page < 200; page++) {
        throwIfAborted(run.signal);
        let body: any;
        try {
            ({ body } = await withRetry(run, "threads", () => RestAPI.get({
                url: `/channels/${parentId}/threads/archived/public`,
                query: before ? { limit: 100, before } : { limit: 100 },
            })));
        } catch (e) {
            if (isCancel(e)) throw e;
            run.log(`  ⚠ Could not list archived threads: ${errMsg(e)}`);
            break;
        }
        const threads: any[] = body?.threads ?? [];
        for (const t of threads) found.set(t.id, t);
        if (!body?.has_more || !threads.length) break;
        before = threads[threads.length - 1]?.thread_metadata?.archive_timestamp;
        if (!before) break;
    }

    return [...found.values()]
        .filter(t => t.type == null || t.type === 10 || t.type === 11)
        .sort((a, b) => cmpId(a.id, b.id));
}

export async function cloneThreads(run: Run, cp: ChannelProgress, map: MsgMap, row: { id: string; name: string; type: number; }) {
    const threads = await listThreads(run, row.id);
    if (!threads.length) return;
    run.log(`  · ${threads.length} thread(s)/post(s) in #${row.name}`);
    const forum = row.type === 15 || row.type === 16;

    for (const th of threads) {
        throwIfAborted(run.signal);
        let tp = cp.threads[th.id];
        if (!tp) {
            tp = { lastId: null, sent: 0, done: false };
            cp.threads[th.id] = tp;
        }
        if (tp.done) continue;
        const thread = tp;
        try {
            if (!forum && !thread.targetId) {
                const { body } = await withRetry(run, "thread", () => RestAPI.post({
                    url: `/channels/${cp.targetId}/threads`,
                    body: { name: clamp(String(th.name || "thread"), 100), type: 11, auto_archive_duration: 1440 },
                }));
                thread.targetId = body.id;
                await saveProgress(run);
                await wait(1000, run.signal);
            }
            const ok = await cloneStream(run, cp, map, {
                srcId: th.id,
                rootId: row.id,
                label: `thread "${th.name}"`,
                state: thread,
                getThreadId: () => thread.targetId,
                setThreadId: id => { thread.targetId = id; },
                newThreadName: forum ? String(th.name || "post") : undefined,
            });
            if (!ok) continue;
            if (thread.targetId && th.thread_metadata?.archived) {
                try {
                    await RestAPI.patch({
                        url: `/channels/${thread.targetId}`,
                        body: { archived: true, locked: !!th.thread_metadata?.locked },
                    });
                } catch { /* cosmetic */ }
            }
            thread.done = true;
            await saveProgress(run);
        } catch (e) {
            if (isCancel(e)) throw e;
            run.stats.failed++;
            run.log(`  ✗ thread "${th.name}": ${errMsg(e)}`);
        }
    }
}

async function fetchPins(channelId: string): Promise<any[]> {
    const tryGet = async (url: string, query?: any) => {
        try {
            const { body } = await RestAPI.get({ url, query });
            if (Array.isArray(body)) return body as any[];
            if (Array.isArray(body?.items)) return body.items.map((i: any) => i.message ?? i) as any[];
        } catch { /* try next */ }
        return null;
    };
    return (await tryGet(`/channels/${channelId}/messages/pins`, { limit: 50 }))
        ?? (await tryGet(`/channels/${channelId}/pins`))
        ?? [];
}

export async function pinMessage(channelId: string, messageId: string) {
    try {
        return await RestAPI.put({ url: `/channels/${channelId}/messages/pins/${messageId}` });
    } catch (e: any) {
        if (e?.status === 404 || e?.status === 405) return RestAPI.put({ url: `/channels/${channelId}/pins/${messageId}` });
        throw e;
    }
}

async function copyPins(run: Run, map: MsgMap, srcChannelId: string, destChannelId: string) {
    const pins = await fetchPins(srcChannelId);
    if (!pins.length) return;
    let pinned = 0;
    for (const p of [...pins].reverse()) {
        const t = map.get(p.id);
        if (!t) continue;
        try {
            await withRetry(run, "pin", () => pinMessage(destChannelId, t));
            pinned++;
            await wait(1000, run.signal);
        } catch (e) {
            if (isCancel(e)) throw e;
            run.log(`  ⚠ Pin failed: ${errMsg(e)}`);
        }
    }
    if (pinned) run.log(`  · Pinned ${pinned} message(s)`);
}

const mirrorWantsPair = (src: string, tgt: string) =>
    !!settings.store.liveMirror && getMirrorPairs().some(p => p.src === src && p.tgt === tgt);

async function cloneChannel(run: Run, row: { id: string; name: string; type: number; targetId: string | null; }) {
    let cp = run.progress.channels[row.id];
    if (!cp || cp.targetId !== row.targetId) {
        cp = { targetId: row.targetId!, lastId: null, sent: 0, done: false, threads: {} };
        run.progress.channels[row.id] = cp;
    }
    const map = new MsgMap(mapKey(run.tgtGuildId, row.id));
    await map.load();
    const forumLike = row.type === 15 || row.type === 16;

    try {
        if (!forumLike) {
            const ok = await cloneStream(run, cp, map, {
                srcId: row.id,
                rootId: row.id,
                label: `#${row.name}`,
                state: cp,
                getThreadId: () => undefined,
                setThreadId: () => { },
            });
            if (!ok) {
                run.status(row.id, "no access");
                return;
            }
        }
        cp.done = true;
        try { cp.seenLast = (ChannelStore as any).getChannel?.(row.id)?.lastMessageId ?? cp.seenLast; } catch { /* ignore */ }
        await saveProgress(run);

        if (run.opts.pins && !forumLike && !cp.pinsDone) {
            await copyPins(run, map, row.id, cp.targetId);
            cp.pinsDone = true;
            await saveProgress(run);
        }
        if (run.opts.threads && [0, 5, 15, 16].includes(row.type) && !cp.threadsDone) {
            await cloneThreads(run, cp, map, row);
            cp.threadsDone = true;
            await saveProgress(run);
        }

        run.status(row.id, statusText(cp));
        run.log(`  ✓ #${row.name}: ${totalCopied(cp).toLocaleString()} message(s) total`);

        if (cp.webhook && run.opts.deleteWebhooks && !mirrorWantsPair(run.srcGuildId, run.tgtGuildId)) {
            try { await RestAPI.del({ url: `/webhooks/${cp.webhook.id}` }); } catch { /* ignore */ }
            cp.webhook = undefined;
            await saveProgress(run);
        }
    } finally {
        await map.flush();
        await saveProgress(run).catch(() => { });
    }
}

/* ------------------------------------------------------------------ */
/* Runner (survives closing the modal)                                 */
/* ------------------------------------------------------------------ */

export function makeRun(
    src: string,
    tgt: string,
    progress: PairProgress,
    signal: AbortSignal,
    log: (s: string) => void,
    status: (id: string, t: string) => void
): Run {
    const channels = new Map<string, string>();
    for (const [sid, c] of Object.entries(progress.channels)) channels.set(sid, c.targetId);
    return {
        srcGuildId: src,
        tgtGuildId: tgt,
        opts: readOptions(),
        signal,
        log,
        status,
        progress,
        roles: buildRoleMap(src, tgt),
        channels,
        stats: { sent: 0, skipped: 0, failed: 0, files: 0 },
    };
}

async function executeClone(cfg: RunConfig, signal: AbortSignal, log: (s: string) => void, status: (id: string, t: string) => void): Promise<Stats> {
    const progress = await loadProgress(cfg.srcGuildId, cfg.tgtGuildId);
    const run = makeRun(cfg.srcGuildId, cfg.tgtGuildId, progress, signal, log, status);
    for (const r of cfg.rows) if (r.targetId) run.channels.set(r.id, r.targetId);

    const srcName = (GuildStore as any).getGuild?.(cfg.srcGuildId)?.name ?? cfg.srcGuildId;
    const tgtName = (GuildStore as any).getGuild?.(cfg.tgtGuildId)?.name ?? cfg.tgtGuildId;
    log(`→ ${srcName} ➜ ${tgtName} (${run.opts.mode} mode, ${run.opts.delayMs}ms delay)`);

    const todo = cfg.rows.filter(r => r.include && r.targetId);
    log(`→ ${todo.length} channel(s) selected`);

    try {
        let i = 0;
        for (const row of todo) {
            throwIfAborted(signal);
            i++;
            log(`[${i}/${todo.length}] #${row.name}`);
            try {
                await cloneChannel(run, row);
            } catch (e) {
                if (isCancel(e)) throw e;
                run.stats.failed++;
                log(`  ✗ #${row.name}: ${errMsg(e)}`);
            }
        }
    } finally {
        await saveProgress(run).catch(() => { });
    }
    return run.stats;
}

/* ------------------------------------------------------------------ */
/* Import from DiscordChatExporter files                               */
/* ------------------------------------------------------------------ */

export interface ImportItem {
    key: string;
    name: string;
    kind: "channel" | "thread";
    targetId: string | null;
    include: boolean;
}

export interface ImportConfig {
    tgtGuildId: string;
    guildId: string;
    items: ImportItem[];
}

async function copyPinsList(run: Run, map: MsgMap, ids: string[], destChannelId: string) {
    let pinned = 0;
    for (const id of ids) {
        const t = map.get(id);
        if (!t) continue;
        try {
            await withRetry(run, "pin", () => pinMessage(destChannelId, t));
            pinned++;
            await wait(1000, run.signal);
        } catch (e) {
            if (isCancel(e)) throw e;
            run.log(`  ⚠ Pin failed: ${errMsg(e)}`);
        }
    }
    if (pinned) run.log(`  · Pinned ${pinned} message(s)`);
}

function pageSource(msgs: any[]) {
    return async (after: string | null): Promise<any[]> => {
        let lo = 0;
        if (after) {
            let hi = msgs.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (cmpId(msgs[mid].id, after) <= 0) lo = mid + 1; else hi = mid;
            }
        }
        return msgs.slice(lo, lo + 100);
    };
}

async function importChannel(run: Run, item: ImportItem, imp: ImportedChannel, real: PairProgress) {
    let cp = run.progress.channels[item.key];
    if (!cp || cp.targetId !== item.targetId) {
        cp = { targetId: item.targetId!, lastId: null, sent: 0, done: false, threads: {} };
        run.progress.channels[item.key] = cp;
        if (item.kind === "channel") {
            // The same channel may already have been cloned live / from the server: continue after that point
            const r = real.channels[item.key];
            if (r && r.targetId === item.targetId && r.lastId) {
                cp.lastId = r.lastId;
                cp.webhook = r.webhook;
                run.log("  · continuing after the last message that was already cloned from the server");
            }
        }
    }
    const map = new MsgMap(mapKey(run.tgtGuildId, item.key));
    await map.load();
    const parent = (ChannelStore as any).getChannel?.(item.targetId);
    const forumLike = parent?.type === 15 || parent?.type === 16;
    const fetchPageFn = pageSource(imp.messages);

    try {
        if (item.kind === "thread") {
            let tp = cp.threads.self;
            if (!tp) {
                tp = { lastId: null, sent: 0, done: false };
                cp.threads.self = tp;
                for (const rc of Object.values(real.channels)) {
                    const rt = rc.threads[item.key];
                    if (rt && rc.targetId === item.targetId) {
                        tp.targetId = rt.targetId;
                        tp.lastId = rt.lastId;
                        break;
                    }
                }
            }
            const thread = tp;
            if (!forumLike && !thread.targetId) {
                const { body } = await withRetry(run, "thread", () => RestAPI.post({
                    url: `/channels/${cp.targetId}/threads`,
                    body: { name: clamp(item.name || "thread", 100), type: 11, auto_archive_duration: 1440 },
                }));
                thread.targetId = body.id;
                await saveProgress(run);
                await wait(1000, run.signal);
            }
            await cloneStream(run, cp, map, {
                srcId: item.key,
                rootId: item.key,
                label: `thread "${item.name}"`,
                state: thread,
                getThreadId: () => thread.targetId,
                setThreadId: id => { thread.targetId = id; },
                newThreadName: forumLike ? (item.name || "post") : undefined,
                fetchPage: fetchPageFn,
            });
            thread.done = true;
            cp.done = true;
        } else {
            if (forumLike) {
                run.log(`  ⚠ #${item.name}: the target is a forum/media channel - import the thread files (posts) instead`);
                return;
            }
            await cloneStream(run, cp, map, {
                srcId: item.key,
                rootId: item.key,
                label: `#${item.name}`,
                state: cp,
                getThreadId: () => undefined,
                setThreadId: () => { },
                fetchPage: fetchPageFn,
            });
            cp.done = true;
            if (run.opts.pins && !cp.pinsDone && imp.pinnedIds.length) {
                await copyPinsList(run, map, imp.pinnedIds, cp.targetId);
                cp.pinsDone = true;
            }
        }
        await saveProgress(run);
        run.status(item.key, statusText(cp));
        run.log(`  ✓ ${item.name}: ${totalCopied(cp).toLocaleString()} message(s) total`);

        if (cp.webhook && run.opts.deleteWebhooks) {
            try { await RestAPI.del({ url: `/webhooks/${cp.webhook.id}` }); } catch { /* ignore */ }
            cp.webhook = undefined;
            await saveProgress(run);
        }
    } finally {
        await map.flush();
        await saveProgress(run).catch(() => { });
    }
}

async function executeImport(cfg: ImportConfig, signal: AbortSignal, log: (s: string) => void, status: (id: string, t: string) => void): Promise<Stats> {
    const progressSrc = `import:${cfg.guildId}`;
    const progress = await loadProgress(progressSrc, cfg.tgtGuildId);
    const real = await loadProgress(cfg.guildId, cfg.tgtGuildId);
    const run = makeRun(cfg.guildId, cfg.tgtGuildId, progress, signal, log, status);
    run.progressSrc = progressSrc;
    run.roles = new Map();
    run.channels = new Map();
    for (const it of cfg.items) if (it.targetId && it.kind === "channel") run.channels.set(it.key, it.targetId);

    const tgtName = (GuildStore as any).getGuild?.(cfg.tgtGuildId)?.name ?? cfg.tgtGuildId;
    log(`→ Import from export files ➜ ${tgtName} (${run.opts.mode} mode, ${run.opts.delayMs}ms delay)`);
    // channels first, threads after (a thread needs its parent channel to exist - it does, but keeps the log tidy)
    const todo = [...cfg.items.filter(i => i.include && i.targetId && i.kind === "channel"), ...cfg.items.filter(i => i.include && i.targetId && i.kind === "thread")];
    log(`→ ${todo.length} file(s) selected`);

    try {
        let i = 0;
        for (const item of todo) {
            throwIfAborted(signal);
            i++;
            log(`[${i}/${todo.length}] ${item.kind === "thread" ? "thread " : "#"}${item.name}`);
            const imp = getImported(item.key);
            if (!imp) {
                log("  ✗ export data is no longer loaded - select the files again");
                run.stats.failed++;
                continue;
            }
            try {
                await importChannel(run, item, imp, real);
            } catch (e) {
                if (isCancel(e)) throw e;
                run.stats.failed++;
                log(`  ✗ ${item.name}: ${errMsg(e)}`);
            }
        }
    } finally {
        await saveProgress(run).catch(() => { });
    }
    return run.stats;
}

export async function resetImportProgress(guildId: string, tgtGuildId: string) {
    await resetProgress(`import:${guildId}`, tgtGuildId);
}

/* ------------------------------------------------------------------ */
/* Runner (survives closing the modal)                                 */
/* ------------------------------------------------------------------ */

class Runner {
    running = false;
    /** live clone is allowed to forward messages in THIS client (needs startup confirmation) */
    liveActive = false;
    log: string[] = [];
    status: Record<string, string> = {};
    private ctrl: AbortController | null = null;
    private listeners = new Set<() => void>();

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    }

    notify() {
        for (const l of this.listeners) {
            try { l(); } catch { /* ignore */ }
        }
    }

    setLive(v: boolean) {
        if (this.liveActive === v) return;
        this.liveActive = v;
        mirrorGeneration++;
        mirrorController.abort();
        mirrorController = new AbortController();
        if (!v) deferred = [];
        this.notify();
        if (v) void drainDeferred();
    }

    private addLog(s: string) {
        this.log.push(s);
        if (this.log.length > 600) this.log.splice(0, this.log.length - 500);
        this.notify();
    }

    stop() {
        this.ctrl?.abort();
    }

    start(cfg: RunConfig) {
        return this.exec((sig, log, st) => executeClone(cfg, sig, log, st));
    }

    startImport(cfg: ImportConfig) {
        return this.exec((sig, log, st) => executeImport(cfg, sig, log, st));
    }

    private async exec(job: (signal: AbortSignal, log: (s: string) => void, status: (id: string, t: string) => void) => Promise<Stats>) {
        if (this.running) return;
        this.running = true;
        this.log = [];
        this.status = {};
        this.ctrl = new AbortController();
        const { signal } = this.ctrl;
        this.notify();
        try {
            const st = await job(signal, s => this.addLog(s), (id, t) => {
                this.status[id] = t;
                this.notify();
            });
            this.addLog(`✓ Finished: ${st.sent.toLocaleString()} sent, ${st.skipped.toLocaleString()} skipped (empty/system), ${st.failed} failed, ${st.files.toLocaleString()} files re-uploaded.`);
            Toasts.show({
                message: `ServerToolkit: finished (${st.sent} messages${st.failed ? `, ${st.failed} failed` : ""})`,
                type: st.failed ? Toasts.Type.MESSAGE : Toasts.Type.SUCCESS,
                id: Toasts.genId(),
            });
        } catch (e: any) {
            if (isCancel(e)) {
                this.addLog("■ Stopped. Progress is saved - press Resume to continue.");
            } else {
                logger.error("Clone failed", e);
                this.addLog(`✗ Failed: ${errMsg(e)}`);
            }
        } finally {
            this.running = false;
            this.ctrl = null;
            this.notify();
        }
        void drainDeferred();
    }
}

export const runner = new Runner();

/* ------------------------------------------------------------------ */
/* Live clone                                                          */
/* ------------------------------------------------------------------ */

type MirrorKind = "create" | "update" | "delete";
interface MirrorEvent { kind: MirrorKind; payload: any; }

let deferred: MirrorEvent[] = [];
let mirrorChain: Promise<void> = Promise.resolve();
let mirrorGeneration = 0;
let mirrorController = new AbortController();

function enqueue(ev: MirrorEvent) {
    const owner = mirrorGeneration;
    mirrorChain = mirrorChain
        .then(() => processMirror(ev, owner))
        .catch(e => { if (!isCancel(e)) logger.error("Live clone failed", e); });
}

async function drainDeferred() {
    if (runner.running || !runner.liveActive || !deferred.length) return;
    const evs = deferred;
    deferred = [];
    for (const ev of evs) enqueue(ev);
}

export function queueMirrorEvent(kind: MirrorKind, payload: any) {
    if (!settings.store.liveMirror || !runner.liveActive) return;
    const pairs = getMirrorPairs();
    if (!pairs.length) return;
    const guildId = payload?.message?.guild_id ?? payload?.guildId ?? ChannelStore.getChannel(payload?.channelId ?? payload?.message?.channel_id)?.guild_id;
    if (!guildId || !pairs.some(p => p.src === guildId)) return;
    if (kind === "create" && (payload.optimistic || !payload.message)) return;
    if (kind === "update" && !payload.message) return;
    if (runner.running) {
        // a clone/import is running: handle it right afterwards (lastId guards against duplicates)
        if (deferred.length < 5000) deferred.push({ kind, payload });
        return;
    }
    enqueue({ kind, payload });
}

function locateChannel(progress: PairProgress, channelId: string) {
    let cp: ChannelProgress | undefined = progress.channels[channelId];
    let rootId = channelId;
    let tp: ThreadProgress | undefined;
    if (!cp) {
        for (const [rid, c] of Object.entries(progress.channels)) {
            const t = c.threads[channelId];
            if (t?.targetId) {
                rootId = rid;
                cp = c;
                tp = t;
                break;
            }
        }
    }
    // Only mirror channels whose history is fully cloned, otherwise lastId would skip messages
    if (!cp || !cp.done || (tp && !tp.done)) return null;
    return { rootId, cp, tp, threadTarget: tp?.targetId };
}

async function processMirror(ev: MirrorEvent, owner: number) {
    const active = () => runner.liveActive && settings.store.liveMirror && owner === mirrorGeneration;
    if (!active()) return;
    const { kind, payload } = ev;
    const guildId = payload?.message?.guild_id ?? payload?.guildId ?? ChannelStore.getChannel(payload?.channelId ?? payload?.message?.channel_id)?.guild_id;
    const pair = getMirrorPairs().find(p => p.src === guildId);
    if (!pair || runner.running) {
        // a manual run started in between - retry once it is over
        if (pair && deferred.length < 5000) deferred.push(ev);
        return;
    }

    const { message } = payload;
    const channelId: string | undefined = payload.channelId ?? message?.channel_id;
    if (!channelId) return;

    const progress = await loadProgress(pair.src, pair.tgt);
    if (!active()) return;
    const loc = locateChannel(progress, channelId);
    if (!loc) return;
    const { rootId, cp, tp, threadTarget } = loc;

    const run = makeRun(pair.src, pair.tgt, progress, mirrorController.signal, s => logger.info(s), () => { });
    const map = new MsgMap(mapKey(pair.tgt, rootId));
    await map.load();
    if (!active()) return;
    const state = tp ?? cp;
    const dest = threadTarget ?? cp.targetId;

    if (kind === "create") {
        if (cmpId(message.id, state.lastId ?? "0") <= 0) return; // already copied
        const built = await buildMessage(run, map, dest, message);
        if (built) {
            const res = await sendBuilt(run, cp, built, { threadId: threadTarget });
            map.set(message.id, res.firstId);
            await map.flush();
        }
        state.lastId = message.id;
        await saveProgress(run);
    } else if (kind === "update") {
        if (!settings.store.mirrorEdits) return;
        if (!message?.author || message.content === undefined || !message.edited_timestamp) return;
        const targetMsg = map.get(message.id);
        if (!targetMsg) return;
        const built = await buildMessage(run, map, dest, message, { noFiles: true });
        if (!built || built.chunks.length !== 1) return;
        try {
            await editCloneMessage(run, cp, built, targetMsg, threadTarget);
        } catch (e) {
            logger.warn("Could not mirror an edit", e);
        }
    } else if (kind === "delete") {
        if (!settings.store.mirrorDeletes) return;
        const targetMsg = map.get(payload.id);
        if (!targetMsg) return;
        try {
            await deleteCloneMessage(run, cp, targetMsg, threadTarget);
        } catch (e) {
            logger.warn("Could not mirror a deletion", e);
        }
    }
}

export async function countPending(pair: { src: string; tgt: string; }): Promise<{ channels: number; names: string[]; }> {
    const progress = await loadProgress(pair.src, pair.tgt);
    const names: string[] = [];
    for (const [id, cp] of Object.entries(progress.channels)) {
        if (!cp.done) continue;
        const ch = (ChannelStore as any).getChannel?.(id);
        const last: string | undefined = ch?.lastMessageId;
        if (!last) continue;
        const lastId = cp.lastId ?? "0";
        const seen = cp.seenLast && cmpId(cp.seenLast, lastId) > 0 ? cp.seenLast : lastId;
        if (cmpId(last, seen) > 0) names.push(ch?.name ?? id);
    }
    return { channels: names.length, names };
}

export async function buildSyncConfig(pair: { src: string; tgt: string; }): Promise<RunConfig> {
    const progress = await loadProgress(pair.src, pair.tgt);
    const rows = Object.entries(progress.channels)
        .filter(([, cp]) => cp.done)
        .map(([id, cp]) => {
            const ch = (ChannelStore as any).getChannel?.(id);
            return { id, name: String(ch?.name ?? id), type: Number(ch?.type ?? 0), targetId: cp.targetId, include: true };
        });
    return { srcGuildId: pair.src, tgtGuildId: pair.tgt, rows };
}

export async function syncPairs(pairs: Array<{ src: string; tgt: string; }>) {
    const owner = mirrorGeneration;
    for (const p of pairs) {
        if (runner.running || owner !== mirrorGeneration) return;
        const cfg = await buildSyncConfig(p);
        if (owner !== mirrorGeneration) return;
        if (!cfg.rows.length) continue;
        await runner.start(cfg);
    }
}
