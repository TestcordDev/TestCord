/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Resolver } from "./types";
import { escapeHtml, formatLongDate, formatMediumDateTime, formatShortTime, safeUrl } from "./utils";

export interface MdEnv {
    resolver: Resolver;
    asset(url: string | null | undefined): string;
    use24h: boolean;
}

const emojiUrl = (id: string, animated: boolean) => `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "webp"}?size=64&quality=lossless`;

const PH_OPEN = "\uE000";
const PH_CLOSE = "\uE001";
const PH_RE = /\uE000(\d+)\uE001/g;

const EMOJI_ONLY = /^(?:\s|<a?:\w{2,32}:\d{15,25}>|\p{Extended_Pictographic}|\u200d|\ufe0f)+$/u;
const EMOJI_COUNT = /<a?:\w{2,32}:\d{15,25}>|\p{Extended_Pictographic}/gu;

export function isJumbo(content: string): boolean {
    const t = content.trim();
    if (!t || !EMOJI_ONLY.test(t)) return false;
    return (t.match(EMOJI_COUNT)?.length ?? 0) <= 27;
}

function timestampText(unix: number, style: string | undefined, use24h: boolean): string {
    const d = new Date(unix * 1000);
    if (Number.isNaN(d.getTime())) return "Invalid date";
    switch (style) {
        case "t": return formatShortTime(d, use24h);
        case "T": return `${formatShortTime(d, use24h)}:${String(d.getSeconds()).padStart(2, "0")}`;
        case "d": return d.toLocaleDateString();
        case "D": return formatLongDate(d);
        case "R": {
            const diff = Math.round((d.getTime() - Date.now()) / 1000);
            const abs = Math.abs(diff);
            const units: Array<[number, Intl.RelativeTimeFormatUnit]> = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];
            for (const [secs, unit] of units) {
                if (abs >= secs) return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.round(diff / secs), unit);
            }
            return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(diff, "second");
        }
        case "F": return `${d.toLocaleDateString(undefined, { dateStyle: "full" } as any)} ${formatShortTime(d, use24h)}`;
        default: return formatMediumDateTime(d, use24h);
    }
}

