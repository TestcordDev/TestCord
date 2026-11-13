/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isNormalType } from "../filters";
import { resolveToText } from "../markdown";
import type { AssetResolver, ChannelInfo, ExMessage, ExportOptions, Resolver } from "../types";
import { escapeXml, formatDuration, formatStamp } from "../utils";

export interface MsgBuildCtx {
    channel: ChannelInfo;
    messages: ExMessage[];
    opts: ExportOptions;
    resolver: Resolver;
    assets: AssetResolver;
    exportedAt: Date;
    part: { index: number; total: number; } | null;
    totalMessages: number;
}

const TYPE_NAMES: Record<number, string> = {
    0: "Default", 1: "RecipientAdd", 2: "RecipientRemove", 3: "Call", 4: "ChannelNameChange", 5: "ChannelIconChange",
    6: "ChannelPinnedMessage", 7: "GuildMemberJoin", 8: "ThreadBoost", 9: "BoostTier1", 10: "BoostTier2", 11: "BoostTier3",
    12: "ChannelFollowAdd", 14: "GuildDiscoveryDisqualified", 15: "GuildDiscoveryRequalified", 18: "ThreadCreated", 19: "Reply",
    20: "ChatInputCommand", 21: "ThreadStarterMessage", 22: "GuildInviteReminder", 23: "ContextMenuCommand", 24: "AutoModerationAction",
    25: "RoleSubscriptionPurchase", 27: "StageStart", 28: "StageEnd", 29: "StageSpeaker", 31: "StageTopic",
};

export const typeName = (t: number) => TYPE_NAMES[t] ?? `Type${t}`;

export function systemText(m: ExMessage, r: Resolver, use24h: boolean): string {
    const target = m.mentions[0]?.name ?? "someone";
    switch (m.type) {
        case 1: return `added ${target} to the group.`;
        case 2: return `removed ${target} from the group.`;
        case 3: {
            if (!m.callEndedTimestamp) return "started a call.";
            const ms = new Date(m.callEndedTimestamp).getTime() - new Date(m.timestamp).getTime();
            return `started a call that lasted ${formatDuration(ms)}.`;
        }
        case 4: return `changed the channel name: ${m.content}`;
        case 5: return "changed the group icon.";
        case 6: return "pinned a message to this channel.";
        case 7: return "joined the server.";
        case 8: return "just boosted the server!";
        case 9: return "just boosted the server! It has reached Level 1.";
        case 10: return "just boosted the server! It has reached Level 2.";
        case 11: return "just boosted the server! It has reached Level 3.";
        case 18: return `started a thread: ${m.threadName ?? m.content}`;
        case 21: return "started a thread.";
        case 24: return `AutoMod: ${resolveToText(m.content, r, use24h)}`;
        case 27: return `started a stage: ${m.content}`;
        case 28: return "ended the stage.";
        case 31: return `changed the stage topic: ${m.content}`;
        default: return `[${typeName(m.type)}] ${resolveToText(m.content, r, use24h)}`.trim();
    }
}

export const isSystem = (m: ExMessage) => !isNormalType(m.type);

export function rangeText(o: ExportOptions): string {
    if (o.after && o.before) return `${o.after} → ${o.before}`;
    if (o.after) return `after ${o.after}`;
    if (o.before) return `before ${o.before}`;
    return "";
}

export function partSuffix(ctx: MsgBuildCtx): string {
    return ctx.part && ctx.part.total > 1 ? ` (part ${ctx.part.index}/${ctx.part.total})` : "";
}

export function channelPath(c: ChannelInfo): string {
    const plain = c.type === 1 || c.type === 3 || c.type === 10 || c.type === 11 || c.type === 12;
    const name = plain ? c.name : `#${c.name}`;
    return c.categoryName ? `${c.categoryName} / ${name}` : name;
}

export function stamp(ctx: MsgBuildCtx, iso: string | null | undefined, seconds = false) {
    return formatStamp(iso, ctx.opts.use24h, seconds);
}

/* ───────────── generic serialisers (JSON / XML / YAML) ───────────── */

const CUSTOM_EMOJI_RE = /<(a?):(\w{2,32}):(\d{15,25})>/g;

