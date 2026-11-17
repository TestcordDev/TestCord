/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Constants, MessageStore, RestAPI, UserStore } from "@webpack/common";

import { createAuthorFactory, createResolver, emojiUrl, stickerUrl, toHex } from "./discord";
import type { ChannelInfo, EmojiRef, ExAttachment, ExEmbed, ExMessage, ExOptionsLike, ExPoll, Resolver } from "./types";
import {
    AbortExportError, compareSnowflakes, msToSnowflake, parseLocalDay, sleep, snowflakeToMs, throwIfAborted, yieldToUi
} from "./utils";

export interface FetchControl {
    signal: AbortSignal;
    /** soft stop: finish with what has been fetched so far */
    stop: { requested: boolean; };
}

export interface FetchProgress {
    count: number;
    pct: number | null;
    note?: string;
}

export interface FetchResult {
    messages: ExMessage[];
    partial: boolean;
    resolver: Resolver;
    skippedBroken: number;
}

export class ChannelFetchError extends Error { }

/* ───────────── normalisation ───────────── */

const pick = <T = any>(o: any, ...keys: string[]): T | undefined => {
    for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
    return undefined;
};

const toIso = (v: any): string | null => {
    if (!v) return null;
    if (v instanceof Date) return v.toISOString();
    if (typeof v === "string") return v;
    if (typeof v?.toISOString === "function") return v.toISOString(); // moment
    return null;
};

function normalizeAttachment(a: any): ExAttachment {
    const filename: string = a.filename ?? "file";
    return {
        id: String(a.id ?? ""),
        url: a.url ?? a.proxy_url ?? a.proxyURL ?? "",
        filename,
        size: a.size ?? 0,
        contentType: pick<string>(a, "content_type", "contentType") ?? "application/octet-stream",
        width: a.width ?? null,
        height: a.height ?? null,
        description: a.description ?? null,
        spoiler: !!a.spoiler || filename.startsWith("SPOILER_"),
    };
}

function normalizeEmbed(e: any): ExEmbed {
    const media = (m: any) => (m?.url ? { url: m.url as string, width: m.width, height: m.height } : undefined);
    const author = e.author?.name ? {
        name: e.author.name as string,
        url: e.author.url,
        iconUrl: pick<string>(e.author, "icon_url", "iconURL", "iconUrl"),
    } : undefined;
    const footer = e.footer?.text ? {
        text: e.footer.text as string,
        iconUrl: pick<string>(e.footer, "icon_url", "iconURL", "iconUrl"),
    } : undefined;

    return {
        type: e.type ?? "rich",
        title: pick<string>(e, "title", "rawTitle"),
        description: pick<string>(e, "description", "rawDescription"),
        url: e.url,
        color: typeof e.color === "number" ? toHex(e.color) : (typeof e.color === "string" ? e.color : null),
        timestamp: toIso(e.timestamp) ?? undefined,
        provider: e.provider?.name,
        author,
        footer,
        fields: (e.fields ?? []).map((f: any) => ({
            name: pick<string>(f, "name", "rawName") ?? "",
            value: pick<string>(f, "value", "rawValue") ?? "",
            inline: !!f.inline,
        })),
        image: media(e.image),
        thumbnail: media(e.thumbnail),
        video: media(e.video),
    };
}

function normalizeEmoji(e: any): EmojiRef {
    const id: string | null = e?.id ?? null;
    const animated = !!e?.animated;
    return { id, name: e?.name ?? "", animated, imageUrl: id ? emojiUrl(id, animated) : null };
}

function normalizePoll(p: any): ExPoll | null {
    if (!p?.question) return null;
    const counts = new Map<number, number>((p.results?.answer_counts ?? []).map((c: any) => [c.id, c.count]));
    return {
        question: p.question.text ?? "",
        multiselect: !!p.allow_multiselect,
        finalized: !!p.results?.is_finalized,
        answers: (p.answers ?? []).map((a: any) => ({
            text: a.poll_media?.text ?? "",
            emoji: a.poll_media?.emoji?.name ?? null,
            votes: p.results ? (counts.get(a.answer_id) ?? 0) : null,
        })),
    };
}

