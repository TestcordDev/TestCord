/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Parsers for DiscordChatExporter / DiscordChatExporterPlus exports (JSON, HTML dark/light, TXT, CSV).
// Everything is normalised into Discord-API-shaped message objects so the normal clone pipeline can send them.

export type ExportFormat = "json" | "html" | "txt" | "csv";

export interface ImportedChannel {
    key: string;
    fileNames: string[];
    format: ExportFormat;
    guildId: string;
    guildName: string;
    channelId: string;
    channelName: string;
    categoryName: string;
    isThread: boolean;
    messages: any[];
    pinnedIds: string[];
    warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Store (kept outside React so a running import survives the modal)   */
/* ------------------------------------------------------------------ */

const store = new Map<string, ImportedChannel>();

export const getImported = (key: string) => store.get(key);
export const clearImported = () => store.clear();
export const listImported = () => [...store.values()];

export function putImported(ch: ImportedChannel) {
    const prev = store.get(ch.key);
    if (!prev) {
        store.set(ch.key, ch);
        return;
    }
    // partitioned export (--partition): merge parts of the same channel
    const seen = new Set(prev.messages.map(m => m.id));
    for (const m of ch.messages) if (!seen.has(m.id)) {
        seen.add(m.id);
        prev.messages.push(m);
    }
    prev.messages.sort((a, b) => cmpId(a.id, b.id));
    const byId = new Map(prev.messages.map(message => [message.id, message]));
    for (const message of prev.messages) {
        if (message.message_reference && !message.referenced_message) {
            message.referenced_message = byId.get(message.message_reference.message_id);
        }
    }
    prev.pinnedIds = [...new Set([...prev.pinnedIds, ...ch.pinnedIds])];
    prev.fileNames.push(...ch.fileNames);
    prev.warnings.push(...ch.warnings);
    if (!prev.channelName && ch.channelName) prev.channelName = ch.channelName;
    if (prev.guildId === "0") prev.guildId = ch.guildId;
}

/* ------------------------------------------------------------------ */
/* Local file resolver (for exports made with --media)                  */
/* ------------------------------------------------------------------ */

export class FileResolver {
    private byTail2 = new Map<string, File | null>();
    private byName = new Map<string, File | null>();

    constructor(files: File[]) {
        for (const f of files) {
            const path = (f.webkitRelativePath || f.name).replace(/\\/g, "/").toLowerCase();
            const parts = path.split("/");
            const base = parts[parts.length - 1];
            this.byName.set(base, this.byName.has(base) ? null : f);
            if (parts.length >= 2) {
                const tail = `${parts[parts.length - 2]}/${base}`;
                this.byTail2.set(tail, this.byTail2.has(tail) ? null : f);
            }
        }
    }