/** DiscordChatExporter-compatible message shape. */
export function toPlainMessage(m: ExMessage, ctx: MsgBuildCtx) {
    const { assets, resolver, opts } = ctx;
    const emojiUrlOf = (e: { imageUrl: string | null; }) => (e.imageUrl ? assets.resolve(e.imageUrl) : null);

    const inlineEmojis = [...m.content.matchAll(CUSTOM_EMOJI_RE)].map(x => ({
        id: x[3], name: x[2], code: x[2], isAnimated: x[1] === "a",
        imageUrl: assets.resolve(`https://cdn.discordapp.com/emojis/${x[3]}.${x[1] === "a" ? "gif" : "webp"}?size=64&quality=lossless`),
    }));

    return {
        id: m.id,
        type: typeName(m.type),
        timestamp: m.timestamp,
        timestampEdited: m.editedTimestamp,
        callEndedTimestamp: m.callEndedTimestamp,
        isPinned: m.isPinned,
        isDeleted: m.deleted,
        content: resolveToText(m.content, resolver, opts.use24h),
        author: {
            id: m.author.id,
            name: m.author.username,
            discriminator: m.author.discriminator,
            nickname: m.author.name,
            color: m.author.color,
            isBot: m.author.bot,
            avatarUrl: opts.includeAvatars ? assets.resolve(m.author.avatarUrl) : null,
        },
        attachments: m.attachments.map(a => ({
            id: a.id, url: assets.resolve(a.url), fileName: a.filename, sizeBytes: a.size,
            contentType: a.contentType, width: a.width, height: a.height, description: a.description,
        })),
        embeds: m.embeds.map(e => ({
            title: e.title ?? null, url: e.url ?? null, timestamp: e.timestamp ?? null,
            description: e.description ? resolveToText(e.description, resolver, opts.use24h) : null,
            color: e.color ?? null, provider: e.provider ?? null,
            author: e.author ?? null, footer: e.footer ?? null,
            fields: e.fields, thumbnail: e.thumbnail ?? null, image: e.image ?? null, video: e.video ?? null,
        })),
        stickers: m.stickers.map(s => ({ id: s.id, name: s.name, formatType: s.formatType, sourceUrl: s.url })),
        reactions: m.reactions.map(r => ({
            emoji: { id: r.emoji.id, name: r.emoji.name, code: r.emoji.name, isAnimated: r.emoji.animated, imageUrl: emojiUrlOf(r.emoji) },
            count: r.count,
        })),
        mentions: m.mentions,
        reference: m.reference,
        interaction: m.interaction,
        poll: m.poll,
        forwarded: m.forwarded ? {
            timestamp: m.forwarded.timestamp,
            content: resolveToText(m.forwarded.content, resolver, opts.use24h),
            attachments: m.forwarded.attachments.map(a => ({ id: a.id, url: assets.resolve(a.url), fileName: a.filename, sizeBytes: a.size })),
        } : null,
        buttons: m.buttons,
        inlineEmojis,
    };
}

export function channelHeader(ctx: MsgBuildCtx) {
    const { channel: c, opts } = ctx;
    return {
        guild: { id: c.guildId ?? "0", name: c.guildName, iconUrl: c.guildIconUrl },
        channel: { id: c.id, type: c.type, categoryId: c.categoryId, category: c.categoryName, name: c.name, topic: c.topic },
        dateRange: { after: opts.after || null, before: opts.before || null },
        exportedAt: ctx.exportedAt.toISOString(),
        part: ctx.part,
    };
}

/* YAML: JSON scalars are valid YAML 1.2 scalars, so strings are always emitted JSON-quoted. */
const YAML_KEY = /^[A-Za-z_][\w-]*$/;
const isScalar = (v: unknown) => v === null || v === undefined || typeof v !== "object";
const yScalar = (v: unknown) => (v === null || v === undefined ? "null" : typeof v === "string" ? JSON.stringify(v) : String(v));
const isEmptyContainer = (v: unknown) => (Array.isArray(v) ? !v.length : !Object.keys(v as object).length);

export function toYaml(value: unknown, indent = 0): string {
    const pad = "  ".repeat(indent);
    if (Array.isArray(value)) {
        if (!value.length) return `${pad}[]`;
        return value.map(v => {
            if (isScalar(v)) return `${pad}- ${yScalar(v)}`;
            if (isEmptyContainer(v)) return `${pad}- ${Array.isArray(v) ? "[]" : "{}"}`;
            return `${pad}-\n${toYaml(v, indent + 1)}`;
        }).join("\n");
    }
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
        if (!entries.length) return `${pad}{}`;
        return entries.map(([k, v]) => {
            const key = YAML_KEY.test(k) ? k : JSON.stringify(k);
            if (isScalar(v)) return `${pad}${key}: ${yScalar(v)}`;
            if (isEmptyContainer(v)) return `${pad}${key}: ${Array.isArray(v) ? "[]" : "{}"}`;
            return `${pad}${key}:\n${toYaml(v, indent + 1)}`;
        }).join("\n");
    }
    return `${pad}${yScalar(value)}`;
}

/* XML */
const singular = (k: string) => (k.endsWith("ies") ? `${k.slice(0, -3)}y` : k.endsWith("s") ? k.slice(0, -1) : "item");
const xmlName = (k: string) => (/^[A-Za-z_][\w.-]*$/.test(k) ? k : "item");

export function toXml(value: unknown, tag: string, indent = 1): string {
    const pad = "  ".repeat(indent);
    const t = xmlName(tag);
    if (value === null || value === undefined) return `${pad}<${t}/>`;
    if (Array.isArray(value)) {
        if (!value.length) return `${pad}<${t}/>`;
        return `${pad}<${t}>\n${value.map(v => toXml(v, singular(tag), indent + 1)).join("\n")}\n${pad}</${t}>`;
    }
    if (typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
        if (!entries.length) return `${pad}<${t}/>`;
        return `${pad}<${t}>\n${entries.map(([k, v]) => toXml(v, k, indent + 1)).join("\n")}\n${pad}</${t}>`;
    }
    return `${pad}<${t}>${escapeXml(value)}</${t}>`;
}
