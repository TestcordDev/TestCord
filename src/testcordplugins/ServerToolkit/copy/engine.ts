/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { formatStickerURL } from "@plugins/expressionManager/stickers";
import { sleep } from "@utils/misc";
import type { Channel, Guild } from "@vencord/discord-types";
import { ChannelType, PermissionOverwriteType } from "@vencord/discord-types/enums";
import { ChannelStore, Constants, EmojiStore, GuildMemberStore, GuildRoleStore, GuildStore, IconUtils, PermissionsBits, PermissionStore, StickersStore, UserStore } from "@webpack/common";

import type { Report } from "../components";
import { readResponseBytes } from "../download";
import { discordRest as RestAPI } from "../requests";

type CopyTarget = { kind: "new"; name: string; } | { kind: "existing"; guildId: string; name?: string; };

export interface CopyOptions {
    source: Guild;
    target: CopyTarget;
    include: Record<"roles" | "channels" | "emojis" | "stickers" | "webhooks" | "serverSettings" | "ownNickname" | "otherNicknames" | "bots", boolean>;
    wipe: Record<"roles" | "channels" | "emojis" | "stickers", boolean>;
    limits: { emojis: number; stickers: number; nicknames: number; };
    signal: AbortSignal;
    onLog: Report;
}

interface Webhook {
    type: number;
    name: string;
    channel_id: string | null;
}

const channelTypes = new Set([
    ChannelType.GUILD_CATEGORY, ChannelType.GUILD_TEXT, ChannelType.GUILD_ANNOUNCEMENT,
    ChannelType.GUILD_VOICE, ChannelType.GUILD_STAGE_VOICE, ChannelType.GUILD_FORUM, ChannelType.GUILD_MEDIA,
]);

