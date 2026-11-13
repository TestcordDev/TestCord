/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { resolveToText } from "../markdown";
import type { ExportFormat } from "../types";
import { escapeCsv, escapeXml, formatSize } from "../utils";
import { buildMessagesHtml } from "./html";
import {
    channelHeader, channelPath, isSystem, type MsgBuildCtx, partSuffix, rangeText, stamp, systemText, toPlainMessage, toXml, toYaml
} from "./shared";

const LINE = "=".repeat(62);

function header(ctx: MsgBuildCtx): string[] {
    const c = ctx.channel;
    const lines = [LINE, `Guild: ${c.guildName}`, `Channel: ${channelPath(c)}`];
    if (c.topic) lines.push(`Topic: ${c.topic.replace(/\s+/g, " ")}`);
    const range = rangeText(ctx.opts);
    if (range) lines.push(`Range: ${range}`);
    lines.push(`Messages: ${ctx.messages.length}${partSuffix(ctx)}`, `Exported: ${ctx.exportedAt.toLocaleString()}`, LINE, "");
    return lines;
}

const text = (ctx: MsgBuildCtx, s: string) => resolveToText(s, ctx.resolver, ctx.opts.use24h);

/* ───────────── TXT ───────────── */

function buildTxt(ctx: MsgBuildCtx): string {
    const lines = header(ctx);
    for (const m of ctx.messages) {
        const flags = `${m.editedTimestamp ? " (edited)" : ""}${m.isPinned ? " (pinned)" : ""}${m.deleted ? " [DELETED]" : ""}`;
        if (isSystem(m)) {
            lines.push(`[${stamp(ctx, m.timestamp)}] * ${m.author.name} ${systemText(m, ctx.resolver, ctx.opts.use24h)}`, "");
            continue;
        }
        if (m.replyPreview) lines.push(`  ↳ replying to ${m.replyPreview.authorName}: ${text(ctx, m.replyPreview.content)}`);
        else if (m.replyMissing) lines.push("  ↳ replying to a deleted message");
        lines.push(`[${stamp(ctx, m.timestamp)}] ${m.author.name}${m.author.bot ? " [BOT]" : ""}${flags}`);
        if (m.interaction) lines.push(`  used /${m.interaction.command}`);
        if (m.content) lines.push(text(ctx, m.content));
        if (m.forwarded) lines.push("  ↪ Forwarded:", ...text(ctx, m.forwarded.content).split("\n").map(l => `  | ${l}`));

        const files = [...m.attachments, ...(m.forwarded?.attachments ?? [])];
        if (files.length) {
            lines.push("{Attachments}");
            for (const a of files) lines.push(`${ctx.assets.resolve(a.url)} (${a.filename}, ${formatSize(a.size)})`);
        }
        if (m.embeds.length) {
            lines.push("{Embeds}");
            for (const e of m.embeds) {
                if (e.title) lines.push(text(ctx, e.title));
                if (e.description) lines.push(text(ctx, e.description));
                for (const f of e.fields) lines.push(`${text(ctx, f.name)}: ${text(ctx, f.value)}`);
                if (e.url) lines.push(e.url);
            }
        }
        if (m.stickers.length) lines.push("{Stickers}", ...m.stickers.map(s => s.url ?? s.name));
        if (m.poll) lines.push("{Poll}", m.poll.question, ...m.poll.answers.map(a => `  - ${a.text}${a.votes !== null ? ` (${a.votes})` : ""}`));
        if (m.reactions.length) lines.push("{Reactions}", m.reactions.map(r => `${r.emoji.name} (${r.count})`).join(" "));
        lines.push("");
    }
    return lines.join("\n");
}

/* ───────────── Markdown ───────────── */

