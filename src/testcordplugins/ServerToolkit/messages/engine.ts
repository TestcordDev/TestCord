/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { del as dsDel, get as dsGet, set as dsSet } from "@api/DataStore";
import { formatStickerURL } from "@plugins/expressionManager/stickers";
import { sleep } from "@utils/misc";
import type { PluginNative } from "@utils/types";
import type { Channel } from "@vencord/discord-types";
import { StickerFormatType } from "@vencord/discord-types/enums";
import {
    ChannelStore,
    Constants,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    IconUtils,
    MessageStore,
    PermissionsBits,
    PermissionStore,
    ReadStateStore,
    Toasts,
    UserStore,
} from "@webpack/common";

import type { LogEntry, Report } from "../components";
import { readResponseBytes } from "../download";
import { discordRest as RestAPI } from "../requests";
import { getMirrorPairs, logger, settings } from "../settings";
import { getImported, type ImportedChannel } from "./importer";

// Native (Electron main process) helpers: webhooks reject browser requests (error 50067 "Invalid request origin")
// and the CDN blocks fetches from the client by CORS, so both go through Node.
const Native: PluginNative<typeof import("../native")> | undefined =
    typeof VencordNative !== "undefined" ? VencordNative.pluginHelpers.ServerToolkit as PluginNative<typeof import("../native")> | undefined : undefined;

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
    raw: Channel;
}

interface Delivery {
    next: number;
    parts: number;
    mode: CloneOptions["mode"];
    firstId: string;
    threadId?: string;
}

interface StreamCursor {
    lastId: string | null;
    sent: number;
    pending?: Delivery & { sourceId: string; };
}

export interface ThreadProgress extends StreamCursor {
    targetId?: string;
    done: boolean;
    pinsDone?: boolean;
}

export interface ChannelProgress extends StreamCursor {
    targetId: string;
    done: boolean;
    pinsDone?: boolean;
    webhook?: { id: string; };
    scopedMap?: boolean;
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
    log: Report;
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
    state: StreamCursor;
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
export const IMPORT_TEXT_TYPES = new Set([0, 2, 5, 13]);
export const IMPORT_PARENT_TYPES = new Set([0, 5, 15, 16]);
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
            return await fn();
        } catch (e: any) {
            if (isCancel(e)) throw e;
            throwIfAborted(run.signal);
            const status = e?.status;
            if (status === 429 && attempt < 15) {
                const ms = retryAfterMs(e);
                if (ms >= 4000) run.log(`Rate limited while trying to ${label}. Retrying in ${(ms / 1000).toFixed(1)}s.`, "warning");
                await wait(ms, run.signal);
                continue;
            }
            if ((status === 0 || status >= 500) && label === "fetch" && attempt < 4) {
                await wait(2000 * (attempt + 1), run.signal);
                continue;
            }
            throw e;
        }
    }
}