async function fetchAsset(url: string, maxBytes: number, signal: AbortSignal) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Asset download failed (HTTP ${response.status}).`);
    const bytes = await readResponseBytes(response, maxBytes, signal);
    return new Blob([bytes], { type: response.headers.get("content-type") ?? undefined });
}

async function imageData(url: string, maxBytes: number, signal: AbortSignal, format: "gif" | "png") {
    const asset = new URL(url);
    asset.pathname = asset.pathname.replace(/\.(?:gif|webp|png|jpe?g)$/, `.${format}`);
    asset.searchParams.delete("animated");
    const blob = await fetchAsset(asset.href, maxBytes, signal);
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read the image."));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

export async function runCopy({ source: initialSource, target, include, wipe, limits, signal, onLog }: CopyOptions) {
    const source = GuildStore.getGuild(initialSource.id) ?? initialSource;
    const currentUser = UserStore.getCurrentUser();
    const api = Constants.Endpoints;
    const existing = target.kind === "existing" ? GuildStore.getGuild(target.guildId) : null;
    if (target.kind === "existing" && (source.id === target.guildId || !existing || existing.ownerId !== currentUser.id)) {
        throw new Error("Choose a different server that you own.");
    }

    let warnings = 0;
    const warn = (text: string) => {
        warnings++;
        onLog(text, "warning");
    };
    async function attempt<T>(label: string, action: () => Promise<T>): Promise<T | undefined> {
        signal.throwIfAborted();
        try {
            return await action();
        } catch (error: unknown) {
            signal.throwIfAborted();
            const detail = error instanceof Error ? error.message
                : typeof error === "object" && error && "status" in error && typeof error.status === "number" ? `HTTP ${error.status}` : "Request failed";
            warn(`${label}: ${detail}`);
        }
    }

    onLog(`Source: ${source.name} (${source.id})`);
    const iconUrl = include.serverSettings ? IconUtils.getGuildIconURL({ id: source.id, icon: source.icon, size: 128 }) : null;
    const animateIcon = existing?.features.has("ANIMATED_ICON") && source.icon?.startsWith("a_");
    const icon = iconUrl ? await attempt("Could not copy the server icon", () => imageData(iconUrl, 1024 * 1024, signal, animateIcon ? "gif" : "png")) : undefined;
    signal.throwIfAborted();

    let targetId: string;
    if (target.kind === "new") {
        const { body } = await RestAPI.post({ url: api.GUILDS, body: { name: target.name, icon } });
        targetId = body.id;
        onLog(`Created ${body.name} (${targetId}).`, "success");
    } else {
        targetId = target.guildId;
        onLog(`Destination: ${existing?.name ?? targetId} (${targetId})`);
        if (target.name || icon) {
            await attempt("Could not update the server name or icon", () => RestAPI.patch({ url: api.GUILD(targetId), body: { name: target.name, icon } }));
        }
    }

    const copyableChannels = include.channels ? Object.values(ChannelStore.getMutableGuildChannelsForGuild(source.id) ?? {}).filter(channel =>
        channelTypes.has(channel.type) && PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)
    ) : [];
    const readTargetChannels = async (): Promise<Array<{ id: string; type: ChannelType; }>> => (await RestAPI.get({ url: api.GUILD_CHANNELS(targetId) })).body;
    async function deleteChannels(channels: Awaited<ReturnType<typeof readTargetChannels>>) {
        for (const channel of channels.slice().sort((a, b) => Number(a.type === ChannelType.GUILD_CATEGORY) - Number(b.type === ChannelType.GUILD_CATEGORY))) {
            await attempt(`Could not delete channel ${channel.id}`, () => RestAPI.del({ url: api.CHANNEL(channel.id) }));
            await sleep(400);
        }
    }

    const defaults = target.kind === "new" && copyableChannels.length ? await attempt("Could not list the default channels", readTargetChannels) : undefined;
    if (target.kind === "existing") {
        if (wipe.channels) {
            onLog("Deleting destination channels.");
            const channels = await attempt("Could not list destination channels", readTargetChannels);
            if (channels) await deleteChannels(channels);
        }
        if (wipe.roles) {
            onLog("Deleting destination roles.");
            for (const role of GuildRoleStore.getSortedRoles(targetId)) {
                if (role.id === targetId || role.managed) continue;
                await attempt(`Could not delete role ${role.name}`, () => RestAPI.del({ url: api.GUILD_ROLE(targetId, role.id) }));
                await sleep(400);
            }
        }
        if (wipe.emojis) {
            onLog("Deleting destination emojis.");
            for (const emoji of EmojiStore.getGuildEmoji(targetId)) {
                if (emoji.managed) continue;
                await attempt(`Could not delete emoji ${emoji.name}`, () => RestAPI.del({ url: api.GUILD_EMOJI(targetId, emoji.id) }));
                await sleep(400);
            }
        }
        if (wipe.stickers) {
            onLog("Deleting destination stickers.");
            for (const sticker of StickersStore.getStickersByGuildId(targetId) ?? []) {
                await attempt(`Could not delete sticker ${sticker.name}`, () => RestAPI.del({ url: api.GUILD_STICKER(targetId, sticker.id) }));
                await sleep(400);
            }
        }
    }

    const roleMap = new Map([[source.id, targetId]]);
    if (include.roles) {
        onLog("Copying roles.");
        const roles = GuildRoleStore.getSortedRoles(source.id);
        const everyone = roles.find(role => role.id === source.id);
        if (target.kind === "new" && everyone) {
            await attempt("Could not set permissions for @everyone", () => RestAPI.patch({ url: api.GUILD_ROLE(targetId, targetId), body: { permissions: String(everyone.permissions) } }));
        }
        const positions: Array<{ id: string; position: number; }> = [];
        for (const role of roles.filter(role => role.id !== source.id).sort((a, b) => a.position - b.position)) {
            const created = await attempt(`Could not copy role ${role.name}`, () => RestAPI.post({
                url: api.GUILD_ROLES(targetId),
                body: {
                    name: role.name, permissions: String(role.permissions), hoist: role.hoist, mentionable: role.mentionable,
                    ...(role.colors?.primary_color != null ? { colors: role.colors } : { color: role.color }),
                },
            }));
            if (!created) continue;
            const { id }: { id: string; } = created.body;
            roleMap.set(role.id, id);
            positions.push({ id, position: positions.length + 1 });
            onLog(`Created role ${role.name}.`);
            await sleep(450);
        }
        if (positions.length > 1) {
            await attempt("Could not restore role order", () => RestAPI.patch({ url: api.GUILD_ROLES(targetId), body: positions }));
        }
    }

    const channelMap = new Map<string, string>();
    const community = existing?.features.has("COMMUNITY") ?? false;
    if (include.channels) {
        onLog("Copying channels.");
        if (!copyableChannels.length) warn("No supported source channels are loaded and visible.");
        const isCategory = (channel: Channel) => channel.type === ChannelType.GUILD_CATEGORY;
        copyableChannels.sort((a, b) => Number(isCategory(b)) - Number(isCategory(a)) || a.position - b.position);
        for (const channel of copyableChannels) {
            const created = await attempt(`Could not copy channel ${channel.name}`, async () => {
                const parent = channel.parent_id ? channelMap.get(channel.parent_id) : undefined;
                if (channel.parent_id && !parent) throw new Error("Its parent category wasn't copied.");
                const overwrites = Object.values(channel.permissionOverwrites ?? {}).flatMap(overwrite => {
                    const role = overwrite.type === PermissionOverwriteType.ROLE;
                    const member = overwrite.type === PermissionOverwriteType.MEMBER;
                    if (!role && !member) throw new Error("It has an unsupported permission override.");
                    const id = role ? roleMap.get(overwrite.id)
                        : overwrite.id === currentUser.id || (existing && GuildMemberStore.isMember(targetId, overwrite.id)) ? overwrite.id : undefined;
                    if (!id && role) throw new Error("A role required for its permission overrides wasn't copied.");
                    if (!id && existing && (overwrite.deny & PermissionsBits.VIEW_CHANNEL) !== 0n) {
                        throw new Error("A member needed to preserve its visibility restrictions isn't loaded in the destination.");
                    }
                    return id ? [{ id, type: overwrite.type, allow: String(overwrite.allow), deny: String(overwrite.deny) }] : [];
                });
                const type = channel.type === ChannelType.GUILD_ANNOUNCEMENT && !community ? ChannelType.GUILD_TEXT : channel.type;
                const vocal = type === ChannelType.GUILD_VOICE || type === ChannelType.GUILD_STAGE_VOICE;
                return RestAPI.post({ url: api.GUILD_CHANNELS(targetId), body: {
                    name: channel.name,
                    type,
                    position: channel.position,
                    parent_id: parent,
                    permission_overwrites: overwrites,
                    topic: channel.topic,
                    nsfw: channel.nsfw,
                    rate_limit_per_user: channel.rateLimitPerUser,
                    bitrate: vocal ? Math.min(channel.bitrate, [96000, 128000, 256000, 384000][existing?.premiumTier ?? 0] ?? 96000) : undefined,
                    user_limit: vocal ? channel.userLimit : undefined,
                    rtc_region: vocal ? channel.rtcRegion : undefined,
                    video_quality_mode: vocal ? channel.videoQualityMode : undefined,
                    default_auto_archive_duration: channel.defaultAutoArchiveDuration,
                    default_thread_rate_limit_per_user: channel.defaultThreadRateLimitPerUser,
                    default_forum_layout: channel.defaultForumLayout,
                    default_sort_order: channel.defaultSortOrder,
                    available_tags: channel.availableTags?.map(tag => ({ name: tag.name, moderated: tag.moderated, emoji_name: tag.emojiName })),
                } });
            });
            if (!created) continue;
            channelMap.set(channel.id, created.body.id);
            onLog(`Created ${isCategory(channel) ? "category" : "channel"} ${channel.name}.`);
            await sleep(450);
        }
        if (defaults && copyableChannels.some(channel => !isCategory(channel) && channelMap.has(channel.id))) await deleteChannels(defaults);
    }

    if (include.serverSettings) {
        onLog("Copying server settings.");
        const mapped = (id?: string) => id ? channelMap.get(id) : undefined;
        await attempt("Could not copy server settings", () => RestAPI.patch({ url: api.GUILD(targetId), body: {
            verification_level: source.verificationLevel,
            default_message_notifications: source.defaultMessageNotifications,
            explicit_content_filter: source.explicitContentFilter,
            afk_timeout: source.afkTimeout,
            afk_channel_id: mapped(source.afkChannelId),
            system_channel_id: mapped(source.systemChannelId),
            system_channel_flags: source.systemChannelFlags,
            rules_channel_id: community ? mapped(source.rulesChannelId) : undefined,
            public_updates_channel_id: community ? mapped(source.publicUpdatesChannelId) : undefined,
            preferred_locale: source.preferredLocale,
        } }));
        if (existing && community && source.description) {
            await attempt("Could not copy the server description", () => RestAPI.patch({ url: api.GUILD(targetId), body: { description: source.description } }));
        }
        const animateBanner = !!(existing?.features.has("ANIMATED_BANNER") && source.banner?.startsWith("a_"));
        const banner = existing?.features.has("BANNER") ? IconUtils.getGuildBannerURL(source, animateBanner) : null;
        const splash: string | null = existing?.features.has("INVITE_SPLASH") ? IconUtils.getGuildSplashURL({ id: source.id, splash: source.splash, size: 512 }) : null;
        for (const [field, url] of [["banner", banner], ["splash", splash]] as const) {
            if (!url) continue;
            await attempt(`Could not copy the server ${field}`, async () => {
                const image = await imageData(url, 8 * 1024 * 1024, signal, field === "banner" && animateBanner ? "gif" : "png");
                signal.throwIfAborted();
                return RestAPI.patch({ url: api.GUILD(targetId), body: { [field]: image } });
            });
        }
    }

    if (include.bots) {
        const bots = GuildMemberStore.getMembers(source.id).map(member => UserStore.getUser(member.userId)).filter(user => user?.bot);
        onLog(`Found ${bots.length} bots in the loaded member list.`);
        if (bots.length) {
            const created = await attempt("Could not create the bot list channel", () => RestAPI.post({ url: api.GUILD_CHANNELS(targetId), body: { name: "bots-list", type: ChannelType.GUILD_TEXT } }));
            if (created) for (const bot of bots) {
                const link = `https://discord.com/oauth2/authorize?client_id=${bot.id}&scope=bot&permissions=0`;
                await attempt(`Could not list bot ${bot.username}`, () => RestAPI.post({
                    url: api.MESSAGES(created.body.id), body: { content: `**${bot.username}**\n${link}`, allowed_mentions: { parse: [] } },
                }));
                await sleep(600);
            }
        }
    }

    if (include.emojis) {
        onLog("Copying emojis.");
        const emojis = EmojiStore.getGuildEmoji(source.id).filter(emoji => !emoji.managed);
        const limit = Math.max(0, limits.emojis);
        for (const emoji of [...emojis.filter(emoji => !emoji.animated).slice(0, limit), ...emojis.filter(emoji => emoji.animated).slice(0, limit)]) {
            const name = emoji.originalName ?? emoji.name;
            const created = await attempt(`Could not copy emoji ${name}`, async () => {
                const roles = (emoji.roles ?? []).map(id => roleMap.get(id));
                if (!roles.every(id => id !== undefined)) throw new Error("A role required for the emoji wasn't copied.");
                const url = IconUtils.getEmojiURL({ id: emoji.id, animated: emoji.animated, size: 128, forcePNG: !emoji.animated });
                const image = await imageData(url, 256 * 1024, signal, emoji.animated ? "gif" : "png");
                signal.throwIfAborted();
                return RestAPI.post({ url: api.GUILD_EMOJIS(targetId), body: { name, image, roles } });
            });
            if (created) onLog(`Copied emoji ${name}.`);
            await sleep(2000);
        }
    }

    if (include.stickers) {
        onLog("Copying stickers.");
        for (const sticker of (StickersStore.getStickersByGuildId(source.id) ?? []).slice(0, Math.max(0, limits.stickers))) {
            const created = await attempt(`Could not copy sticker ${sticker.name}`, async () => {
                const url = formatStickerURL(sticker, 320);
                const blob = await fetchAsset(url, 512 * 1024, signal);
                const data = new FormData();
                data.append("name", sticker.name);
                data.append("description", sticker.description ?? "");
                data.append("tags", sticker.tags || "sticker");
                data.append("file", blob, new URL(url).pathname.split("/").pop());
                signal.throwIfAborted();
                return RestAPI.post({ url: api.GUILD_STICKER_PACKS(targetId), body: data });
            });
            if (created) onLog(`Copied sticker ${sticker.name}.`);
            await sleep(1000);
        }
    }

    if (include.webhooks && channelMap.size) {
        const hooks = await attempt("Could not list source webhooks", async (): Promise<Webhook[]> => (await RestAPI.get({ url: api.GUILD_WEBHOOKS(source.id) })).body);
        for (const hook of hooks ?? []) {
            const id = hook.channel_id && channelMap.get(hook.channel_id);
            if (!id || hook.type !== 1) continue;
            const created = await attempt(`Could not recreate webhook ${hook.name}`, () => RestAPI.post({ url: api.CHANNEL_WEBHOOKS(id), body: { name: hook.name } }));
            if (created) onLog(`Recreated webhook ${hook.name}.`);
            await sleep(400);
        }
    } else if (include.webhooks) {
        warn("Webhooks were skipped because no channels were copied.");
    }

    if (include.ownNickname) {
        const nick = GuildMemberStore.getNick(source.id, currentUser.id);
        if (nick) await attempt("Could not copy your nickname", () => RestAPI.patch({ url: api.GUILD_MEMBER(targetId, "@me"), body: { nick } }));
    }
    if (include.otherNicknames && existing) {
        const members = GuildMemberStore.getMembers(source.id).filter(member =>
            member.userId !== currentUser.id && member.nick && GuildMemberStore.isMember(targetId, member.userId)
        );
        if (members.length > limits.nicknames) {
            warn(`Skipped ${members.length} nicknames because the configured copy limit is ${limits.nicknames}.`);
        } else {
            for (const member of members) {
                await attempt(`Could not copy nickname for member ${member.userId}`, () => RestAPI.patch({
                    url: api.GUILD_MEMBER(targetId, member.userId), body: { nick: member.nick },
                }));
                await sleep(450);
            }
        }
    }

    signal.throwIfAborted();
    onLog(warnings ? `Duplication finished with ${warnings} ${warnings === 1 ? "warning" : "warnings"}.` : "Duplication finished.", warnings ? "warning" : "success");
}
