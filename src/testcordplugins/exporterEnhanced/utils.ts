/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ChannelInfo } from "./types";

export const DISCORD_EPOCH = 1420070400000n;

export class AbortExportError extends Error {
    constructor() { super("Export cancelled"); this.name = "AbortExportError"; }
}

/* ───────────── snowflakes ───────────── */

export function snowflakeToMs(id: string): number {
    try {
        return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
    } catch {
        return 0;
    }
}

export function msToSnowflake(ms: number): string {
    const v = BigInt(Math.max(0, Math.floor(ms))) - DISCORD_EPOCH;
    return (v < 0n ? 0n : v << 22n).toString();
}

/** Snowflakes are monotonically increasing; comparing by (length, lexical) avoids BigInt/Date work. */
export function compareSnowflakes(a: string, b: string): number {
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
}

/* ───────────── escaping ───────────── */

const HTML_ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, c => HTML_ESC[c]);

const XML_BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const XML_ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
export const escapeXml = (s: unknown): string => String(s ?? "").replace(XML_BAD, "").replace(/[&<>"']/g, c => XML_ESC[c]);

export const escapeCsv = (v: unknown): string => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Only http(s)/mailto and our own relative asset paths may end up in href/src. */
export function safeUrl(url: string | null | undefined): string {
    if (!url) return "";
    const u = String(url).trim();
    if (/^(https?:|mailto:)/i.test(u)) return escapeHtml(u);
    if (/^(media|avatars|emojis|embeds)\//.test(u)) return escapeHtml(u);
    return "";
}

/* ───────────── formatting ───────────── */

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function formatSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** yyyy-mm-dd hh:mm(:ss) in local time. Used by the plain text formats. */
export function formatStamp(iso: string | null | undefined, use24h: boolean, withSeconds = false): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    let h = d.getHours();
    const mm = pad(d.getMinutes());
    const ss = withSeconds ? `:${pad(d.getSeconds())}` : "";
    if (use24h) return `${date} ${pad(h)}:${mm}${ss}`;
    const suffix = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${date} ${h}:${mm}${ss} ${suffix}`;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
export function intl(key: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    let f = fmtCache.get(key);
    if (!f) {
        try { f = new Intl.DateTimeFormat(undefined, opts); } catch { f = new Intl.DateTimeFormat("en-GB", opts); }
        fmtCache.set(key, f);
    }
    return f;
}

export const formatLongDate = (d: Date) => intl("long", { dateStyle: "long" }).format(d);
export const formatShortTime = (d: Date, use24h: boolean) => intl(`t${use24h}`, { hour: "2-digit", minute: "2-digit", hour12: !use24h }).format(d);
export const formatMediumDateTime = (d: Date, use24h: boolean) => intl(`m${use24h}`, { dateStyle: "medium", timeStyle: "short", hour12: !use24h } as Intl.DateTimeFormatOptions).format(d);

/** Start of the given YYYY-MM-DD in local time, or null. */
export function parseLocalDay(day: string, endOfDay = false): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
    if (!m) return null;
    const d = endOfDay
        ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999)
        : new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0);
    const t = d.getTime();
    return Number.isNaN(t) ? null : t;
}

export function toDayString(d: Date): string {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ───────────── files / names ───────────── */

export function sanitizeFilename(name: string, max = 120): string {

    const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").trim();
    return cleaned.slice(0, max) || "export";
}

export function uniqueName(name: string, used: Set<string>): string {
    if (!used.has(name.toLowerCase())) { used.add(name.toLowerCase()); return name; }
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let i = 2; ; i++) {
        const candidate = `${base} (${i})${ext}`;
        if (!used.has(candidate.toLowerCase())) { used.add(candidate.toLowerCase()); return candidate; }
    }
}

export function applyFilenameTemplate(template: string, ch: ChannelInfo, date: string, after: string, before: string): string {
    const map: Record<string, string> = {
        guild: ch.guildName,
        category: ch.categoryName,
        channel: ch.name,
        id: ch.id,
        date,
        after: after || "start",
        before: before || "now",
    };
    let out = (template || "{guild} - {channel} [{id}]").replace(/\{(\w+)\}/g, (_, k) => map[k] ?? "");
    // collapse separators left behind by empty tokens ("A -  - B")
    out = out.replace(/(\s*-\s*){2,}/g, " - ").replace(/^\s*-\s*|\s*-\s*$/g, "").replace(/\[\s*\]/g, "");
    return sanitizeFilename(out);
}

export function fnv1a(str: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
}

export function extFromUrl(url: string, fallback = "bin"): string {
    try {
        const p = new URL(url).pathname;
        const m = /\.([a-z0-9]{2,5})$/i.exec(p);
        return m ? m[1].toLowerCase() : fallback;
    } catch {
        return fallback;
    }
}

/* ───────────── async helpers ───────────── */

export function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw new AbortExportError();
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new AbortExportError());
        const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
        const onAbort = () => { clearTimeout(t); reject(new AbortExportError()); };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

let yieldChannel: MessageChannel | null = null;
const yieldQueue: Array<() => void> = [];

/**
 * Gives the renderer a turn without the >=1s timer clamping browsers apply to
 * background windows (a long export is very often left running in the background).
 */
export function yieldToUi(): Promise<void> {
    if (!yieldChannel) {
        yieldChannel = new MessageChannel();
        yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
    }
    return new Promise<void>(resolve => {
        yieldQueue.push(resolve);
        yieldChannel!.port2.postMessage(0);
    });
}

export async function runPool<T>(items: T[], limit: number, worker: (item: T, index: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
    let next = 0;
    const errors: unknown[] = [];
    const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
        while (next < items.length) {
            throwIfAborted(signal);
            const i = next++;
            try {
                await worker(items[i], i);
            } catch (e) {
                if (e instanceof AbortExportError) throw e;
                errors.push(e);
            }
        }
    });
    await Promise.all(lanes);
    if (errors.length) throw errors[0];
}

export const MIME: Record<string, string> = {
    html: "text/html", txt: "text/plain", md: "text/markdown", json: "application/json",
    jsonl: "application/x-ndjson", csv: "text/csv", xml: "application/xml", yaml: "text/yaml",
    bbcode: "text/plain", whatsapp: "text/plain", zip: "application/zip",
};

export const EXT: Record<string, string> = {
    html: "html", txt: "txt", md: "md", json: "json", jsonl: "jsonl", csv: "csv", xml: "xml", yaml: "yaml", bbcode: "txt", whatsapp: "txt",
};