export function readOptions(): CloneOptions {
    const s = settings.store;
    const delay = Number(s.delayMs);
    const maxUploadMB = Number(s.maxUploadMB);
    return {
        mode: s.sendMode === "plain" ? "plain" : "webhook",
        delayMs: Number.isFinite(delay) ? Math.max(250, delay) : 700,
        timestamp: !!s.addTimestamp,
        reupload: !!s.reuploadAttachments,
        maxUploadBytes: (Number.isFinite(maxUploadMB) ? Math.min(100, Math.max(1, maxUploadMB)) : 9) * 1024 * 1024,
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
    const all = ChannelStore.getMutableGuildChannelsForGuild(guildId) ?? {};
    const out: Chan[] = [];
    for (const c of Object.values(all)) {
        if (c.guild_id !== guildId) continue;
        out.push({
            id: c.id,
            name: String(c.name ?? ""),
            type: c.type,
            parentId: c.parent_id ?? null,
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

function canRead(raw: Channel): boolean {
    return PermissionStore.can(PermissionsBits.VIEW_CHANNEL, raw) && PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, raw);
}

function canWrite(channel: Channel, mode: CloneOptions["mode"]): boolean {
    return PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)
        && PermissionStore.can(mode === "webhook" ? PermissionsBits.MANAGE_WEBHOOKS : PermissionsBits.SEND_MESSAGES, channel);
}

export function buildRows(srcId: string, tgtId: string, mode: CloneOptions["mode"]): ChannelRow[] {
    const src = guildChans(srcId).filter(c => PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c.raw));
    const tgt = guildChans(tgtId).filter(c => c.type === 4 || canWrite(c.raw, mode));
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

export function targetChoices(tgtId: string, mode: CloneOptions["mode"]): TargetChoice[] {
    const tgt = guildChans(tgtId);
    const cats = new Map(tgt.filter(c => c.type === 4).map(c => [c.id, c.name] as const));
    return sidebarOrder(tgt).filter(c => SOURCE_TYPES.has(c.type) && canWrite(c.raw, mode)).map(c => {
        const cat = cats.get(c.parentId ?? "");
        return { id: c.id, type: c.type, label: `${cat ? `${cat} / ` : ""}${c.name}` };
    });
}

export function listTargetGuilds(excludeId: string): GuildChoice[] {
    const me = UserStore.getCurrentUser();
    return Object.values(GuildStore.getGuilds())
        .filter(g => g.id !== excludeId)
        .map(g => ({ id: g.id, name: g.name, owned: g.ownerId === me.id }))
        .sort((a, b) => Number(b.owned) - Number(a.owned) || a.name.localeCompare(b.name));
}

export function guessTarget(srcId: string, guilds: GuildChoice[], mode: CloneOptions["mode"]): string {
    const src = guildChans(srcId).filter(c => DEFAULT_ON_TYPES.has(c.type) && canRead(c.raw));
    let best = "";
    let bestScore = 0;
    for (const g of guilds.filter(g => g.owned)) {
        const targets = guildChans(g.id).filter(c => c.type === 4 || canWrite(c.raw, mode));
        const score = matchChannels(src, targets).size;
        if (score > bestScore) {
            best = g.id;
            bestScore = score;
        }
    }
    return best;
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
const legacyMapKey = (t: string, srcChannel: string) => `MessageCloner:v1:map:${t}:${srcChannel}`;
const scopedMapKey = (src: string, tgt: string, srcChannel: string, destChannel: string) => `${progressKey(src, tgt)}:map:${srcChannel}:${destChannel}`;

export async function loadProgress(s: string, t: string): Promise<PairProgress> {
    const p = await dsGet<PairProgress>(progressKey(s, t));
    if (!p?.channels) return { channels: {} };
    let changed = false;
    for (const cp of Object.values(p.channels)) {
        if (cp.webhook && "token" in cp.webhook) {
            cp.webhook = { id: cp.webhook.id };
            changed = true;
        }
    }
    if (changed) await dsSet(progressKey(s, t), p);
    return p;
}

export const saveProgress = (run: Run) => dsSet(progressKey(run.progressSrc ?? run.srcGuildId, run.tgtGuildId), run.progress);

export class MsgMap {
    private m = new Map<string, string>();
    private dirty = false;
    constructor(private key: string) { }

    async load(fallback?: string) {
        const existing = await dsGet<Record<string, string>>(this.key);
        const entries = existing ?? (fallback ? await dsGet<Record<string, string>>(fallback) : undefined);
        if (entries) for (const [k, v] of Object.entries(entries)) this.m.set(k, v);
        this.dirty = !existing && !!entries;
    }
    get(id: string) { return this.m.get(id); }
    set(id: string, v: string) { this.m.set(id, v); this.dirty = true; }
    async flush() {
        if (!this.dirty) return;
        await dsSet(this.key, Object.fromEntries(this.m));
        this.dirty = false;
    }
}

async function openMessageMap(run: Run, cp: ChannelProgress, id: string, seed?: string) {
    const scope = run.progressSrc ?? run.srcGuildId;
    const map = new MsgMap(scopedMapKey(scope, run.tgtGuildId, id, cp.targetId));
    await map.load(seed ?? (!cp.scopedMap ? legacyMapKey(run.tgtGuildId, id) : undefined));
    await map.flush();
    cp.scopedMap = true;
    return map;
}

export function totalCopied(cp: ChannelProgress): number {
    let n = cp.sent;
    for (const t of Object.values(cp.threads)) n += t.sent;
    return n;
}

const statusText = (cp: ChannelProgress) => `${totalCopied(cp).toLocaleString()} copied${cp.done ? "" : " · incomplete"}`;

export interface SavedChannel {
    targetId: string;
    text: string;
}

export async function loadSummary(src: string, tgt: string): Promise<Record<string, SavedChannel>> {
    const p = await loadProgress(src, tgt);
    const out: Record<string, SavedChannel> = {};
    for (const [id, cp] of Object.entries(p.channels)) out[id] = { targetId: cp.targetId, text: statusText(cp) };
    return out;
}

async function resetProgress(src: string, tgt: string, files?: ReadonlySet<string>): Promise<void> {
    const p = await loadProgress(src, tgt);
    const otherScope = src.startsWith("import:") ? src.slice("import:".length) : `import:${src}`;
    const other = await loadProgress(otherScope, tgt);
    for (const [id, cp] of Object.entries(p.channels)) {
        if (files && !files.has(id)) continue;
        if (cp.webhook && !Object.values(other.channels).some(channel => channel.webhook?.id === cp.webhook?.id)) {
            await removeWebhook(cp);
        }
        await dsDel(scopedMapKey(src, tgt, id, cp.targetId));
        delete p.channels[id];
    }
    if (Object.keys(p.channels).length) await dsSet(progressKey(src, tgt), p);
    else await dsDel(progressKey(src, tgt));
}

/* ------------------------------------------------------------------ */
/* Message transformation                                              */
/* ------------------------------------------------------------------ */

function displayName(guildId: string, m: any): string {
    const a = m?.author ?? {};
    let nick: string | undefined = m?.member?.nick;
    if (!nick && a.id) nick = GuildMemberStore.getNick(guildId, a.id) ?? undefined;
    return nick || a.global_name || a.globalName || a.username || "Unknown";
}

function sanitizeName(n: string): string {
    const name = n.trim();
    return /discord|clyde/i.test(name) ? "Archived user" : clamp(name || "Unknown", 80);
}

function avatarUrl(guildId: string, m: any): string | undefined {
    const a = m?.author;
    if (!a?.id) return undefined;
    if (okUrl(a.avatarUrl)) return a.avatarUrl;
    const memberAvatar = m?.member?.avatar;
    if (!/^\d+$/.test(a.id)) return undefined;
    if (memberAvatar) return IconUtils.getGuildMemberAvatarURLSimple({ guildId, userId: a.id, avatar: memberAvatar, canAnimate: true, size: 256 });
    return a.avatar ? IconUtils.getUserAvatarURL(a, true, 256) : IconUtils.getDefaultAvatarURL(a.id, a.discriminator);
}

function systemLine(type: number, name: string, m: any): string | null {
    switch (type) {
        case 7: return `${name} joined the server.`;
        case 8: return `${name} boosted the server.`;
        case 9: case 10: case 11: return `${name} boosted the server to Level ${type - 8}.`;
        case 18: return `${name} started a thread: ${m?.content ?? ""}`;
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
        if (cut > 1 && /[\uD800-\uDBFF]/.test(rest[cut - 1]) && /[\uDC00-\uDFFF]/.test(rest[cut])) cut--;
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
                    ? `-# Reply to [${label}](<https://discord.com/channels/${run.tgtGuildId}/${destChannelId}/${mapped}>)`
                    : `-# Reply to ${label}`;
            }
        }

        for (const snap of m.message_snapshots ?? []) {
            const sm = snap?.message;
            if (!sm) continue;
            const c = fixText(run, map, sm.content ?? "", sm);
            extras.push(`-# Forwarded${c ? `\n${c.split("\n").map(l => `> ${l}`).join("\n")}` : ""}`);
            atts.push(...(sm.attachments ?? []));
            if (opts.embeds) rawEmbeds.push(...(sm.embeds ?? []));
        }

        if (m.poll?.question?.text) {
            const answers = (m.poll.answers ?? []).map((a: any) => `• ${a?.poll_media?.text ?? ""}`).join("\n");
            extras.push(`**Poll: ${m.poll.question.text}**${answers ? `\n${answers}` : ""}`);
        }

        for (const st of m.sticker_items ?? []) {
            if (st.format_type === StickerFormatType.LOTTIE) {
                extras.push(`*[sticker: ${st.name}]*`);
            } else {
                const url = formatStickerURL(st, 160);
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
                    if (blob.size <= opts.maxUploadBytes) {
                        files.push({ name: a.filename ?? "file", blob, description: a.description || undefined });
                        run.stats.files++;
                        continue;
                    }
                    run.log(`Attachment ${a.filename ?? "file"} exceeds the upload limit. Linking it instead.`, "warning");
                } catch (e) {
                    if (isCancel(e)) throw e;
                    run.log(`Could not download ${a.filename ?? "an attachment"}. Linking it instead: ${errMsg(e)}`, "warning");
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

const webhookTokens = new Map<string, string>();

async function getWebhookToken(run: Run, id: string) {
    const cached = webhookTokens.get(id);
    if (cached) return cached;
    const { body } = await withRetry(run, "look up the webhook", () => RestAPI.get({ url: Constants.Endpoints.WEBHOOK(id) }));
    const { token }: { token?: unknown; } = body;
    if (typeof token !== "string") throw new Error("Discord didn't return a token for the temporary webhook.");
    webhookTokens.set(id, token);
    return token;
}

async function removeWebhook(cp: ChannelProgress) {
    if (!cp.webhook) return;
    const { id } = cp.webhook;
    try {
        await RestAPI.del({ url: Constants.Endpoints.WEBHOOK(id) });
    } catch (error) {
        if (typeof error !== "object" || error === null || !("status" in error) || error.status !== 404) throw error;
    }
    webhookTokens.delete(id);
    cp.webhook = undefined;
}

export async function ensureWebhook(run: Run, cp: ChannelProgress): Promise<{ id: string; token: string; }> {
    if (cp.webhook) {
        const { id } = cp.webhook;
        return { id, token: await getWebhookToken(run, id) };
    }
    const { body } = await withRetry(run, "create the webhook", () => RestAPI.post({
        url: Constants.Endpoints.CHANNEL_WEBHOOKS(cp.targetId),
        body: { name: "Message Cloner" },
    }));
    if (typeof body.token !== "string") throw new Error("Discord didn't return a token for the new webhook.");
    cp.webhook = { id: body.id };
    webhookTokens.set(body.id, body.token);
    await saveProgress(run);
    return { id: body.id, token: body.token };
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
    if (!Native?.webhookRequest) throw new Error("Webhook mode requires the desktop client. Choose Plain to continue here.");
    if (json && files.length) {
        json.attachments = files.map((f, i) => ({
            id: i,
            filename: f.name,
            ...(f.description ? { description: f.description } : {}),
        }));
    }
    const path = `${Constants.Endpoints.WEBHOOK_INTEGRATION(wh.id, wh.token)}${messageId ? `/messages/${messageId}` : ""}`;
    const base = new URL(window.GLOBAL_ENV.API_ENDPOINT, location.origin).href.replace(/\/$/, "");
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    const nativeFiles = await Promise.all(files.map(async f => ({ name: f.name, type: f.blob.type, data: new Uint8Array(await f.blob.arrayBuffer()) })));
    throwIfAborted(run.signal);
    const native = Native;
    const requestId = crypto.randomUUID();
    const cancel = () => { void native.cancelRequest(requestId).catch(() => undefined); };
    run.signal.addEventListener("abort", cancel, { once: true });
    let res: Awaited<ReturnType<typeof native.webhookRequest>>;
    try {
        res = await native.webhookRequest(method, `${base}/v9${path}${qs ? `?${qs}` : ""}`, json ? JSON.stringify(json) : null, nativeFiles, requestId);
    } finally {
        run.signal.removeEventListener("abort", cancel);
    }
    let parsed: any;
    if (res.text.startsWith("{")) parsed = JSON.parse(res.text);
    if (res.status < 200 || res.status >= 300) {
        throwIfAborted(run.signal);
        throw { status: res.status, body: parsed ?? (res.retryAfter ? { retry_after: Number(res.retryAfter) } : undefined), text: res.error ?? res.text };
    }
    return { body: parsed };
}

interface PostParams {
    content: string;
    embeds: any[];
    files: LoadedFile[];
    replyTo?: string;
    threadId?: string;
    newThreadName?: string;
}

function withFiles(json: any, files: LoadedFile[], message = json): any {
    if (!files.length) return json;
    const fd = new FormData();
    message.attachments = files.map((f, i) => ({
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
            url: Constants.Endpoints.CHANNEL_THREADS(cp.targetId),
            body: p.files.length ? withFiles({ name: clamp(p.newThreadName, 100), message }, p.files, message) : { name: clamp(p.newThreadName, 100), message },
        });
        // forum post: the starter message id equals the thread id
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
    const { body } = await RestAPI.post({ url: Constants.Endpoints.MESSAGES(channelId), body: withFiles(json, p.files) });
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
                if (cp.webhook) webhookTokens.delete(cp.webhook.id);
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
            if (!cp.webhook) return;
            const wh = { id: cp.webhook.id, token: await getWebhookToken(run, cp.webhook.id) };
            const json: any = { content: built.chunks[0], allowed_mentions: { parse: [] }, embeds: built.embeds };
            const query: Record<string, any> = {};
            if (threadId) query.thread_id = threadId;
            return webhookCall(run, "PATCH", wh, query, json, [], targetMsgId);
        }
        const channelId = threadId ?? cp.targetId;
        return RestAPI.patch({
            url: Constants.Endpoints.MESSAGE(channelId, targetMsgId),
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
                const wh = { id: cp.webhook.id, token: await getWebhookToken(run, cp.webhook.id) };
                return await webhookCall(run, "DELETE", wh, query, null, [], targetMsgId);
            } catch (e: any) {
                if (e?.status !== 404 && e?.status !== 401 && e?.status !== 403) throw e;
                // created by a webhook that no longer exists - fall back to a normal delete
            }
        }
        return RestAPI.del({ url: Constants.Endpoints.MESSAGE(threadId ?? cp.targetId, targetMsgId) });
    });
}

export async function sendBuilt(
    run: Run,
    cp: ChannelProgress,
    built: Built,
    target: { threadId?: string; newThreadName?: string; },
    checkpoint?: { resume?: Delivery; record(delivery: Delivery): Promise<void>; }
): Promise<{ firstId: string; threadId?: string; }> {
    const groups = groupFiles(built.files, run.opts.maxUploadBytes);
    const { mode } = run.opts;
    const { chunks } = built;
    const parts = chunks.length + Math.max(0, groups.length - 1);
    const resume = checkpoint?.resume;
    if (resume && (resume.parts !== parts || resume.mode !== mode)) {
        throw new Error("This message is partly posted. Restore the previous copy settings before resuming it.");
    }
    let threadId = resume?.threadId ?? target.threadId;
    let newName = resume ? undefined : target.newThreadName;
    let firstId = resume?.firstId ?? "";

    for (let i = resume?.next ?? 0; i < parts; i++) {
        const lastChunk = i === chunks.length - 1;
        const res = await postOnce(run, cp, built, {
            content: chunks[i] ?? "",
            embeds: lastChunk ? built.embeds : [],
            files: i >= chunks.length - 1 ? groups[i - chunks.length + 1] ?? [] : [],
            replyTo: i === 0 ? built.replyTo : undefined,
            threadId,
            newThreadName: newName,
        });
        if (!firstId) firstId = res.id;
        if (newName) {
            threadId = res.channelId;
            newName = undefined;
        }
        if (i + 1 < parts) {
            await checkpoint?.record({ next: i + 1, parts, mode, firstId, threadId });
            await wait(run.opts.delayMs, run.signal);
        }
    }

    return { firstId, threadId };
}

/* ------------------------------------------------------------------ */
/* Fetching, streams, threads, pins                                    */
/* ------------------------------------------------------------------ */

async function fetchPage(run: Run, channelId: string, after: string | null): Promise<any[]> {
    const { body } = await withRetry(run, "fetch", () => RestAPI.get({
        url: Constants.Endpoints.MESSAGES(channelId),
        query: { limit: 100, after: after ?? "0" },
        retries: 2,
    }));
    if (!Array.isArray(body)) throw new Error("Discord returned an invalid message history page.");
    return body.sort((a, b) => cmpId(a.id, b.id));
}

/** Copies every message of one source channel/thread, resuming after state.lastId. Returns false when unreadable. */
export async function cloneStream(run: Run, cp: ChannelProgress, map: MsgMap, s: Stream): Promise<boolean> {
    let sinceSave = 0;

    for (; ;) {
        throwIfAborted(run.signal);
        let page: any[];
        try {
            page = await (s.fetchPage ? s.fetchPage(s.state.lastId) : fetchPage(run, s.srcId, s.state.lastId));
        } catch (e: any) {
            if (isCancel(e)) throw e;
            if (e?.status === 403 || e?.status === 404) {
                run.log(`Skipped ${s.label}: no access (${e.status}).`, "warning");
                run.stats.failed++;
                return false;
            }
            throw e;
        }
        if (!page.length) {
            if (s.state.pending) throw new Error("The partially posted message is no longer available in the source.");
            return true;
        }
        const before = s.state.lastId;

        for (const m of page) {
            throwIfAborted(run.signal);
            if (s.state.lastId && cmpId(m.id, s.state.lastId) <= 0) continue;
            let sent = false;
            try {
                const { pending } = s.state;
                if (pending && pending.sourceId !== m.id) throw new Error("The partially posted message is no longer available in the source.");
                const dest = s.getThreadId() ?? cp.targetId;
                const built = await buildMessage(run, map, dest, m);
                if (!built) {
                    if (pending) throw new Error("The partially posted message has no remaining content. Check the copy settings.");
                    run.stats.skipped++;
                } else {
                    const threadId = s.getThreadId();
                    const creating = !threadId && !!s.newThreadName;
                    const res = await sendBuilt(run, cp, built, {
                        threadId,
                        newThreadName: creating ? s.newThreadName : undefined,
                    }, {
                        resume: pending,
                        async record(delivery) {
                            s.state.pending = { ...delivery, sourceId: m.id };
                            if (creating && delivery.threadId) s.setThreadId(delivery.threadId);
                            await saveProgress(run);
                        },
                    });
                    map.set(m.id, res.firstId);
                    s.state.pending = undefined;
                    if (creating && res.threadId) s.setThreadId(res.threadId);
                    s.state.sent++;
                    run.stats.sent++;
                    sent = true;
                    if (s.state.sent % 500 === 0) run.log(`${s.label}: ${s.state.sent.toLocaleString()} copied.`);
                }
            } catch (e) {
                if (isCancel(e)) throw e;
                throw new Error(`Message ${m.id} failed. Fix the error and resume to retry it: ${errMsg(e)}`);
            }
            s.state.lastId = m.id;

            if (++sinceSave % 20 === 0) {
                await map.flush();
                await saveProgress(run);
                run.status(s.rootId, statusText(cp));
            }
            if (sent) await wait(run.opts.delayMs, run.signal);
        }

        if (s.state.lastId === before) throw new Error(`Discord did not advance the message history for ${s.label}.`);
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
                const { body } = await withRetry(run, "fetch", () => RestAPI.get({ url: `${Constants.Endpoints.GUILD(run.srcGuildId)}/threads/active` }));
                return body.threads;
            } catch (error) {
                if (isCancel(error)) throw error;
                run.log(`Couldn't list active threads from Discord: ${errMsg(error)}`, "warning");
                return [];
            }
        })();
    }
    return run.activeThreads;
}

export async function listThreads(run: Run, parentId: string): Promise<any[]> {
    const found = new Map<string, any>();
    for (const t of await getActiveThreads(run)) if (t.parent_id === parentId) found.set(t.id, t);

    try {
        const cached = ChannelStore.getAllThreadsForParent(parentId).filter(canRead);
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
                url: Constants.Endpoints.ALL_ARCHIVED_THREADS(parentId, "public"),
                query: before ? { limit: 100, before } : { limit: 100 },
            })));
        } catch (e) {
            if (isCancel(e)) throw e;
            run.log(`Could not list archived threads: ${errMsg(e)}`, "warning");
            break;
        }
        const threads: any[] = body?.threads ?? [];
        for (const t of threads) found.set(t.id, t);
        if (!body?.has_more || !threads.length) break;
        const next = threads[threads.length - 1]?.thread_metadata?.archive_timestamp;
        if (!next || next === before) break;
        before = next;
    }

    return [...found.values()]
        .filter(t => t.type == null || t.type === 10 || t.type === 11)
        .sort((a, b) => cmpId(a.id, b.id));
}

