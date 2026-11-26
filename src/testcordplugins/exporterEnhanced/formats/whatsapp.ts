/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isNormalType } from "../filters";
import { resolveToText } from "../markdown";
import { settings } from "../settings";
import type { AssetResolver, ExMessage, ExportOptions, Resolver } from "../types";

export interface WhatsappMedia {
    renames: Map<string, string>;
    counters: Map<string, number>;
    used: Set<string>;
}

export function createWhatsappMedia(): WhatsappMedia {
    return { renames: new Map(), counters: new Map(), used: new Set() };
}

export interface WhatsappInput {
    messages: ExMessage[];
    opts: ExportOptions;
    resolver: Resolver;
    assets: AssetResolver;
    media: WhatsappMedia;
}

type Kind = "image" | "gif" | "video" | "audio" | "sticker" | "file";

const IMAGE_EXT = /^(jpe?g|png|webp|heic|heif|bmp|avif)$/i;
const VIDEO_EXT = /^(mp4|mov|webm|mkv|avi|m4v|3gp)$/i;
const AUDIO_EXT = /^(mp3|ogg|opus|m4a|wav|flac|aac|oga|amr)$/i;

const LRM = "‎";
const pad = (n: number) => String(n).padStart(2, "0");

function stamp(iso: string, ios: boolean, use24h: boolean): string {
    const d = new Date(iso);
    const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    const mm = pad(d.getMinutes());
    const ss = pad(d.getSeconds());
    let h = d.getHours();
    let time: string;
    if (use24h) {
        time = `${pad(h)}:${mm}${ios ? `:${ss}` : ""}`;
    } else {
        const suffix = h >= 12 ? "PM" : "AM";
        h = h % 12 || 12;
        time = `${h}:${mm}${ios ? `:${ss}` : ""} ${suffix}`;
    }
    return ios ? `[${date}, ${time}]` : `${date}, ${time} -`;
}

function toWhatsappMarkup(s: string): string {
    return s
        .replace(/\|\|([\s\S]+?)\|\|/g, "$1")
        .replace(/__([\s\S]+?)__/g, "$1")
        .replace(/\*\*\*([\s\S]+?)\*\*\*/g, "_$1_")
        .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
        .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?!\*)/g, "_$1_")
        .replace(/[]/g, "*")
        .replace(/~~([\s\S]+?)~~/g, "~$1~");
}

function extOf(name: string): string {
    const m = /\.([a-z0-9]{1,6})$/i.exec(name);
    return m ? m[1].toLowerCase() : "";
}

function kindOf(name: string, sticker: boolean): Kind {
    if (sticker) return "sticker";
    const e = extOf(name);
    if (e === "gif") return "gif";
    if (IMAGE_EXT.test(e)) return "image";
    if (VIDEO_EXT.test(e)) return "video";
    if (AUDIO_EXT.test(e)) return "audio";
    return "file";
}

function nextSeq(media: WhatsappMedia, key: string): number {
    const n = (media.counters.get(key) ?? 0) + 1;
    media.counters.set(key, n);
    return n;
}

function mediaName(media: WhatsappMedia, iso: string, kind: Kind, original: string, ios: boolean): string {
    const d = new Date(iso);
    const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    const e = extOf(original) || "bin";

    if (ios) {
        const tag = kind === "image" ? "PHOTO" : kind === "gif" ? "GIF" : kind === "video" ? "VIDEO" : kind === "audio" ? "AUDIO" : kind === "sticker" ? "STICKER" : "";
        if (!tag) return uniqueFile(media, original);
        const seq = String(nextSeq(media, "ios")).padStart(8, "0");
        const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
        return `${seq}-${tag}-${time}.${e}`;
    }

    const prefix = kind === "image" || kind === "gif" ? "IMG" : kind === "video" ? "VID" : kind === "audio" ? "AUD" : kind === "sticker" ? "STK" : "";
    if (!prefix) return uniqueFile(media, original);
    const seq = String(nextSeq(media, `${prefix}-${day}`)).padStart(4, "0");
    return `${prefix}-${day}-WA${seq}.${e}`;
}

function uniqueFile(media: WhatsappMedia, original: string): string {
    const clean = original.replace(/[\\/:*?"<>|]/g, "_") || "file";
    const dot = clean.lastIndexOf(".");
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : "";
    let name = clean;
    let i = 2;
    while (media.used.has(name.toLowerCase())) name = `${stem} (${i++})${ext}`;
    return name;
}

function attachmentLine(url: string | null, filename: string, sticker: boolean, iso: string, input: WhatsappInput, ios: boolean): string {
    const resolved = input.assets.resolve(url);
    const bundled = !!resolved && !/^https?:/i.test(resolved);
    const kind = kindOf(sticker ? resolved || filename : filename, sticker);

    if (!bundled) return ios ? `${LRM}<attached: ${filename}>` : "<Media omitted>";

    const { media } = input;
    let name = media.renames.get(resolved);
    if (!name) {
        const original = sticker ? `${filename}.${extOf(resolved) || "png"}` : filename;
        name = mediaName(media, iso, kind, original, ios);
        media.used.add(name.toLowerCase());
        media.renames.set(resolved, name);
    }
    return ios ? `${LRM}<attached: ${name}>` : `${name} (file attached)`;
}

function bodyOf(m: ExMessage, input: WhatsappInput, ios: boolean): string {
    const { opts, resolver } = input;
    const parts: string[] = [];

    const text = toWhatsappMarkup(resolveToText(m.content, resolver, opts.use24h)).trim();
    if (text) parts.push(text);

    if (m.forwarded) {
        const fwd = toWhatsappMarkup(resolveToText(m.forwarded.content, resolver, opts.use24h)).trim();
        if (fwd) parts.push(fwd);
        for (const a of m.forwarded.attachments) parts.push(attachmentLine(a.url, a.filename, false, m.timestamp, input, ios));
    }

    for (const a of m.attachments) parts.push(attachmentLine(a.url, a.filename, false, m.timestamp, input, ios));
    for (const s of m.stickers) parts.push(attachmentLine(s.url, s.name, true, m.timestamp, input, ios));

    if (m.poll) {
        parts.push(["POLL:", m.poll.question, ...m.poll.answers.map(a => `OPTION: ${a.text}${a.votes === null ? "" : ` (${a.votes} vote${a.votes === 1 ? "" : "s"})`}`)].join("\n"));
    }

    if (!text && !m.attachments.length && !m.stickers.length && !m.forwarded && !m.poll) {
        const link = m.embeds.find(e => e.url)?.url;
        if (link) parts.push(link);
    }

    if (!parts.length) return "";
    if (m.editedTimestamp && text) parts[0] += ios ? ` ${LRM}<This message was edited>` : " <This message was edited>";
    return parts.join("\n");
}

export function buildWhatsappFile(input: WhatsappInput): string {
    const ios = settings.store.whatsappStyle === "ios";
    const lines: string[] = [];

    for (const m of input.messages) {
        if (!isNormalType(m.type)) continue;
        const body = bodyOf(m, input, ios);
        if (!body) continue;
        lines.push(`${ios ? LRM : ""}${stamp(m.timestamp, ios, input.opts.use24h)} ${m.author.name}: ${body}`);
    }

    return lines.join("\n");
}