/** Resolves mentions, custom emoji and timestamps to readable text (for non-HTML formats). */
export function resolveToText(src: string, resolver: Resolver, use24h = true): string {
    if (!src) return "";
    return src
        .replace(/<@!?(\d+)>/g, (_, id) => `@${resolver.user(id) ?? "Unknown User"}`)
        .replace(/<@&(\d+)>/g, (_, id) => `@${resolver.role(id)?.name ?? "deleted-role"}`)
        .replace(/<#(\d+)>/g, (_, id) => `#${resolver.channel(id) ?? "unknown-channel"}`)
        .replace(/<a?:(\w{2,32}):\d{15,25}>/g, ":$1:")
        .replace(/<t:(-?\d+)(?::([tTdDfFR]))?>/g, (_, ts, style) => timestampText(Number(ts), style, use24h));
}

/** Strips Discord markdown to bare text (reply previews, CSV). */
export function stripMarkdown(src: string): string {
    return src
        .replace(/```[\w+#.-]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*\*|\*\*|__|~~|\|\|/g, "")
        .replace(/\[([^\]]+)\]\((?:<)?https?:\/\/[^)\s]+(?:>)?\)/g, "$1");
}

function emphasis(t: string): string {
    return t
        .replace(/\|\|([\s\S]+?)\|\|/g, '<span class="spoiler" tabindex="0">$1</span>')
        .replace(/\*\*\*([\s\S]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
        .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
        .replace(/__([\s\S]+?)__/g, "<u>$1</u>")
        .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?!\*)/g, "<em>$1</em>")
        .replace(/(?<![\w])_(?![\s_])([^_\n]+?)(?<!\s)_(?![\w])/g, "<em>$1</em>")
        .replace(/~~([\s\S]+?)~~/g, "<s>$1</s>");
}

/**
 * Discord markdown → HTML. Everything user-controlled is escaped *before* any tag is
 * produced; code spans / links / mentions are parked in placeholders so later passes
 * (emphasis etc.) cannot touch their insides.
 */
export function renderMarkdown(src: string, env: MdEnv, opts: { jumbo?: boolean; } = {}): string {
    if (!src) return "";

    const store: string[] = [];
    const hold = (html: string) => `${PH_OPEN}${store.push(html) - 1}${PH_CLOSE}`;
    const jumbo = opts.jumbo ?? isJumbo(src);

    let t = src.replace(/\r\n?/g, "\n");

    // code blocks and inline code first: their content is literal
    t = t.replace(/```(?:([\w+#.-]*)\n)?([\s\S]*?)```/g, (_, lang: string | undefined, code: string) =>
        hold(`<pre class="codeblock"><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ""}>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`));
    t = t.replace(/(`{1,2})(?!`)([\s\S]*?[^`])\1(?!`)/g, (_, _b: string, code: string) =>
        hold(`<code class="inline">${escapeHtml(code)}</code>`));

    t = escapeHtml(t);

    // <https://example.com> and [text](url)
    t = t.replace(/&lt;(https?:\/\/[^\s&]+?)&gt;/g, (_, url: string) => hold(`<a href="${safeUrl(url.replace(/&amp;/g, "&"))}" target="_blank" rel="noopener noreferrer">${url}</a>`));
    t = t.replace(/\[([^\]\n]+)\]\((?:&lt;)?(https?:\/\/[^\s)]+?)(?:&gt;)?(?:\s+&quot;[^)]*?&quot;)?\)/g, (_, label: string, url: string) =>
        hold(`<a href="${safeUrl(url.replace(/&amp;/g, "&"))}" target="_blank" rel="noopener noreferrer">${emphasis(label)}</a>`));

    // bare links
    t = t.replace(/https?:\/\/(?:(?!&lt;|&gt;|&quot;)[^\s\uE000\uE001])+/g, raw => {
        const trailing = /(?:[.,;:!?)\]]|&#39;)+$/.exec(raw)?.[0] ?? "";
        const url = trailing ? raw.slice(0, -trailing.length) : raw;
        return hold(`<a href="${safeUrl(url.replace(/&amp;/g, "&"))}" target="_blank" rel="noopener noreferrer">${url}</a>`) + trailing;
    });

    // mentions, channels, emoji, timestamps
    t = t.replace(/&lt;@!?(\d+)&gt;/g, (_, id: string) => hold(`<span class="mention">@${escapeHtml(env.resolver.user(id) ?? "Unknown User")}</span>`));
    t = t.replace(/&lt;@&amp;(\d+)&gt;/g, (_, id: string) => {
        const role = env.resolver.role(id);
        const style = role?.color ? ` style="color:${role.color};background:${role.color}22"` : "";
        return hold(`<span class="mention"${style}>@${escapeHtml(role?.name ?? "deleted-role")}</span>`);
    });
    t = t.replace(/&lt;#(\d+)&gt;/g, (_, id: string) => hold(`<span class="mention">#${escapeHtml(env.resolver.channel(id) ?? "unknown-channel")}</span>`));
    t = t.replace(/&lt;(a?):(\w{2,32}):(\d{15,25})&gt;/g, (_, a: string, name: string, id: string) =>
        hold(`<img class="emoji${jumbo ? " emoji--jumbo" : ""}" src="${safeUrl(env.asset(emojiUrl(id, a === "a")))}" alt=":${escapeHtml(name)}:" title=":${escapeHtml(name)}:" loading="lazy">`));
    t = t.replace(/&lt;t:(-?\d+)(?::([tTdDfFR]))?&gt;/g, (_, ts: string, style?: string) =>
        hold(`<span class="timestamp">${escapeHtml(timestampText(Number(ts), style, env.use24h))}</span>`));
    t = t.replace(/(?<![\w])@(everyone|here)\b/g, (_, w: string) => hold(`<span class="mention">@${w}</span>`));

    // block level: quotes, headings, lists, subtext
    const out: string[] = [];
    const lines = t.split("\n");
    let quote: string[] | null = null;
    let list: { tag: "ul" | "ol"; items: string[]; } | null = null;
    let multilineQuote = false;

    const flushQuote = () => { if (quote) { out.push(`<blockquote>${quote.join("<br>")}</blockquote>`); quote = null; } };
    const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map(i => `<li>${i}</li>`).join("")}</${list.tag}>`); list = null; } };

    for (let line of lines) {
        if (multilineQuote) { (quote ??= []).push(emphasis(line)); continue; }

        let m: RegExpExecArray | null;
        if ((m = /^&gt;&gt;&gt; ?(.*)$/.exec(line))) {
            flushList();
            multilineQuote = true;
            (quote ??= []).push(emphasis(m[1]));
        } else if ((m = /^&gt; ?(.*)$/.exec(line))) {
            flushList();
            (quote ??= []).push(emphasis(m[1]));
        } else if ((m = /^(\s*)[-*] (.+)$/.exec(line))) {
            flushQuote();
            if (list?.tag !== "ul") { flushList(); list = { tag: "ul", items: [] }; }
            list.items.push(emphasis(m[2]));
        } else if ((m = /^(\s*)\d+\. (.+)$/.exec(line))) {
            flushQuote();
            if (list?.tag !== "ol") { flushList(); list = { tag: "ol", items: [] }; }
            list.items.push(emphasis(m[2]));
        } else if ((m = /^(#{1,3}) (.+)$/.exec(line))) {
            flushQuote(); flushList();
            out.push(`<div class="h h${m[1].length}">${emphasis(m[2])}</div>`);
        } else if ((m = /^-# (.+)$/.exec(line))) {
            flushQuote(); flushList();
            out.push(`<div class="subtext">${emphasis(m[1])}</div>`);
        } else {
            flushQuote(); flushList();
            line = emphasis(line);
            out.push(line);
            out.push("\n");
        }
    }
    flushQuote();
    flushList();

    // plain lines were pushed as [text, "\n"] pairs; convert the separators to <br>, but never next to a block
    let html = "";
    for (let i = 0; i < out.length; i++) {
        if (out[i] === "\n") {
            const prev = out[i - 1];
            const next = out[i + 1];
            if (next === undefined) continue;
            const blockNext = next.startsWith("<blockquote") || next.startsWith("<ul") || next.startsWith("<ol") || next.startsWith("<div class=\"h") || next.startsWith("<div class=\"subtext");
            if (!blockNext && prev !== undefined) html += "<br>";
            continue;
        }
        html += out[i];
    }

    // restore placeholders (links can contain other placeholders → loop)
    for (let pass = 0; pass < 4 && html.includes(PH_OPEN); pass++) {
        html = html.replace(PH_RE, (_, i: string) => store[+i] ?? "");
    }
    return html;
}