function buildMd(ctx: MsgBuildCtx): string {
    const c = ctx.channel;
    const range = rangeText(ctx.opts);
    const lines = [`# ${c.guildName} - ${channelPath(c)}`];
    if (c.topic) lines.push(`> ${c.topic.replace(/\s+/g, " ")}`);
    lines.push(`*${ctx.messages.length} messages${partSuffix(ctx)}${range ? ` · ${range}` : ""} · exported ${ctx.exportedAt.toLocaleString()}*`, "");

    let lastDay = "";
    for (const m of ctx.messages) {
        const day = m.timestamp.slice(0, 10);
        if (day !== lastDay) { lines.push(`## ${day}`, ""); lastDay = day; }
        if (isSystem(m)) {
            lines.push(`*${stamp(ctx, m.timestamp)} - ${m.author.name} ${systemText(m, ctx.resolver, ctx.opts.use24h)}*`, "");
            continue;
        }
        if (m.replyPreview) lines.push(`> **${m.replyPreview.authorName}**: ${text(ctx, m.replyPreview.content)}`, "");
        lines.push(`**${m.author.name}**${m.author.bot ? " `BOT`" : ""} - *${stamp(ctx, m.timestamp)}*${m.editedTimestamp ? " *(edited)*" : ""}${m.isPinned ? " 📌" : ""}${m.deleted ? " **[DELETED]**" : ""}`, "");
        if (m.content) lines.push(text(ctx, m.content), "");
        if (m.forwarded) lines.push(...text(ctx, m.forwarded.content).split("\n").map(l => `> ↪ ${l}`), "");
        for (const a of [...m.attachments, ...(m.forwarded?.attachments ?? [])]) {
            const url = ctx.assets.resolve(a.url);
            const isImg = /^image\//.test(a.contentType) || /\.(png|jpe?g|gif|webp)$/i.test(a.filename);
            lines.push(isImg ? `![${a.filename}](${url})` : `[${a.filename}](${url}) *(${formatSize(a.size)})*`, "");
        }
        for (const e of m.embeds) {
            const body = [e.title ? `**${text(ctx, e.title)}**` : "", e.description ? text(ctx, e.description) : "", e.url ?? ""].filter(Boolean).join("  \n");
            if (body) lines.push(...body.split("\n").map(l => `> ${l}`), "");
        }
        if (m.stickers.length) lines.push(m.stickers.map(s => `*Sticker: ${s.name}*`).join(" "), "");
        if (m.poll) lines.push(`**Poll: ${m.poll.question}**`, ...m.poll.answers.map(a => `- ${a.text}${a.votes !== null ? ` - ${a.votes}` : ""}`), "");
        if (m.reactions.length) lines.push(m.reactions.map(r => `${r.emoji.name} \`${r.count}\``).join(" "), "");
    }
    return lines.join("\n");
}

/* ───────────── JSON / JSONL / YAML / XML ───────────── */

function buildJson(ctx: MsgBuildCtx): string {
    const head = JSON.stringify(channelHeader(ctx), null, 2).slice(1, -2); // without the outer braces
    const msgs = ctx.messages.map(m => `    ${JSON.stringify(toPlainMessage(m, ctx), null, 2).replace(/\n/g, "\n    ")}`);
    return `{\n${head},\n  "messageCount": ${ctx.messages.length},\n  "messages": [${msgs.length ? `\n${msgs.join(",\n")}\n  ` : ""}]\n}\n`;
}

function buildJsonl(ctx: MsgBuildCtx): string {
    const base = { channelId: ctx.channel.id, channel: ctx.channel.name };
    return ctx.messages.map(m => JSON.stringify({ ...base, ...toPlainMessage(m, ctx) })).join("\n");
}

function buildYaml(ctx: MsgBuildCtx): string {
    return toYaml({ ...channelHeader(ctx), messageCount: ctx.messages.length, messages: ctx.messages.map(m => toPlainMessage(m, ctx)) });
}

