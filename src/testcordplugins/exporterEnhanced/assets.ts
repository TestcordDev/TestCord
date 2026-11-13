/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

import type { AssetResolver, ChannelInfo, ExMessage, ExportOptions } from "./types";
import { AbortExportError, extFromUrl, fnv1a, runPool, sanitizeFilename, throwIfAborted, yieldToUi } from "./utils";

export interface AssetItem { url: string; folder: "media" | "avatars" | "emojis" | "embeds"; name?: string; }

const EMOJI_RE = /<(a?):\w{2,32}:(\d{15,25})>/g;

/** Everything in `messages` that the user asked to have bundled. */
export function collectAssets(messages: ExMessage[], channel: ChannelInfo, o: ExportOptions): AssetItem[] {
    const seen = new Set<string>();
    const out: AssetItem[] = [];
    const add = (url: string | null | undefined, folder: AssetItem["folder"], name?: string) => {
        if (!url || !/^https?:/i.test(url) || seen.has(url)) return;
        seen.add(url);
        out.push({ url, folder, name });
    };

    if (o.mediaAvatars && o.includeAvatars) add(channel.guildIconUrl, "avatars");

    for (const m of messages) {
        if (o.mediaAvatars && o.includeAvatars) {
            add(m.author.avatarUrl, "avatars");
            add(m.replyPreview?.authorAvatarUrl, "avatars");
        }
        if (o.mediaAttachments) {
            for (const a of m.attachments) add(a.url, "media", a.filename);
            for (const a of m.forwarded?.attachments ?? []) add(a.url, "media", a.filename);
            for (const s of m.stickers) add(s.url, "media", `${s.name}.${s.formatType === 4 ? "gif" : "png"}`);
        }
        if (o.mediaEmojis) {
            for (const x of m.content.matchAll(EMOJI_RE)) add(`https://cdn.discordapp.com/emojis/${x[2]}.${x[1] === "a" ? "gif" : "webp"}?size=64&quality=lossless`, "emojis");
            for (const r of m.reactions) add(r.emoji.imageUrl, "emojis");
        }
        if (o.mediaEmbeds) {
            for (const e of m.embeds) {
                add(e.image?.url, "embeds");
                add(e.thumbnail?.url, "embeds");
                add(e.author?.iconUrl, "embeds");
                add(e.footer?.iconUrl, "embeds");
            }
        }
    }
    return out;
}

export const PASSTHROUGH: AssetResolver = { resolve: url => url ?? "" };

const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_STORE_TOTAL_BYTES = 512 * 1024 * 1024;

async function readStreamedBytes(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array | null> {
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    const reader = res.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => { void reader.cancel(signal.reason).catch(() => undefined); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        for (;;) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) return null;
            chunks.push(value);
        }
        signal.throwIfAborted();
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
        return out;
    } finally {
        signal.removeEventListener("abort", onAbort);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

export class AssetStore implements AssetResolver {
    private map = new Map<string, string>();
    private used = new Set<string>();
    readonly files = new Map<string, Uint8Array>();
    failed = 0;
    bytes = 0;

    resolve(url: string | null | undefined): string {
        if (!url) return "";
        return this.map.get(url) ?? url;
    }

    private pathFor(item: AssetItem): string {
        let { name } = item;
        if (!name) {
            try { name = decodeURIComponent(new URL(item.url).pathname.split("/").pop() ?? ""); } catch { name = ""; }
        }
        name = sanitizeFilename(name || "file", 80);
        if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += `.${extFromUrl(item.url, "bin")}`;
        let path = `${item.folder}/${fnv1a(item.url)}-${name}`;
        let i = 2;
        while (this.used.has(path.toLowerCase())) path = `${item.folder}/${fnv1a(item.url)}-${i++}-${name}`;
        this.used.add(path.toLowerCase());
        return path;
    }

    async download(items: AssetItem[], o: { maxBytes: number; signal: AbortSignal; stop: { requested: boolean; }; onProgress(done: number, total: number): void; }) {
        const todo = items.filter(i => !this.map.has(i.url));
        let done = 0;

        await runPool(todo, 6, async item => {
            if (o.stop.requested || this.bytes >= MAX_STORE_TOTAL_BYTES) {
                if (this.bytes >= MAX_STORE_TOTAL_BYTES) this.failed++;
                o.onProgress(++done, todo.length);
                return;
            }
            const remainingStore = MAX_STORE_TOTAL_BYTES - this.bytes;
            const fileCap = o.maxBytes > 0 ? Math.min(o.maxBytes, remainingStore) : Math.min(DEFAULT_MAX_FILE_BYTES, remainingStore);
            const data = await this.fetchOne(item.url, fileCap, o.signal);
            if (data) {
                const path = this.pathFor(item);
                this.files.set(path, data);
                this.map.set(item.url, path);
                this.bytes += data.byteLength;
            } else this.failed++;
            o.onProgress(++done, todo.length);
        }, o.signal).catch(e => { if (e instanceof AbortExportError) throw e; });
    }

    private async fetchOne(url: string, maxBytes: number, master: AbortSignal): Promise<Uint8Array | null> {
        for (let attempt = 0; attempt < 3; attempt++) {
            throwIfAborted(master);
            const ctl = new AbortController();
            const onAbort = () => ctl.abort();
            master.addEventListener("abort", onAbort, { once: true });
            const timer = setTimeout(() => ctl.abort(), 30_000);
            try {
                const res = await fetch(url, { signal: ctl.signal });
                if (res.status === 404 || res.status === 403 || res.status === 410) return null; // expired / gone: retrying will not help
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return await readStreamedBytes(res, maxBytes > 0 ? maxBytes : DEFAULT_MAX_FILE_BYTES, ctl.signal);
            } catch {
                throwIfAborted(master);
            } finally {
                clearTimeout(timer);
                master.removeEventListener("abort", onAbort);
            }
        }
        return null;
    }
}

/* ───────────── zip ───────────── */

const TEXT_EXT = /\.(html|txt|md|json|jsonl|csv|xml|yaml|svg)$/i;

export interface ZipEntry { name: string; data: Uint8Array; }

/** Streaming zip: text is deflated, already-compressed media is stored as is. */
export async function buildZip(entries: ZipEntry[], signal?: AbortSignal): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let failure: Error | null = null;
    const zip = new Zip((err, chunk) => {
        if (err) failure = err; else chunks.push(chunk);
    });

    let n = 0;
    for (const e of entries) {
        throwIfAborted(signal);
        const file = TEXT_EXT.test(e.name) ? new ZipDeflate(e.name, { level: 6 }) : new ZipPassThrough(e.name);
        zip.add(file);
        file.push(e.data, true);
        if (failure) throw failure;
        if (++n % 25 === 0) await yieldToUi();
    }
    zip.end();
    if (failure) throw failure;

    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
}