    resolve(url: string | undefined | null): File | null {
        if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return null;
        const p = decodePath(url.replace(/[?#].*$/, "")).replace(/\\/g, "/").toLowerCase();
        const parts = p.split("/").filter(Boolean);
        if (!parts.length) return null;
        const base = parts[parts.length - 1];
        if (parts.length >= 2) {
            const hit = this.byTail2.get(`${parts[parts.length - 2]}/${base}`);
            if (hit !== undefined) return hit;
        }
        return this.byName.get(base) ?? null;
    }
}

function decodePath(path: string) {
    try { return decodeURIComponent(path); } catch { return path; }
}

function filenameFromLink(link: string) {
    return decodePath(link.replace(/[?#].*$/, "").split(/[\\/]/).pop() || "file");
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function cmpId(a: string, b: string): number {
    try {
        const x = BigInt(a), y = BigInt(b);
        return x < y ? -1 : x > y ? 1 : 0;
    } catch {
        return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
    }
}

const DISCORD_EPOCH = 1420070400000n;

export function snowflakeTime(id: string): number | null {
    try { return Number((BigInt(id) >> 22n) + DISCORD_EPOCH); } catch { return null; }
}

/** deterministic synthetic id (for TXT/CSV, which carry no message ids) that sorts by time */
function syntheticId(ts: number, index: number): string {
    const t = BigInt(Math.max(0, Math.floor(ts) - Number(DISCORD_EPOCH)));
    return ((t << 22n) | BigInt(index % 4194304)).toString();
}

const MONTHS: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** parses ISO dates and the default DCE format "dd-MMM-yy hh:mm AM" (best effort) */
export function parseLooseDate(s: string): number | null {
    if (!s) return null;
    const t = s.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
        const v = Date.parse(t.replace(/(\.\d{3})\d+/, "$1"));
        if (!Number.isNaN(v)) return v;
    }
    let m = t.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ,]+(\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
    if (m) {
        const mon = MONTHS[m[2].toLowerCase()];
        if (mon !== undefined) {
            let year = Number(m[3]);
            if (year < 100) year += 2000;
            let h = Number(m[4]);
            if (m[7]) {
                const pm = m[7].toLowerCase() === "pm";
                if (pm && h < 12) h += 12;
                if (!pm && h === 12) h = 0;
            }
            return new Date(year, mon, Number(m[1]), h, Number(m[5]), Number(m[6] ?? 0)).getTime();
        }
    }
    m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
    if (m) {
        let year = Number(m[3]);
        if (year < 100) year += 2000;
        let h = Number(m[4]);
        if (m[7]) {
            const pm = m[7].toLowerCase() === "pm";
            if (pm && h < 12) h += 12;
            if (!pm && h === 12) h = 0;
        }
        return new Date(year, Number(m[2]) - 1, Number(m[1]), h, Number(m[5]), Number(m[6] ?? 0)).getTime();
    }
    const v = Date.parse(t);
    return Number.isNaN(v) ? null : v;
}

const TYPE_MAP: Record<string, number> = {
    Default: 0, Reply: 19, ApplicationCommand: 20, ChatInputCommand: 20, ContextMenuCommand: 23,
    GuildMemberJoin: 7, GuildBoost: 8, ThreadBoost: 8, GuildBoostTier1: 9, GuildBoostTier2: 10, GuildBoostTier3: 11,
    BoostTier1: 9, BoostTier2: 10, BoostTier3: 11,
    ThreadCreated: 18, ChannelPinnedMessage: 6,
};

function hexToInt(c: any): number | undefined {
    if (typeof c === "number") return c;
    if (typeof c !== "string") return undefined;
    const m = c.trim().match(/^#?([0-9a-f]{6})$/i);
    return m ? parseInt(m[1], 16) : undefined;
}

function stickerFormat(f: unknown): number {
    if (typeof f === "number" && f >= 1 && f <= 4) return f;
    switch (String(f).toLowerCase()) {
        case "png": return 1;
        case "apng": return 2;
        case "lottie": return 3;
        case "gif": return 4;
        default: return 1;
    }
}

/** DCE writes custom emoji as :name: in text; inlineEmojis (when present) lets us turn them back into real emoji */
function restoreEmoji(content: string, inline: any[] | undefined): string {
    if (!content || !Array.isArray(inline) || !inline.length) return content;
    const codes = new Map<string, string>();
    for (const e of inline) {
        if (typeof e?.name !== "string" || !/^\d+$/.test(e.id)) continue;
        codes.set(e.name, `<${e.isAnimated ? "a" : ""}:${e.name}:${e.id}>`);
    }
    return content.replace(/<a?:\w+:\d+>|:(\w+):/g, (match, name: string | undefined) => name ? codes.get(name) ?? match : match);
}

function withLocalFile(att: any, resolver: FileResolver) {
    const f = resolver.resolve(att.url);
    if (f) att.__file = f;
    return att;
}

/* ------------------------------------------------------------------ */
/* JSON                                                                */
/* ------------------------------------------------------------------ */

function mapJsonEmbed(e: any, content: string) {
    const o: any = { type: "rich" };
    if (e.title) o.title = e.title;
    if (e.url) o.url = e.url;
    if (e.timestamp) o.timestamp = e.timestamp;
    if (e.description) o.description = e.description;
    const color = hexToInt(e.color);
    if (color !== undefined) o.color = color;
    if (e.author?.name) o.author = { name: e.author.name, url: e.author.url, icon_url: e.author.iconUrl };
    if (e.thumbnail?.url) o.thumbnail = { url: e.thumbnail.url };
    const image = e.image ?? e.images?.[0];
    if (image?.url) o.image = { url: image.url };
    if (Array.isArray(e.fields) && e.fields.length) o.fields = e.fields.map((f: any) => ({ name: f.name, value: f.value, inline: !!(f.isInline ?? f.inline) }));
    if (e.footer?.text) o.footer = { text: e.footer.text, icon_url: e.footer.iconUrl };

    // link previews (YouTube, Twitter, ...) are regenerated by Discord from the URL in the text
    const isPreview = o.url && content.includes(o.url) && !o.fields && !o.footer && !o.author?.name;
    return isPreview ? null : o;
}

function parseJson(text: string, fileName: string, resolver: FileResolver): ImportedChannel {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.messages)) throw new Error("Expected a DiscordChatExporter JSON file with a messages array.");
    const ch = data.channel ?? {};
    const guild = data.guild ?? {};
    const warnings: string[] = [];
    const isThread = /thread/i.test(String(ch.type ?? "")) || [10, 11, 12].includes(Number(ch.type));

    const byId = new Map<string, any>();
    const messages: any[] = data.messages.flatMap((m: any) => {
        if (!m || !/^\d+$/.test(String(m.id)) || byId.has(String(m.id))) return [];
        const a = m.author ?? {};
        const nick = a.nickname && a.nickname !== a.name ? a.nickname : undefined;
        const msg: any = {
            id: String(m.id),
            type: typeof m.type === "number" ? m.type : TYPE_MAP[m.type] ?? 999,
            timestamp: m.timestamp,
            edited_timestamp: m.timestampEdited ?? null,
            content: restoreEmoji(typeof m.content === "string" ? m.content : "", m.inlineEmojis),
            author: { id: a.id, username: a.name, global_name: a.nickname ?? a.name, avatarUrl: a.avatarUrl, discriminator: a.discriminator, bot: !!a.isBot },
            member: nick ? { nick } : undefined,
            attachments: (m.attachments ?? []).map((x: any) => withLocalFile({
                id: x.id, url: x.url, filename: x.fileName ?? "file", size: x.fileSizeBytes ?? x.sizeBytes ?? 0, description: x.description,
            }, resolver)),
            embeds: (m.embeds ?? []).map((e: any) => mapJsonEmbed(e, m.content ?? "")).filter(Boolean),
            sticker_items: (m.stickers ?? []).map((s: any) => ({ id: s.id, name: s.name, format_type: stickerFormat(s.format ?? s.formatType) })),
            reactions: (m.reactions ?? []).map((r: any) => ({
                emoji: { id: r.emoji?.id ?? null, name: r.emoji?.name ?? r.emoji?.code ?? "?", animated: !!r.emoji?.isAnimated },
                count: r.count ?? 1,
            })),
            mentions: (m.mentions ?? []).map((u: any) => ({ id: u.id, username: u.name, global_name: u.nickname })),
            message_reference: m.reference?.messageId ? { message_id: String(m.reference.messageId), channel_id: m.reference.channelId } : undefined,
            pinned: !!m.isPinned,
        };
        byId.set(msg.id, msg);
        return [msg];
    });
    for (const m of messages) {
        if (m.message_reference) m.referenced_message = byId.get(m.message_reference.message_id);
    }
    messages.sort((a, b) => cmpId(a.id, b.id));

    const channelId = /^\d+$/.test(String(ch.id)) ? String(ch.id) : `file:json:${fileName}`;
    return {
        key: channelId,
        fileNames: [fileName],
        format: "json",
        guildId: /^\d+$/.test(String(guild.id)) ? String(guild.id) : "0",
        guildName: guild.name ?? "",
        channelId,
        channelName: ch.name ?? "",
        categoryName: (isThread ? ch.parentName : undefined) ?? ch.category ?? "",
        isThread,
        messages,
        pinnedIds: messages.filter(m => m.pinned).map(m => m.id),
        warnings,
    };
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

function parseCsvRows(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let inQ = false;
    const src = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (inQ) {
            if (c === "\"") {
                if (src[i + 1] === "\"") { field += "\""; i++; } else inQ = false;
            } else field += c;
        } else if (c === "\"") inQ = true;
        else if (c === ",") { row.push(field); field = ""; }
        else if (c === "\n" || c === "\r") {
            if (c === "\r" && src[i + 1] === "\n") i++;
            row.push(field);
            field = "";
            if (row.length > 1 || row[0] !== "") rows.push(row);
            row = [];
        } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows;
}

function splitAttachmentCell(cell: string): string[] {
    return cell.split(/[\s,]+(?=https?:\/\/|[^\s,]+\.[A-Za-z0-9]{2,5}(?:\?|$))/).map(s => s.trim()).filter(Boolean);
}

function parseCsv(text: string, fileName: string, resolver: FileResolver, hint: { channelName: string; }): ImportedChannel {
    const rows = parseCsvRows(text);
    if (!rows.length || !/AuthorID/i.test(rows[0][0] ?? "")) throw new Error("not a DiscordChatExporter CSV file (header AuthorID,Author,Date,Content,Attachments,Reactions not found)");
    const warnings: string[] = [];
    let unparsedDates = 0;
    let lastTs = 0;
    const messages = rows.slice(1).map((r, i) => {
        const [authorId, author, date, content, attachments, reactions] = r;
        let ts = parseLooseDate(date);
        if (ts == null) { unparsedDates++; ts = lastTs || 1420070400000 + 1000; }
        if (ts < lastTs) ts = lastTs;
        lastTs = ts;
        return {
            id: syntheticId(ts, i),
            type: 0,
            timestamp: new Date(ts).toISOString(),
            content: content ?? "",
            author: { id: authorId, username: author, global_name: author },
            attachments: splitAttachmentCell(attachments ?? "").map((u, n) => withLocalFile({
                id: `${i}-${n}`, url: u, filename: filenameFromLink(u), size: 0,
            }, resolver)),
            embeds: [],
            reactions: (reactions ?? "").split(/,\s*(?=\S+ \(\d+\))/).map(x => {
                const mm = x.trim().match(/^(.+?) \((\d+)\)$/);
                return mm ? { emoji: { id: null, name: mm[1], animated: false }, count: Number(mm[2]) } : null;
            }).filter(Boolean),
        };
    });
    if (unparsedDates) warnings.push(`${unparsedDates} date(s) could not be read - they use the previous message's time`);
    warnings.push("CSV exports have no message ids/replies/embeds - only text, attachments and reactions are copied");
    const name = hint.channelName || fileName.replace(/\.csv$/i, "");
    return {
        key: `file:csv:${fileName}`,
        fileNames: [fileName],
        format: "csv",
        guildId: "0",
        guildName: "",
        channelId: `file:csv:${fileName}`,
        channelName: name,
        categoryName: "",
        isThread: false,
        messages,
        pinnedIds: [],
        warnings,
    };
}

/* ------------------------------------------------------------------ */
/* TXT                                                                 */
/* ------------------------------------------------------------------ */

function parseTxt(text: string, fileName: string, resolver: FileResolver): ImportedChannel {
    const src = (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text).replace(/\r\n/g, "\n");
    const warnings: string[] = [];
    let guildName = "";
    let channelName = "";
    let categoryName = "";
    let body = src;

    const hdr = src.match(/^=+\n([\s\S]*?)\n=+\n/);
    if (hdr) {
        body = src.slice(hdr[0].length);
        for (const line of hdr[1].split("\n")) {
            const g = line.match(/^Guild:\s*(.*)$/); if (g) guildName = g[1].trim();
            const c = line.match(/^Channel:\s*(.*)$/);
            if (c) {
                const parts = c[1].split(" / ");
                channelName = (parts.pop() ?? "").trim();
                categoryName = parts.join(" / ").trim();
            }
        }
    }

    const blocks = body.split(/\n\n(?=\[[^\]\n]+\] )/);
    const messages: any[] = [];
    let lastTs = 0;
    let unparsed = 0;
    let idx = 0;

    for (const raw of blocks) {
        const block = raw.replace(/^\n+/, "").replace(/\n+$/, "");
        const first = block.match(/^\[([^\]\n]+)\] (.*)(?:\n|$)/);
        if (!first) continue;
        let author = first[2].trim();
        let pinned = false;
        if (/ \(pinned\)$/.test(author)) { pinned = true; author = author.replace(/ \(pinned\)$/, ""); }
        let ts = parseLooseDate(first[1]);
        if (ts == null) { unparsed++; ts = lastTs || 1420070400000 + 1000; }
        if (ts < lastTs) ts = lastTs;
        lastTs = ts;

        const rest = block.slice(first[0].length);
        const content: string[] = [];
        const attachments: string[] = [];
        const reactions: any[] = [];
        let section: "content" | "attachments" | "embed" | "reactions" | "stickers" = "content";
        const embedLines: string[] = [];
        const stickerLines: string[] = [];

        for (const line of rest.split("\n")) {
            const sec = line.match(/^\{(Attachments|Embed|Reactions|Stickers)\}$/);
            if (sec) { section = sec[1].toLowerCase() as any; continue; }
            if (section === "content") content.push(line);
            else if (section === "attachments") { if (line.trim()) attachments.push(line.trim()); }
            else if (section === "reactions") {
                for (const part of line.split(/\s+(?=\S+ \(\d+\))/)) {
                    const mm = part.trim().match(/^(.+?) \((\d+)\)$/);
                    if (mm) reactions.push({ emoji: { id: null, name: mm[1], animated: false }, count: Number(mm[2]) });
                }
            } else if (section === "embed") embedLines.push(line);
            else if (section === "stickers") { if (line.trim()) stickerLines.push(line.trim()); }
        }

        let contentText = content.join("\n").replace(/\n+$/, "");
        const embedText = embedLines.join("\n").trim();
        if (embedText) contentText += `${contentText ? "\n" : ""}${embedText}`;
        if (stickerLines.length) contentText += `${contentText ? "\n" : ""}${stickerLines.map(s => `*[sticker: ${s}]*`).join("\n")}`;

        messages.push({
            id: syntheticId(ts, idx++),
            type: 0,
            timestamp: new Date(ts).toISOString(),
            content: contentText,
            author: { id: `name:${author}`, username: author, global_name: author },
            attachments: attachments.map((u, n) => withLocalFile({
                id: `${idx}-${n}`, url: u, filename: filenameFromLink(u), size: 0,
            }, resolver)),
            embeds: [],
            reactions,
            pinned,
        });
    }
    if (!messages.length) throw new Error("no messages found - is this a DiscordChatExporter TXT file?");
    if (unparsed) warnings.push(`${unparsed} date(s) could not be read - they use the previous message's time`);
    warnings.push("TXT exports have no message ids/replies - only text, attachments, embeds-as-text and reactions are copied");
    return {
        key: `file:txt:${fileName}`,
        fileNames: [fileName],
        format: "txt",
        guildId: "0",
        guildName,
        channelId: `file:txt:${fileName}`,
        channelName: channelName || fileName.replace(/\.txt$/i, ""),
        categoryName,
        isThread: false,
        messages,
        pinnedIds: messages.filter(m => m.pinned).map(m => m.id),
        warnings,
    };
}

/* ------------------------------------------------------------------ */
/* HTML                                                                */
/* ------------------------------------------------------------------ */

function emojiFromImg(img: Element): string {
    const alt = img.getAttribute("alt") ?? "";
    const src = img.getAttribute("src") ?? "";
    const m = src.match(/\/emojis\/(\d+)\.(\w+)/);
    if (m) {
        const name = (img.getAttribute("title") ?? alt).replace(/:/g, "") || "emoji";
        return `<${m[2] === "gif" ? "a" : ""}:${name}:${m[1]}>`;
    }
    return alt;
}

function htmlToMarkdown(node: Node): string {
    let out = "";
    node.childNodes.forEach(n => {
        if (n.nodeType === 3) { out += n.textContent ?? ""; return; }
        if (n.nodeType !== 1) return;
        const el = n as Element;
        const tag = el.tagName.toLowerCase();
        const cls = el.getAttribute("class") ?? "";
        const inner = () => htmlToMarkdown(el);
        if (tag === "br") out += "\n";
        else if (tag === "img") out += emojiFromImg(el);
        else if (tag === "strong" || tag === "b") out += `**${inner()}**`;
        else if (tag === "em" || tag === "i") out += `*${inner()}*`;
        else if (tag === "u") out += `__${inner()}__`;
        else if (tag === "s" || tag === "del") out += `~~${inner()}~~`;
        else if (tag === "code" || tag === "pre") {
            const text = el.textContent ?? "";
            if (/multiline/.test(cls) || tag === "pre" || text.includes("\n")) {
                const lang = (cls.match(/language-([\w+-]+)/) ?? [])[1] ?? "";
                out += `\`\`\`${lang}\n${text}\n\`\`\``;
            } else out += `\`${text}\``;
        } else if (/spoiler/.test(cls)) out += `||${inner()}||`;
        else if (/markdown-quote-content/.test(cls)) out += inner().split("\n").map(l => `> ${l}`).join("\n");
        else if (/markdown-quote-border/.test(cls)) out += "";
        else if (tag === "a") {
            const href = el.getAttribute("href") ?? "";
            const text = inner();
            out += !href || text === href || /^https?:/.test(text) ? (href || text) : `${text} (${href})`;
        } else out += inner();
    });
    return out;
}

function parseHtml(text: string, fileName: string, resolver: FileResolver): ImportedChannel {
    const template = document.createElement("template");
    template.innerHTML = text;
    const doc = template.content;
    const warnings: string[] = [];

    // <title>Guild - Category - channel [channelId]</title>
    const title = (doc.querySelector("title")?.textContent ?? "").trim();
    const idMatch = title.match(/\[(\d{15,25})\]\s*$/);
    const titleParts = title.replace(/\s*\[\d+\]\s*$/, "").split(" - ");
    const guildName = (doc.querySelector(".preamble__guild-name")?.textContent ?? titleParts[0] ?? "").trim();
    const entries = [...doc.querySelectorAll(".preamble__entry")].map(e => (e.textContent ?? "").trim());
    const chanEntry = entries.find(e => e && e !== guildName && !e.startsWith("Topic")) ?? "";
    let channelName = titleParts.length ? titleParts[titleParts.length - 1].trim() : "";
    let categoryName = titleParts.length >= 3 ? titleParts[titleParts.length - 2].trim() : "";
    if (chanEntry.includes(" / ")) {
        const parts = chanEntry.split(" / ");
        channelName = (parts.pop() ?? channelName).trim();
        categoryName = parts.join(" / ").trim();
    } else if (chanEntry && !channelName) channelName = chanEntry;

    const messages: any[] = [];
    const byId = new Map<string, any>();
    let guildId = "0";
    const iconSrc = doc.querySelector(".preamble__guild-icon")?.getAttribute("src") ?? "";
    const gm = iconSrc.match(/icons\/(\d+)\//);
    if (gm) guildId = gm[1];

    let group: { name: string; nick: string; id: string; avatar: string; bot: boolean; } | null = null;

    doc.querySelectorAll(".chatlog__message-group").forEach(g => {
        const authorEl = g.querySelector(".chatlog__author");
        if (authorEl) {
            const avatarEl = g.querySelector(".chatlog__avatar");
            group = {
                name: authorEl.getAttribute("title") ?? authorEl.textContent ?? "Unknown",
                nick: (authorEl.textContent ?? "").trim(),
                id: authorEl.getAttribute("data-user-id") ?? `name:${authorEl.getAttribute("title") ?? authorEl.textContent}`,
                avatar: avatarEl?.getAttribute("src") ?? "",
                bot: !!g.querySelector(".chatlog__bot-tag, .chatlog__bot-label"),
            };
        }
        g.querySelectorAll(".chatlog__message-container, [data-message-id]").forEach(c => {
            const id = c.getAttribute("data-message-id") ?? (c.getAttribute("id") ?? "").replace(/^chatlog__message-container-/, "");
            if (!/^\d{15,25}$/.test(id) || byId.has(id)) return;
            const ts = snowflakeTime(id);
            const contentEl = c.querySelector(".chatlog__content");
            const content = contentEl ? htmlToMarkdown(contentEl).replace(/\n+$/, "") : "";

            const attachments: any[] = [];
            c.querySelectorAll(".chatlog__attachment").forEach((a, n) => {
                const link = a.querySelector("a[href]");
                const href = link?.getAttribute("href") ?? a.querySelector("img,video,audio,source")?.getAttribute("src") ?? "";
                if (!href) return;
                const nameEl = a.querySelector(".chatlog__attachment-generic-name");
                const base = filenameFromLink(href);
                attachments.push(withLocalFile({ id: `${id}-${n}`, url: href, filename: (nameEl?.textContent ?? "").trim() || base, size: 0 }, resolver));
            });

            const embeds: any[] = [];
            c.querySelectorAll(".chatlog__embed").forEach(e => {
                const o: any = { type: "rich" };
                const t = e.querySelector(".chatlog__embed-title");
                if (t) { o.title = (t.textContent ?? "").trim(); const href = t.querySelector("a")?.getAttribute("href"); if (href) o.url = href; }
                const d = e.querySelector(".chatlog__embed-description");
                if (d) o.description = htmlToMarkdown(d).trim();
                const an = e.querySelector(".chatlog__embed-author-name");
                if (an) o.author = { name: (an.textContent ?? "").trim() };
                const pill = e.querySelector(".chatlog__embed-color-pill") as HTMLElement | null;
                const col = pill?.getAttribute("style")?.match(/#([0-9a-f]{6})/i) ?? pill?.getAttribute("style")?.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                if (col) o.color = col.length === 2 ? parseInt(col[1], 16) : (Number(col[1]) << 16) | (Number(col[2]) << 8) | Number(col[3]);
                const fields = [...e.querySelectorAll(".chatlog__embed-field")].map(f => ({
                    name: (f.querySelector(".chatlog__embed-field-name")?.textContent ?? "").trim(),
                    value: htmlToMarkdown(f.querySelector(".chatlog__embed-field-value") ?? f).trim(),
                    inline: /inline/.test(f.getAttribute("class") ?? ""),
                }));
                if (fields.length) o.fields = fields;
                const ft = e.querySelector(".chatlog__embed-footer-text");
                if (ft) o.footer = { text: (ft.textContent ?? "").trim() };
                const img = e.querySelector(".chatlog__embed-image, .chatlog__embed-generic-image")?.getAttribute("src");
                if (img) o.image = { url: img };
                const isPreview = o.url && content.includes(o.url) && !o.fields && !o.footer && !o.author;
                if (!isPreview && (o.title || o.description || o.fields || o.author || o.image)) embeds.push(o);
            });

            const reactions: any[] = [];
            c.querySelectorAll(".chatlog__reaction").forEach(r => {
                const img = r.querySelector("img.chatlog__emoji, img");
                const count = Number((r.querySelector(".chatlog__reaction-count")?.textContent ?? "1").trim()) || 1;
                const raw = img ? emojiFromImg(img) : (r.querySelector(".chatlog__reaction-emoji")?.textContent ?? "?");
                const cm = raw.match(/^<(a?):(\w+):(\d+)>$/);
                reactions.push({
                    emoji: cm ? { id: cm[3], name: cm[2], animated: !!cm[1] } : { id: null, name: raw, animated: false },
                    count,
                });
            });

            const stickers: any[] = [];
            c.querySelectorAll(".chatlog__sticker").forEach(st => {
                const media = st.querySelector("img, video");
                const src = media?.getAttribute("src") ?? "";
                const sm = src.match(/stickers\/(\d+)/);
                if (sm) stickers.push({ id: sm[1], name: media?.getAttribute("alt") ?? "sticker", format_type: /\.gif/i.test(src) ? 4 : 1 });
            });

            const refLink = c.querySelector(".chatlog__reference-link, .chatlog__reference");
            const onclick = refLink?.getAttribute("onclick") ?? c.querySelector("[onclick*='scrollToMessage']")?.getAttribute("onclick") ?? "";
            const refId = (onclick.match(/scrollToMessage\(event,\s*'(\d+)'\)/) ?? [])[1];

            const isSystem = !!c.querySelector(".chatlog__system-notification, .chatlog__system-notification-icon");
            const msg: any = {
                id,
                type: isSystem ? 999 : refId ? 19 : 0,
                timestamp: ts != null ? new Date(ts).toISOString() : undefined,
                content,
                author: {
                    id: group?.id ?? "0",
                    username: group?.name ?? "Unknown",
                    global_name: group?.nick || group?.name || "Unknown",
                    avatarUrl: group?.avatar,
                    bot: group?.bot,
                },
                attachments,
                embeds,
                sticker_items: stickers,
                reactions,
                message_reference: refId ? { message_id: refId } : undefined,
                pinned: false,
            };
            byId.set(id, msg);
            messages.push(msg);
        });
    });

    if (!messages.length) throw new Error("no messages found - is this a DiscordChatExporter HTML file?");
    for (const m of messages) if (m.message_reference) m.referenced_message = byId.get(m.message_reference.message_id);
    messages.sort((a, b) => cmpId(a.id, b.id));
    warnings.push("HTML exports lose some markdown/mention detail and pins - JSON gives the best result");

    const channelId = idMatch?.[1] ?? `file:html:${fileName}`;
    return {
        key: channelId,
        fileNames: [fileName],
        format: "html",
        guildId,
        guildName,
        channelId,
        channelName: channelName || fileName.replace(/\.html?$/i, ""),
        categoryName,
        isThread: false,
        messages,
        pinnedIds: [],
        warnings,
    };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export async function parseExportFile(file: File, resolver: FileResolver): Promise<ImportedChannel> {
    const text = await file.text();
    const lower = file.name.toLowerCase();
    const head = text.slice(0, 2000).trimStart();

    const fileId = file.webkitRelativePath || file.name;
    const result = lower.endsWith(".json") ? parseJson(text, file.name, resolver)
        : /\.html?$/.test(lower) || /^<!doctype html|^<html/i.test(head) ? parseHtml(text, file.name, resolver)
        : lower.endsWith(".csv") || /^AuthorID,/i.test(head) ? parseCsv(text, file.name, resolver, { channelName: "" })
        : parseTxt(text, file.name, resolver);
    if (result.key.startsWith("file:") && fileId !== file.name) {
        result.key = result.channelId = `file:${result.format}:${fileId}`;
    }
    return result;
}

export const IMPORT_EXTENSIONS = [".json", ".html", ".htm", ".txt", ".csv"];