function buildXml(ctx: MsgBuildCtx): string {
    const h = channelHeader(ctx);
    const body = ctx.messages.map(m => toXml(toPlainMessage(m, ctx), "message", 2)).join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<export type="messages" exportedAt="${escapeXml(h.exportedAt)}" messageCount="${ctx.messages.length}">\n${toXml(h.guild, "guild")}\n${toXml(h.channel, "channel")}\n  <messages>\n${body}\n  </messages>\n</export>\n`;
}

/* ───────────── CSV ───────────── */

function buildCsv(ctx: MsgBuildCtx): string {
    const rows: string[] = [
        // first six columns match DiscordChatExporter, the rest is extra
        ["AuthorID", "Author", "Date", "Content", "Attachments", "Reactions", "MessageID", "Type", "Edited", "Pinned", "Deleted", "ReplyTo", "Embeds"].map(escapeCsv).join(","),
    ];
    for (const m of ctx.messages) {
        rows.push([
            m.author.id,
            m.author.username,
            m.timestamp,
            isSystem(m) ? systemText(m, ctx.resolver, ctx.opts.use24h) : text(ctx, m.content),
            m.attachments.map(a => ctx.assets.resolve(a.url)).join(","),
            m.reactions.map(r => `${r.emoji.name} (${r.count})`).join(","),
            m.id,
            m.type,
            m.editedTimestamp ?? "",
            m.isPinned ? "yes" : "no",
            m.deleted ? "yes" : "no",
            m.reference?.messageId ?? "",
            m.embeds.map(e => e.url ?? e.title ?? "").filter(Boolean).join(","),
        ].map(escapeCsv).join(","));
    }
    return `\uFEFF${rows.join("\r\n")}\r\n`;
}

/* ───────────── BBCode ───────────── */

function bb(src: string): string {
    return src
        .replace(/```(?:\w+\n)?([\s\S]*?)```/g, "[code]$1[/code]")
        .replace(/`([^`]+)`/g, "[font=monospace]$1[/font]")
        .replace(/\*\*([\s\S]+?)\*\*/g, "[b]$1[/b]")
        .replace(/__([\s\S]+?)__/g, "[u]$1[/u]")
        .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)\*(?!\*)/g, "[i]$1[/i]")
        .replace(/~~([\s\S]+?)~~/g, "[s]$1[/s]")
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "[url=$2]$1[/url]");
}

function buildBbcode(ctx: MsgBuildCtx): string {
    const c = ctx.channel;
    const lines = [`[b]${c.guildName} - ${channelPath(c)}[/b]`, `[i]${ctx.messages.length} messages${partSuffix(ctx)} · exported ${ctx.exportedAt.toLocaleString()}[/i]`, ""];
    for (const m of ctx.messages) {
        const color = m.author.color && /^#[0-9a-f]{6}$/i.test(m.author.color) ? m.author.color : "#5865f2";
        if (isSystem(m)) { lines.push(`[i]${stamp(ctx, m.timestamp)} - ${m.author.name} ${systemText(m, ctx.resolver, ctx.opts.use24h)}[/i]`, ""); continue; }
        if (m.replyPreview) lines.push(`[quote=${m.replyPreview.authorName}]${bb(text(ctx, m.replyPreview.content))}[/quote]`);
        lines.push(`[b][color=${color}]${m.author.name}[/color][/b] [color=#949ba4](${stamp(ctx, m.timestamp)})[/color]${m.deleted ? " [color=#f23f43][DELETED][/color]" : ""}`);
        if (m.content) lines.push(bb(text(ctx, m.content)));
        for (const a of m.attachments) {
            const url = ctx.assets.resolve(a.url);
            lines.push(/^image\//.test(a.contentType) ? `[img]${url}[/img]` : `[url=${url}]${a.filename}[/url] (${formatSize(a.size)})`);
        }
        for (const e of m.embeds) {
            const body = [e.title, e.description ? text(ctx, e.description) : "", e.url].filter(Boolean).join("\n");
            if (body) lines.push(`[quote]${bb(body)}[/quote]`);
        }
        if (m.reactions.length) lines.push(m.reactions.map(r => `${r.emoji.name} x${r.count}`).join(" "));
        lines.push("");
    }
    return lines.join("\n");
}

export function buildMessagesFile(format: ExportFormat, ctx: MsgBuildCtx): string {
    switch (format) {
        case "html": return buildMessagesHtml(ctx);
        case "txt": return buildTxt(ctx);
        case "md": return buildMd(ctx);
        case "json": return buildJson(ctx);
        case "jsonl": return buildJsonl(ctx);
        case "csv": return buildCsv(ctx);
        case "xml": return buildXml(ctx);
        case "yaml": return buildYaml(ctx);
        case "bbcode": return buildBbcode(ctx);
        default: return buildMessagesHtml(ctx);
    }
}