function collectButtons(components: any[] | undefined, out: Array<{ label: string; url: string | null; }> = []) {
    for (const c of components ?? []) {
        if (c?.type === 2 && (c.label || c.url)) out.push({ label: c.label ?? c.url, url: c.url ?? null });
        if (Array.isArray(c?.components)) collectButtons(c.components, out);
    }
    return out;
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface NormalizeCtx {
    guildId: string | null;
    author: ReturnType<typeof createAuthorFactory>;
    resolver: Resolver;
    lookup(channelId: string, messageId: string): any | null;
}

/** Works for both gateway/REST payloads (snake_case) and Discord's in-memory Message objects (camelCase). */
export function normalizeMessage(m: any, ctx: NormalizeCtx, deleted = false): ExMessage {
    const author = ctx.author(m.author);
    for (const u of m.mentions ?? []) {
        if (u && typeof u === "object" && u.id) ctx.resolver.addUser(u.id, u.global_name ?? u.globalName ?? u.username ?? "Unknown");
        else if (typeof u === "string") {
            const cached: any = UserStore.getUser(u);
            if (cached) ctx.resolver.addUser(u, cached.globalName ?? cached.username);
        }
    }

    const ref = pick<any>(m, "message_reference", "messageReference");
    const referenced = pick<any>(m, "referenced_message", "referencedMessage")
        ?? (ref?.message_id && ref?.channel_id && ref.type !== 1 ? ctx.lookup(ref.channel_id, ref.message_id) : null);

    let replyPreview: ExMessage["replyPreview"] = null;
    if (referenced?.author) {
        const ra = ctx.author(referenced.author);
        replyPreview = {
            authorId: ra.id,
            authorName: ra.name,
            authorColor: ra.color,
            authorAvatarUrl: ra.avatarUrl,
            content: truncate((referenced.content ?? "").replace(/\s+/g, " "), 200),
            hasAttachments: !!referenced.attachments?.length,
        };
    }

    // forwarded messages carry their payload in a snapshot
    let forwarded: ExMessage["forwarded"] = null;
    const snapshot = pick<any[]>(m, "message_snapshots", "messageSnapshots")?.[0]?.message;
    if (ref?.type === 1 && snapshot) {
        forwarded = {
            timestamp: toIso(snapshot.timestamp),
            content: snapshot.content ?? "",
            attachments: (snapshot.attachments ?? []).map(normalizeAttachment),
            embeds: (snapshot.embeds ?? []).map(normalizeEmbed),
        };
    }

    const interactionRaw = pick<any>(m, "interaction_metadata", "interactionMetadata", "interaction");
    const interaction = interactionRaw?.name ? {
        command: interactionRaw.name as string,
        userName: interactionRaw.user?.global_name ?? interactionRaw.user?.globalName ?? interactionRaw.user?.username ?? "",
    } : null;

    const stickersRaw: any[] = pick(m, "sticker_items", "stickerItems") ?? m.stickers ?? [];

    return {
        id: m.id,
        type: m.type ?? 0,
        timestamp: toIso(m.timestamp) ?? new Date(snowflakeToMs(m.id)).toISOString(),
        editedTimestamp: toIso(pick(m, "edited_timestamp", "editedTimestamp")),
        callEndedTimestamp: toIso(m.call?.ended_timestamp ?? m.call?.endedTimestamp),
        isPinned: !!m.pinned,
        deleted,
        content: m.content ?? "",
        author,
        attachments: (m.attachments ?? []).map(normalizeAttachment),
        embeds: (m.embeds ?? []).map(normalizeEmbed),
        stickers: stickersRaw.map((s: any) => ({
            id: String(s.id), name: s.name ?? "sticker",
            formatType: pick<number>(s, "format_type", "formatType") ?? 1,
            url: stickerUrl(String(s.id), pick<number>(s, "format_type", "formatType") ?? 1),
        })),
        reactions: (m.reactions ?? []).map((r: any) => ({ emoji: normalizeEmoji(r.emoji), count: r.count ?? 0 })),
        mentions: (m.mentions ?? []).map((u: any) => {
            const id = typeof u === "string" ? u : u.id;
            return { id, name: ctx.resolver.user(id) ?? "Unknown" };
        }),
        reference: ref ? {
            messageId: pick(ref, "message_id", "messageId") ?? null,
            channelId: pick(ref, "channel_id", "channelId") ?? null,
            guildId: pick(ref, "guild_id", "guildId") ?? null,
        } : null,
        replyPreview,
        replyMissing: !!ref && ref.type !== 1 && !replyPreview,
        forwarded,
        interaction,
        poll: normalizePoll(m.poll),
        buttons: collectButtons(m.components),
        threadName: m.thread?.name ?? null,
    };
}

/* ───────────── REST paging with header-aware pacing ───────────── */

class Pacer {
    private until = 0;

    async wait(signal: AbortSignal) {
        const delta = this.until - Date.now();
        if (delta > 0) await sleep(delta, signal);
    }

    learn(headers: any) {
        if (!headers) return;
        const get = (k: string): string | undefined => (typeof headers.get === "function" ? headers.get(k) : headers[k]) ?? undefined;
        const remaining = Number(get("x-ratelimit-remaining"));
        const resetAfter = Number(get("x-ratelimit-reset-after"));
        // Only sleep when the bucket is actually empty: no fixed per-page delay.
        if (Number.isFinite(remaining) && remaining <= 0 && Number.isFinite(resetAfter)) {
            this.until = Date.now() + resetAfter * 1000 + 25;
        }
    }

    penalize(seconds: number) {
        this.until = Math.max(this.until, Date.now() + seconds * 1000 + 100);
    }
}

function describeHttpError(status: number | undefined): string {
    switch (status) {
        case 401: return "Not authorised (401).";
        case 403: return "No access to this channel (403, missing permissions).";
        case 404: return "Channel not found (404).";
        default: return `Discord returned an error${status ? ` (${status})` : ""}.`;
    }
}

async function requestPage(channelId: string, before: string | undefined, pacer: Pacer, signal: AbortSignal): Promise<any[]> {
    let rateLimited = 0;

    for (let attempt = 0; ; attempt++) {
        throwIfAborted(signal);
        await pacer.wait(signal);

        try {
            const res: any = await RestAPI.get({
                url: Constants.Endpoints.MESSAGES(channelId),
                query: before ? { limit: 100, before } : { limit: 100 },
                retries: 0,
            } as any);

            if (res && res.ok === false) throw Object.assign(new Error("http"), { status: res.status, body: res.body, headers: res.headers });

            pacer.learn(res?.headers);
            const body = res?.body ?? res;
            return Array.isArray(body) ? body : [];
        } catch (e: any) {
            if (e instanceof AbortExportError) throw e;
            const status: number | undefined = e?.status ?? e?.response?.status;

            if (status === 429) {
                if (++rateLimited > 12) throw new ChannelFetchError("Rate-limited too many times in a row, giving up on this channel.");
                const h = e?.headers;
                const header = Number(typeof h?.get === "function" ? h.get("retry-after") : h?.["retry-after"]);
                const body = Number(e?.body?.retry_after);
                const wait = Math.max(Number.isFinite(header) ? header : 0, Number.isFinite(body) ? body : 0) || 2 ** Math.min(rateLimited, 4);
                pacer.penalize(wait);
                continue;
            }

            if (status && status >= 400 && status < 500) throw new ChannelFetchError(describeHttpError(status));

            // network error or 5xx: back off and retry a few times
            if (attempt >= 4) throw new ChannelFetchError(`${describeHttpError(status)} (${e?.message ?? "network error"})`);
            await sleep(800 * 2 ** attempt, signal);
        }
    }
}

/* ───────────── sources of messages ───────────── */

function cachedArray(channelId: string): any[] {
    const cached: any = MessageStore.getMessages(channelId);
    if (!cached) return [];
    if (Array.isArray(cached)) return cached;
    if (Array.isArray(cached._array)) return cached._array;
    if (typeof cached.toArray === "function") return cached.toArray();
    return Object.values(cached);
}

/** Real Message objects from MessageStore carry camelCase fields; adapt the few that differ. */
function readCached(channelId: string, includeDeleted: boolean): Array<{ raw: any; deleted: boolean; }> {
    const out: Array<{ raw: any; deleted: boolean; }> = [];
    for (const m of cachedArray(channelId)) {
        if (!m?.id) continue;
        const isDeleted = !!(m.deleted || m.mlDeleted || m.state === "DELETED");
        if (isDeleted && !includeDeleted) continue;
        if (!isDeleted && m.state && m.state !== "SENT") continue;
        out.push({ raw: m, deleted: isDeleted });
    }
    return out;
}

async function readLoggerDeleted(channelId: string): Promise<any[]> {
    try {
        if (typeof indexedDB === "undefined") return [];
        // opening a missing DB would *create* an empty one; check first
        const dbs = await (indexedDB as any).databases?.();
        if (dbs && !dbs.some((d: any) => d.name === "MessageLoggerIDB")) return [];

        const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open("MessageLoggerIDB");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(new Error("blocked"));
        });

        try {
            if (!db.objectStoreNames.contains("messages")) return [];
            const store = db.transaction("messages", "readonly").objectStore("messages");
            if (!store.indexNames.contains("by_channel_id")) return [];
            const records: any[] = await new Promise((resolve, reject) => {
                const req = store.index("by_channel_id").getAll(channelId);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            return records
                .filter(r => r?.message && (r.status === "DELETED" || r.status === "GHOST_PINGED"))
                .map(r => ({ ...r.message, id: r.message_id ?? r.message.id }));
        } finally {
            db.close();
        }
    } catch {
        return [];
    }
}

/* ───────────── main entry ───────────── */

export async function fetchChannelMessages(
    channel: ChannelInfo,
    opts: ExOptionsLike,
    control: FetchControl,
    onProgress: (p: FetchProgress) => void
): Promise<FetchResult> {
    const resolver = createResolver(channel.guildId);
    const ctx: NormalizeCtx = {
        guildId: channel.guildId,
        author: createAuthorFactory(channel.guildId),
        resolver,
        lookup: (cid, mid) => { try { return (MessageStore as any).getMessage(cid, mid) ?? null; } catch { return null; } },
    };

    const afterMs = opts.after ? parseLocalDay(opts.after) : null;
    const beforeMs = opts.before ? parseLocalDay(opts.before, true) : null;
    const afterId = afterMs ? msToSnowflake(afterMs) : null;
    const beforeId = beforeMs ? msToSnowflake(beforeMs + 1) : null;

    const byId = new Map<string, ExMessage>();
    let skippedBroken = 0;
    let partial = false;

    const add = (raw: any, deleted: boolean) => {
        if (afterId && compareSnowflakes(raw.id, afterId) < 0) return;
        if (beforeId && compareSnowflakes(raw.id, beforeId) >= 0) return;
        if (byId.has(raw.id)) return;
        try {
            byId.set(raw.id, normalizeMessage(raw, ctx, deleted));
        } catch {
            skippedBroken++;
        }
    };

    if (opts.loadedOnly) {
        for (const { raw, deleted } of readCached(channel.id, opts.includeDeleted)) add(raw, deleted);
        onProgress({ count: byId.size, pct: 100 });
    } else {
        const pacer = new Pacer();
        const startMs = beforeMs ?? Date.now();
        const floorMs = Math.max(afterMs ?? 0, snowflakeToMs(channel.id));
        const span = Math.max(1, startMs - floorMs);

        let cursor: string | undefined = beforeId ?? undefined;
        let pages = 0;

        paging:
        while (true) {
            if (control.stop.requested) { partial = true; break; }

            const page = await requestPage(channel.id, cursor, pacer, control.signal);
            if (!page.length) break;

            for (const raw of page) {
                if (afterId && compareSnowflakes(raw.id, afterId) < 0) break paging; // pages are newest → oldest
                add(raw, false);
            }

            cursor = page[page.length - 1].id;
            const oldest = snowflakeToMs(cursor!);
            onProgress({ count: byId.size, pct: Math.min(99, Math.max(0, ((startMs - oldest) / span) * 100)) });

            if (opts.maxMessages > 0 && byId.size >= opts.maxMessages) break;
            if (page.length < 100) break;
            if (++pages % 20 === 0) await yieldToUi();
        }

        if (opts.includeDeleted && !partial) {
            for (const { raw, deleted } of readCached(channel.id, true)) if (deleted) add(raw, true);
            for (const raw of await readLoggerDeleted(channel.id)) add(raw, true);
        }
        onProgress({ count: byId.size, pct: 100 });
    }

    // snowflake order == chronological order
    let messages = [...byId.values()].sort((a, b) => compareSnowflakes(a.id, b.id));
    if (opts.maxMessages > 0 && messages.length > opts.maxMessages) messages = messages.slice(-opts.maxMessages);

    return { messages, partial, resolver, skippedBroken };
}
