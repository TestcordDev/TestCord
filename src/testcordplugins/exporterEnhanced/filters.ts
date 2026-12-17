/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ExMessage, ExportOptions } from "./types";

/** Normal (user-written) message types. Everything else is a system message. */
export const isNormalType = (t: number) => t === 0 || t === 19 || t === 20 || t === 23;

const LINK_RE = /https?:\/\/\S+/i;

const tokens = (s: string) => s.split(/[,;\n]/).map(x => x.trim().toLowerCase()).filter(Boolean);

function matchesAuthor(m: ExMessage, list: string[]): boolean {
    const a = m.author;
    const names = [a.name, a.username, a.globalName ?? "", a.nickname ?? ""].map(x => x.toLowerCase());
    return list.some(t => t === a.id || names.includes(t.replace(/^@/, "")));
}

export function messageSearchText(m: ExMessage): string {
    const parts = [m.content];
    for (const a of m.attachments) parts.push(a.filename);
    for (const e of m.embeds) parts.push(e.title ?? "", e.description ?? "", ...e.fields.map(f => `${f.name} ${f.value}`));
    if (m.poll) parts.push(m.poll.question);
    if (m.forwarded) parts.push(m.forwarded.content);
    return parts.join("\n");
}

export interface CompiledFilter {
    test(m: ExMessage): boolean;
    /** non-null when the user typed an invalid regex */
    error: string | null;
    active: boolean;
}

export function compileFilter(o: ExportOptions): CompiledFilter {
    const include = tokens(o.authorsInclude);
    const exclude = tokens(o.authorsExclude);

    let error: string | null = null;
    let matcher: ((text: string) => boolean) | null = null;

    if (o.contains.trim()) {
        if (o.useRegex) {
            try {
                const re = new RegExp(o.contains, o.caseSensitive ? "" : "i");
                matcher = t => re.test(t);
            } catch (e: any) {
                error = `Invalid regular expression: ${e?.message ?? e}`;
            }
        } else {
            const needle = o.caseSensitive ? o.contains : o.contains.toLowerCase();
            matcher = t => (o.caseSensitive ? t : t.toLowerCase()).includes(needle);
        }
    }

    const checks: Array<(m: ExMessage) => boolean> = [];
    if (include.length) checks.push(m => matchesAuthor(m, include));
    if (exclude.length) checks.push(m => !matchesAuthor(m, exclude));
    if (matcher) checks.push(m => matcher!(messageSearchText(m)));
    if (o.minLength > 0) checks.push(m => m.content.length >= o.minLength);
    if (o.onlyWithAttachments) checks.push(m => m.attachments.length > 0 || (m.forwarded?.attachments.length ?? 0) > 0);
    if (o.onlyWithEmbeds) checks.push(m => m.embeds.length > 0);
    if (o.onlyWithLinks) checks.push(m => LINK_RE.test(m.content) || m.embeds.some(e => !!e.url));
    if (o.onlyWithReactions) checks.push(m => m.reactions.length > 0);
    if (o.onlyPinned) checks.push(m => m.isPinned);
    if (o.hideBots) checks.push(m => !m.author.bot);
    if (o.hideSystem) checks.push(m => isNormalType(m.type));

    return {
        error,
        active: checks.length > 0,
        test: m => { for (const c of checks) if (!c(m)) return false; return true; },
    };
}

/** Removes the parts the user switched off. Returns new objects only where something changes. */
export function applyContentToggles(m: ExMessage, o: ExportOptions): ExMessage {
    if (
        (o.includeAttachments || (!m.attachments.length && !m.forwarded?.attachments.length))
        && (o.includeEmbeds || !m.embeds.length)
        && (o.includeReactions || !m.reactions.length)
        && (o.includeStickers || !m.stickers.length)
        && (o.includeReplies || (!m.replyPreview && !m.replyMissing))
        && (o.includePolls || !m.poll)
    ) return m;

    return {
        ...m,
        attachments: o.includeAttachments ? m.attachments : [],
        forwarded: m.forwarded && !o.includeAttachments ? { ...m.forwarded, attachments: [] } : m.forwarded,
        embeds: o.includeEmbeds ? m.embeds : [],
        reactions: o.includeReactions ? m.reactions : [],
        stickers: o.includeStickers ? m.stickers : [],
        replyPreview: o.includeReplies ? m.replyPreview : null,
        replyMissing: o.includeReplies ? m.replyMissing : false,
        poll: o.includePolls ? m.poll : null,
    };
}
