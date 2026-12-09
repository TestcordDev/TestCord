/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { formatStickerURL } from "@plugins/expressionManager/stickers";
import { parseUrl } from "@utils/misc";
import { Guild, Message, User } from "@vencord/discord-types";
import { ChannelStore, GuildMemberStore, GuildStore, IconUtils, moment, SnowflakeUtils } from "@webpack/common";

export interface Media {
    url: string;
    filename: string;
}

export interface Source {
    username: string;
    displayname: string;
    userid: string;
    messageid: string;
    channel: string;
    server: string;
    time: number;
}

export function originalUrl(value: string) {
    const url = parseUrl(value);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.port
        || !["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net"].includes(url.hostname)) return null;
    if (url.hostname === "media.discordapp.net" && url.pathname.startsWith("/attachments/")) url.hostname = "cdn.discordapp.com";
    for (const key of ["width", "height", "format", "quality"]) url.searchParams.delete(key);
    return url.href;
}

export function mediaFromUrl(url: string, inMessage: Media[] = []): Media | null {
    const full = originalUrl(url);
    if (!full) return null;
    const path = new URL(full).pathname;
    const known = inMessage.find(media => new URL(media.url).pathname === path);
    if (known) return known;
    const name = new URL(full).pathname.split("/").pop() || "file";
    try {
        return { url: full, filename: decodeURIComponent(name) };
    } catch {
        return { url: full, filename: name };
    }
}

export function collectMedia(message: Message, includeEmbeds: boolean): Media[] {
    const items = new Map<string, Media>();
    const add = (url: string | undefined, filename?: string) => {
        if (!url) return;
        const media = mediaFromUrl(url);
        if (media) items.set(media.url, { ...media, filename: filename ?? media.filename });
    };
    for (const msg of [message, ...message.messageSnapshots.map(s => s.message)]) {
        for (const attachment of msg.attachments) add(attachment.url, attachment.filename);
        if (!includeEmbeds) continue;
        for (const embed of msg.embeds) {
            if (embed.video?.proxyURL) add(embed.video.proxyURL);
            else if (embed.image || embed.images?.length) [embed.image, ...(embed.images ?? [])].forEach(image => add(image?.proxyURL));
            else if (embed.type === "image") add(embed.thumbnail?.proxyURL);
        }
    }
    return [...items.values()];
}

export function collectEmojis(message: Message): Media[] {
    const items = new Map<string, Media>();
    for (const msg of [message, ...message.messageSnapshots.map(s => s.message)]) {
        for (const [, animated, name, id] of msg.content.matchAll(/<(a?):(\w+):(\d+)>/g)) {
            items.set(id, { url: IconUtils.getEmojiURL({ id, animated: !!animated, size: 4096 }), filename: `${name}.${animated ? "gif" : "png"}` });
        }
        for (const sticker of msg.stickerItems) {
            if (sticker.format_type === 3) continue;
            items.set(sticker.id, { url: formatStickerURL(sticker, 4096), filename: `${sticker.name}.${sticker.format_type === 4 ? "gif" : "png"}` });
        }
    }
    return [...items.values()];
}

export function userMedia(user: User, guildId?: string): { label: string; media: Media; }[] {
    const out: { label: string; media: Media; }[] = [];
    if (user.avatar) out.push({ label: "Avatar", media: { url: IconUtils.getUserAvatarURL(user, true, 4096), filename: `${user.username} avatar.${user.avatar.startsWith("a_") ? "gif" : "png"}` } });
    const member = guildId ? GuildMemberStore.getMember(guildId, user.id) : null;
    if (guildId && member?.avatar) out.push({ label: "Server Avatar", media: { url: IconUtils.getGuildMemberAvatarURLSimple({ guildId, userId: user.id, avatar: member.avatar, canAnimate: true, size: 4096 }), filename: `${user.username} server avatar.${member.avatar.startsWith("a_") ? "gif" : "png"}` } });
    return out;
}

export function bannerMedia(user: User, banner: string | null | undefined, guildId?: string): Media | null {
    if (!banner) return null;
    const url = guildId
        ? IconUtils.getGuildMemberBannerURL({ id: user.id, guildId, banner, canAnimate: true, size: 4096 })
        : IconUtils.getUserBannerURL({ id: user.id, banner, canAnimate: true, size: 4096 });
    return url ? { url, filename: `${user.username}${guildId ? " server" : ""} banner.${banner.startsWith("a_") ? "gif" : "png"}` } : null;
}

export function guildMedia(guild: Guild): { label: string; media: Media; }[] {
    const out: { label: string; media: Media; }[] = [];
    const add = (label: string, url: string | null | undefined) => {
        const media = url ? mediaFromUrl(url) : null;
        if (media) out.push({ label, media: { ...media, filename: `${guild.name} ${label.toLowerCase()}.${media.filename.split(".").pop()}` } });
    };
    if (guild.icon) add("Server Icon", IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, canAnimate: true, size: 4096 }));
    if (guild.banner) add("Server Banner", IconUtils.getGuildBannerURL(guild, true));
    if (guild.splash) add("Invite Background", IconUtils.getGuildSplashURL(guild));
    return out;
}

export function sourceFromMessage(message: Message): Source {
    const channel = ChannelStore.getChannel(message.channel_id);
    return {
        ...sourceFromUser(message.author),
        messageid: message.id,
        channel: channel?.name || "DM",
        server: channel?.guild_id ? GuildStore.getGuild(channel.guild_id)?.name ?? "" : "Direct Messages",
        time: SnowflakeUtils.extractTimestamp(message.id)
    };
}

export function sourceFromUser(user: User): Source {
    return { username: user.username, displayname: user.globalName ?? user.username, userid: user.id, messageid: "", channel: "", server: "", time: Date.now() };
}

export function applyTemplate(template: string, media: Media, source: Source | undefined, index: number) {
    const date = moment(source?.time ?? Date.now());
    const dot = media.filename.lastIndexOf(".");
    const tokens: Record<string, string> = {
        filename: media.filename,
        name: dot > 0 ? media.filename.slice(0, dot) : media.filename,
        ext: dot > 0 ? media.filename.slice(dot + 1) : "",
        index: String(index + 1),
        date: date.format("YYYY-MM-DD"),
        time: date.format("HH-mm-ss"),
        username: source?.username ?? "",
        displayname: source?.displayname ?? "",
        userid: source?.userid ?? "",
        messageid: source?.messageid ?? "",
        channel: source?.channel ?? "",
        server: source?.server ?? ""
    };
    const out = template.replace(/\{(\w+)\}/g, (match, key: string) => tokens[key.toLowerCase()]?.replace(/[/\\]/g, "_") ?? match).trim() || media.filename;
    return !tokens.ext || out.toLowerCase().endsWith(`.${tokens.ext.toLowerCase()}`) ? out : `${out}.${tokens.ext}`;
}