export async function cloneThreads(run: Run, cp: ChannelProgress, map: MsgMap, row: { id: string; name: string; type: number; }) {
    const threads = await listThreads(run, row.id);
    if (!threads.length) return;
    run.log(`${threads.length} threads or posts in #${row.name}.`);
    const forum = row.type === 15 || row.type === 16;

    for (const th of threads) {
        throwIfAborted(run.signal);
        let tp = cp.threads[th.id];
        if (!tp) {
            tp = { lastId: null, sent: 0, done: false };
            cp.threads[th.id] = tp;
        }
        const thread = tp;
        const wasDone = thread.done;
        thread.done = false;
        try {
            if (wasDone && thread.targetId && th.thread_metadata?.archived) {
                if (cmpId(ReadStateStore.lastMessageId(th.id) ?? th.last_message_id ?? "0", thread.lastId ?? "0") <= 0) {
                    thread.done = true;
                    continue;
                }
                await RestAPI.patch({ url: Constants.Endpoints.CHANNEL(thread.targetId), body: { archived: false } });
            }
            if (!forum && !thread.targetId) {
                const { body } = await withRetry(run, "thread", () => RestAPI.post({
                    url: Constants.Endpoints.CHANNEL_THREADS(cp.targetId),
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
            if (thread.targetId && run.opts.pins && !thread.pinsDone) {
                thread.pinsDone = await copyPins(run, map, th.id, thread.targetId);
            }
            if (thread.targetId && th.thread_metadata?.archived) {
                try {
                    await RestAPI.patch({
                        url: Constants.Endpoints.CHANNEL(thread.targetId),
                        body: { archived: true, locked: !!th.thread_metadata?.locked },
                    });
                } catch (error) {
                    run.log(`Could not restore the archive state for ${th.name}: ${errMsg(error)}`, "warning");
                }
            }
            thread.done = true;
            await saveProgress(run);
        } catch (e) {
            if (isCancel(e)) throw e;
            run.stats.failed++;
            run.log(`Thread “${th.name}”: ${errMsg(e)}`, "error");
        }
    }
}

async function fetchPins(run: Run, channelId: string): Promise<string[]> {
    const ids: string[] = [];
    let before: string | undefined;
    for (;;) {
        const { body } = await withRetry(run, "fetch", () => RestAPI.get({ url: Constants.Endpoints.PINS(channelId), query: { limit: 50, before } }));
        if (Array.isArray(body)) return body.map(message => message.id).reverse();
        const { items }: { items: Array<{ message: { id: string; }; pinned_at: string; }>; } = body;
        ids.push(...items.map(item => item.message.id));
        const next = items.at(-1)?.pinned_at;
        if (!body.has_more || !next || next === before) return ids.reverse();
        before = next;
    }
}

async function copyPins(run: Run, map: MsgMap, srcChannelId: string, destChannelId: string) {
    try {
        return await copyPinsList(run, map, await fetchPins(run, srcChannelId), destChannelId);
    } catch (e) {
        if (isCancel(e)) throw e;
        run.log(`Could not load pins: ${errMsg(e)}`, "warning");
        return false;
    }
}

const mirrorWantsPair = (src: string, tgt: string) =>
    !!settings.store.liveMirror && getMirrorPairs().some(p => p.src === src && p.tgt === tgt);

async function cloneChannel(run: Run, row: { id: string; name: string; type: number; targetId: string | null; }) {
    let cp = run.progress.channels[row.id];
    if (!cp || cp.targetId !== row.targetId) {
        if (!row.targetId) return;
        if (cp) {
            if (cp.webhook) await removeWebhook(cp);
            await dsDel(scopedMapKey(run.srcGuildId, run.tgtGuildId, row.id, cp.targetId));
        }
        cp = { targetId: row.targetId, lastId: null, sent: 0, done: false, threads: {}, scopedMap: true };
        run.progress.channels[row.id] = cp;
    }
    const map = await openMessageMap(run, cp, row.id);
    const forumLike = row.type === 15 || row.type === 16;

    try {
        if (!forumLike) {
            cp.done = false;
            const ok = await cloneStream(run, cp, map, {
                srcId: row.id,
                rootId: row.id,
                label: `#${row.name}`,
                state: cp,
                getThreadId: () => undefined,
                setThreadId: () => { },
            });
            if (!ok) {
                run.status(row.id, "No access");
                return;
            }
        }
        cp.done = true;
        await saveProgress(run);

        if (run.opts.pins && !forumLike && !cp.pinsDone) {
            cp.pinsDone = await copyPins(run, map, row.id, cp.targetId);
            await saveProgress(run);
        }
        if (run.opts.threads && [0, 5, 15, 16].includes(row.type)) {
            await cloneThreads(run, cp, map, row);
            await saveProgress(run);
        }

        run.status(row.id, statusText(cp));
        run.log(`#${row.name}: ${totalCopied(cp).toLocaleString()} messages copied.`, "success");

        if (cp.webhook && run.opts.deleteWebhooks && !mirrorWantsPair(run.srcGuildId, run.tgtGuildId)) {
            await removeWebhook(cp);
            await saveProgress(run);
        }
    } finally {
        await map.flush();
        await saveProgress(run);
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
    log: Report,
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

async function executeClone(cfg: RunConfig, signal: AbortSignal, log: Report, status: (id: string, t: string) => void): Promise<Stats> {
    if (!cfg.tgtGuildId || cfg.srcGuildId === cfg.tgtGuildId) throw new Error("Choose a different destination server.");
    const progress = await loadProgress(cfg.srcGuildId, cfg.tgtGuildId);
    const run = makeRun(cfg.srcGuildId, cfg.tgtGuildId, progress, signal, log, status);
    if (run.opts.mode === "webhook" && !nativeAvailable) throw new Error("Choose Plain mode on this client to clone messages.");
    for (const r of cfg.rows) if (r.targetId) run.channels.set(r.id, r.targetId);

    const srcName = GuildStore.getGuild(cfg.srcGuildId)?.name ?? cfg.srcGuildId;
    const tgtName = GuildStore.getGuild(cfg.tgtGuildId)?.name ?? cfg.tgtGuildId;
    log(`Copying from ${srcName} to ${tgtName} (${run.opts.mode}, ${run.opts.delayMs}ms between messages).`);

    const todo = cfg.rows.filter(r => r.include && r.targetId);
    log(`${todo.length} channels selected.`);

    try {
        let i = 0;
        for (const row of todo) {
            throwIfAborted(signal);
            i++;
            log(`[${i}/${todo.length}] #${row.name}`);
            try {
                const source = ChannelStore.getChannel(row.id);
                const target = row.targetId ? ChannelStore.getChannel(row.targetId) : undefined;
                if (!source || source.guild_id !== cfg.srcGuildId || !canRead(source)) throw new Error("The source channel is no longer readable.");
                if (!target || target.guild_id !== cfg.tgtGuildId || !SOURCE_TYPES.has(source.type) || !channelsCompatible(source.type, target.type) || !canWrite(target, run.opts.mode)) {
                    throw new Error("The destination channel is missing, incompatible or not writable in this mode.");
                }
                if (!run.opts.threads && (source.type === 15 || source.type === 16)) throw new Error("Enable threads to copy posts from this channel.");
                await cloneChannel(run, row);
            } catch (e) {
                if (isCancel(e)) throw e;
                run.stats.failed++;
                log(`#${row.name}: ${errMsg(e)}`, "error");
            }
        }
    } finally {
        await saveProgress(run);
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
    let complete = true;
    for (const id of ids) {
        const t = map.get(id);
        if (!t) continue;
        try {
            await withRetry(run, "pin a message", () => RestAPI.put({ url: Constants.Endpoints.PIN(destChannelId, t) }));
            pinned++;
            await wait(1000, run.signal);
        } catch (e) {
            if (isCancel(e)) throw e;
            complete = false;
            run.log(`Couldn't pin a message: ${errMsg(e)}`, "warning");
        }
    }
    if (pinned) run.log(`Pinned ${pinned} ${pinned === 1 ? "message" : "messages"}.`);
    return complete;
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
    if (!item.targetId || !imp.messages.length) return;
    const parent = ChannelStore.getChannel(item.targetId);
    const compatible = item.kind === "thread" ? IMPORT_PARENT_TYPES : IMPORT_TEXT_TYPES;
    if (!parent || parent.guild_id !== run.tgtGuildId || !compatible.has(parent.type) || !canWrite(parent, run.opts.mode)) {
        throw new Error("The destination channel is missing, incompatible or not writable in this mode.");
    }
    const live = real.channels[item.key];
    let seed: string | undefined;
    let cp = run.progress.channels[item.key];
    if (!cp || cp.targetId !== item.targetId) {
        if (cp) {
            if (cp.webhook && cp.webhook.id !== live?.webhook?.id) await removeWebhook(cp);
            await dsDel(scopedMapKey(run.progressSrc ?? run.srcGuildId, run.tgtGuildId, item.key, cp.targetId));
        }
        cp = { targetId: item.targetId, lastId: null, sent: 0, done: false, threads: {}, scopedMap: true };
        run.progress.channels[item.key] = cp;
        if (item.kind === "channel") {
            // The same channel may already have been cloned live / from the server: continue after that point
            if (live && live.targetId === item.targetId && live.lastId) {
                cp.lastId = live.lastId;
                seed = live.scopedMap ? scopedMapKey(run.srcGuildId, run.tgtGuildId, item.key, item.targetId) : legacyMapKey(run.tgtGuildId, item.key);
                run.log("Continuing after the last message already cloned from the source server.");
            }
        }
    }
    const map = await openMessageMap(run, cp, item.key, seed);
    const forumLike = parent.type === 15 || parent.type === 16;
    const fetchPageFn = pageSource(imp.messages);

    try {
        cp.done = false;
        if (item.kind === "thread") {
            let tp = cp.threads.self;
            if (!tp) {
                tp = { lastId: null, sent: 0, done: false };
                cp.threads.self = tp;
                for (const [id, rc] of Object.entries(real.channels)) {
                    const rt = rc.threads[item.key];
                    if (rt && rc.targetId === item.targetId) {
                        tp.targetId = rt.targetId;
                        tp.lastId = rt.lastId;
                        if (rc.scopedMap) await map.load(scopedMapKey(run.srcGuildId, run.tgtGuildId, id, rc.targetId));
                        else await map.load(legacyMapKey(run.tgtGuildId, id));
                        break;
                    }
                }
            }
            const thread = tp;
            thread.done = false;
            if (!forumLike && !thread.targetId) {
                const { body } = await withRetry(run, "thread", () => RestAPI.post({
                    url: Constants.Endpoints.CHANNEL_THREADS(cp.targetId),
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
            if (thread.targetId && run.opts.pins && !thread.pinsDone && imp.pinnedIds.length) {
                thread.pinsDone = await copyPinsList(run, map, imp.pinnedIds, thread.targetId);
            }
            thread.done = true;
            cp.done = true;
        } else {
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
                cp.pinsDone = await copyPinsList(run, map, imp.pinnedIds, cp.targetId);
            }
        }
        await saveProgress(run);
        run.status(item.key, statusText(cp));
        run.log(`${item.name}: ${totalCopied(cp).toLocaleString()} messages imported.`, "success");

        if (cp.webhook && run.opts.deleteWebhooks) {
            if (cp.webhook.id === live?.webhook?.id) cp.webhook = undefined;
            else await removeWebhook(cp);
            await saveProgress(run);
        }
    } finally {
        await map.flush();
        await saveProgress(run);
    }
}

async function executeImport(cfg: ImportConfig, signal: AbortSignal, log: Report, status: (id: string, t: string) => void): Promise<Stats> {
    const progressSrc = `import:${cfg.guildId}`;
    const progress = await loadProgress(progressSrc, cfg.tgtGuildId);
    const real = await loadProgress(cfg.guildId, cfg.tgtGuildId);
    const run = makeRun(cfg.guildId, cfg.tgtGuildId, progress, signal, log, status);
    if (run.opts.mode === "webhook" && !nativeAvailable) throw new Error("Choose Plain mode on this client to import messages.");
    run.progressSrc = progressSrc;
    run.roles = new Map();
    run.channels = new Map();
    for (const it of cfg.items) if (it.targetId && it.kind === "channel") run.channels.set(it.key, it.targetId);

    const tgtName = GuildStore.getGuild(cfg.tgtGuildId)?.name ?? cfg.tgtGuildId;
    log(`Importing into ${tgtName} (${run.opts.mode}, ${run.opts.delayMs}ms between messages).`);
    // channels first, threads after (a thread needs its parent channel to exist - it does, but keeps the log tidy)
    const todo = [...cfg.items.filter(i => i.include && i.targetId && i.kind === "channel"), ...cfg.items.filter(i => i.include && i.targetId && i.kind === "thread")];
    log(`${todo.length} exports selected.`);

    try {
        let i = 0;
        for (const item of todo) {
            throwIfAborted(signal);
            i++;
            log(`[${i}/${todo.length}] ${item.kind === "thread" ? "thread " : "#"}${item.name}`);
            const imp = getImported(item.key);
            if (!imp) {
                log("Export data is no longer loaded. Select the files again.", "error");
                run.stats.failed++;
                continue;
            }
            try {
                await importChannel(run, item, imp, real);
            } catch (e) {
                if (isCancel(e)) throw e;
                run.stats.failed++;
                log(`${item.name}: ${errMsg(e)}`, "error");
            }
        }
    } finally {
        await saveProgress(run);
    }
    return run.stats;
}

/* ------------------------------------------------------------------ */
/* Runner (survives closing the modal)                                 */
/* ------------------------------------------------------------------ */

class Runner {
    running = false;
    resetting = false;
    scope: string | null = null;
    /** live clone is allowed to forward messages in THIS client (needs startup confirmation) */
    liveActive = false;
    log: LogEntry[] = [];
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

    private addLog: Report = (text, level = "info") => {
        this.log.push({ id: (this.log.at(-1)?.id ?? 0) + 1, text, level });
        if (this.log.length > 600) this.log.splice(0, this.log.length - 500);
        this.notify();
    };

    get busy() { return this.running || this.resetting; }

    stop() {
        this.ctrl?.abort();
    }

    start(cfg: RunConfig) {
        return this.exec(progressKey(cfg.srcGuildId, cfg.tgtGuildId), (sig, log, st) => executeClone(cfg, sig, log, st));
    }

    startImport(cfg: ImportConfig) {
        return this.exec(progressKey(`import:${cfg.guildId}`, cfg.tgtGuildId), (sig, log, st) => executeImport(cfg, sig, log, st));
    }

    async reset(src: string, tgt: string, files?: ReadonlySet<string>) {
        if (this.busy) throw new Error("Wait for the current job to finish before resetting progress.");
        this.resetting = true;
        this.notify();
        try {
            await mirrorChain;
            await resetProgress(src, tgt, files);
            if (this.scope === progressKey(src, tgt)) {
                this.status = {};
                this.log = [];
            }
        } finally {
            this.resetting = false;
            this.notify();
            drainDeferred();
        }
    }

    sync(pairs: Array<{ src: string; tgt: string; }>) {
        return this.exec(null, async (signal, log, status) => {
            const total: Stats = { sent: 0, skipped: 0, failed: 0, files: 0 };
            for (const pair of pairs) {
                throwIfAborted(signal);
                if (!this.liveActive || !mirrorWantsPair(pair.src, pair.tgt)) continue;
                const cfg = await buildSyncConfig(pair);
                if (cfg.rows.length) {
                    const stats = await executeClone(cfg, signal, log, status);
                    total.sent += stats.sent;
                    total.skipped += stats.skipped;
                    total.failed += stats.failed;
                    total.files += stats.files;
                }
            }
            return total;
        });
    }

    private async exec(scope: string | null, job: (signal: AbortSignal, log: Report, status: (id: string, t: string) => void) => Promise<Stats>) {
        if (this.busy) return;
        this.running = true;
        this.scope = scope;
        this.log = [];
        this.status = {};
        this.ctrl = new AbortController();
        const { signal } = this.ctrl;
        this.notify();
        try {
            await mirrorChain;
            throwIfAborted(signal);
            const st = await job(signal, this.addLog, (id, t) => {
                this.status[id] = t;
                this.notify();
            });
            this.addLog(`Finished: ${st.sent.toLocaleString()} sent, ${st.skipped.toLocaleString()} skipped (empty or system), ${st.failed} failed, ${st.files.toLocaleString()} files re-uploaded.`, st.failed ? "warning" : "success");
            Toasts.show({
                message: `ServerToolkit: finished (${st.sent} messages${st.failed ? `, ${st.failed} failed` : ""})`,
                type: st.failed ? Toasts.Type.MESSAGE : Toasts.Type.SUCCESS,
                id: Toasts.genId(),
            });
        } catch (e) {
            if (isCancel(e)) {
                this.addLog("Stopped. Resume to continue from the saved progress.", "warning");
            } else {
                this.addLog(`Failed: ${errMsg(e)}`, "error");
                Toasts.show({ message: `ServerToolkit: ${errMsg(e)}`, type: Toasts.Type.FAILURE, id: Toasts.genId() });
            }
        } finally {
            this.running = false;
            this.ctrl = null;
            this.notify();
        }
        drainDeferred();
    }
}

export const runner = new Runner();

/* ------------------------------------------------------------------ */
/* Live clone                                                          */
/* ------------------------------------------------------------------ */

type MirrorKind = "create" | "update" | "delete";
export interface MirrorPayload {
    channelId?: string;
    guildId?: string;
    id?: string;
    optimistic?: boolean;
    message?: { id: string; channel_id?: string; guild_id?: string; author?: unknown; content?: string; edited_timestamp?: string | null; };
}
interface MirrorEvent { kind: MirrorKind; guildId: string; targetId: string; channelId: string; payload: MirrorPayload; }

let deferred: MirrorEvent[] = [];
let mirrorChain: Promise<void> = Promise.resolve();
let mirrorGeneration = 0;
let mirrorController = new AbortController();

function enqueue(ev: MirrorEvent) {
    const owner = mirrorGeneration;
    mirrorChain = mirrorChain
        .then(() => processMirror(ev, owner))
        .catch(e => { if (!isCancel(e)) logger.error(`Live clone failed: ${errMsg(e)}`); });
}

function drainDeferred() {
    if (runner.busy || !runner.liveActive || !deferred.length) return;
    const evs = deferred;
    deferred = [];
    for (const ev of evs) enqueue(ev);
}

export function queueMirrorEvent(kind: MirrorKind, payload: MirrorPayload) {
    if (!settings.store.liveMirror || !runner.liveActive) return;
    const pairs = getMirrorPairs();
    if (!pairs.length) return;
    const channelId = payload.channelId ?? payload.message?.channel_id;
    if (!channelId) return;
    const guildId = payload.message?.guild_id ?? payload.guildId ?? ChannelStore.getChannel(channelId)?.guild_id;
    const pair = pairs.find(p => p.src === guildId);
    if (!guildId || !pair) return;
    if (kind === "create" && (payload.optimistic || !payload.message)) return;
    if (kind === "update" && !payload.message) return;
    const event = { kind, channelId, guildId, targetId: pair.tgt, payload };
    if (runner.busy) {
        // a clone/import is running: handle it right afterwards (lastId guards against duplicates)
        if (deferred.length < 5000) deferred.push(event);
        return;
    }
    enqueue(event);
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
    const { kind, guildId, targetId, channelId, payload } = ev;
    const pair = getMirrorPairs().find(p => p.src === guildId && p.tgt === targetId);
    if (!pair || runner.busy) {
        // a manual run started in between - retry once it is over
        if (pair && deferred.length < 5000) deferred.push(ev);
        return;
    }

    const progress = await loadProgress(pair.src, pair.tgt);
    if (!active() || !mirrorWantsPair(pair.src, pair.tgt)) return;
    const loc = locateChannel(progress, channelId);
    if (!loc) return;
    const { rootId, cp, tp, threadTarget } = loc;

    const run = makeRun(pair.src, pair.tgt, progress, mirrorController.signal, s => logger.info(s), () => { });
    const source = ChannelStore.getChannel(channelId);
    const target = ChannelStore.getChannel(cp.targetId);
    if (!source || source.guild_id !== pair.src || !target || target.guild_id !== pair.tgt || !canRead(source) || !canWrite(target, run.opts.mode)) return;
    if (run.opts.mode === "webhook" && !nativeAvailable) return;
    const map = await openMessageMap(run, cp, rootId);
    if (!active() || !mirrorWantsPair(pair.src, pair.tgt)) return;
    const state = tp ?? cp;
    const dest = threadTarget ?? cp.targetId;
    const { message } = payload;

    if (kind === "create") {
        if (!message) return;
        if (cmpId(message.id, state.lastId ?? "0") <= 0) return; // already copied
        try {
            const built = await buildMessage(run, map, dest, message);
            if (built) {
                const res = await sendBuilt(run, cp, built, { threadId: threadTarget }, {
                    async record(delivery) {
                        state.pending = { ...delivery, sourceId: message.id };
                        await saveProgress(run);
                    },
                });
                map.set(message.id, res.firstId);
                await map.flush();
                state.pending = undefined;
                state.sent++;
            }
            state.lastId = message.id;
            await saveProgress(run);
        } catch (error) {
            if (state.pending || !isCancel(error)) {
                state.done = false;
                await saveProgress(run);
            }
            throw error;
        }
    } else if (kind === "update") {
        if (!settings.store.mirrorEdits) return;
        if (message?.content === undefined) return;
        const targetMsg = map.get(message.id);
        if (!targetMsg) return;
        const cached = MessageStore.getMessage(channelId, message.id);
        if (!message.author && !cached?.author) return;
        const edited = { ...cached, ...message, timestamp: cached?.timestamp?.toISOString(), author: message.author ?? cached?.author };
        const built = await buildMessage(run, map, dest, edited, { noFiles: true });
        if (!built || built.chunks.length !== 1) return;
        try {
            await editCloneMessage(run, cp, built, targetMsg, threadTarget);
        } catch (e) {
            if (!isCancel(e)) logger.warn(`Could not mirror an edit: ${errMsg(e)}`);
        }
    } else if (kind === "delete") {
        if (!settings.store.mirrorDeletes) return;
        const targetMsg = payload.id && map.get(payload.id);
        if (!targetMsg) return;
        try {
            await deleteCloneMessage(run, cp, targetMsg, threadTarget);
        } catch (e) {
            if (!isCancel(e)) logger.warn(`Could not mirror a deletion: ${errMsg(e)}`);
        }
    }
}

export async function countPending(pair: { src: string; tgt: string; }): Promise<{ channels: number; names: string[]; }> {
    const progress = await loadProgress(pair.src, pair.tgt);
    const names: string[] = [];
    for (const [id, cp] of Object.entries(progress.channels)) {
        if (!cp.done) continue;
        const channel = ChannelStore.getChannel(id);
        if (channel && channel.type !== 15 && channel.type !== 16 && cmpId(ReadStateStore.lastMessageId(id) ?? "0", cp.lastId ?? "0") > 0) names.push(channel.name);
        for (const [threadId, thread] of Object.entries(cp.threads)) {
            if (thread.done && cmpId(ReadStateStore.lastMessageId(threadId) ?? "0", thread.lastId ?? "0") > 0) {
                names.push(ChannelStore.getChannel(threadId)?.name ?? threadId);
            }
        }
    }
    return { channels: names.length, names };
}

export async function buildSyncConfig(pair: { src: string; tgt: string; }): Promise<RunConfig> {
    const progress = await loadProgress(pair.src, pair.tgt);
    const rows = Object.entries(progress.channels)
        .filter(([, cp]) => cp.done)
        .map(([id, cp]) => {
            const ch = ChannelStore.getChannel(id);
            return { id, name: String(ch?.name ?? id), type: Number(ch?.type ?? 0), targetId: cp.targetId, include: true };
        });
    return { srcGuildId: pair.src, tgtGuildId: pair.tgt, rows };
}
