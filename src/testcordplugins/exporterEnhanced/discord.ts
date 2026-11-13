/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { GuildMember, User } from "@vencord/discord-types";
import {
    ChannelStore, GuildChannelStore, GuildMemberStore, GuildRoleStore, GuildStore, PermissionsBits, PermissionStore,
    PresenceStore, SelectedChannelStore, SelectedGuildStore, SortedGuildStore, UserProfileStore, UserStore
} from "@webpack/common";

import type { ChannelInfo, ChannelNode, ExAuthor, Resolver, SourceItem } from "./types";
import { snowflakeToMs } from "./utils";

export const CDN = "https://cdn.discordapp.com";

/* Channel types that actually hold a message history */
const TEXT_LIKE = new Set([0, 1, 2, 3, 5, 10, 11, 12, 13]);
const THREAD_TYPES = new Set([10, 11, 12]);
const CATEGORY = 4;
const FORUM_LIKE = new Set([15, 16]);

/* ───────────── urls ───────────── */

const ext = (hash: string) => (hash.startsWith("a_") ? "gif" : "webp");

export function defaultAvatarUrl(userId: string, discriminator?: string): string {
    const disc = discriminator && discriminator !== "0" ? Number(discriminator) % 5 : -1;
    let index = disc;
    if (index < 0) {
        try { index = Number((BigInt(userId || "0") >> 22n) % 6n); } catch { index = 0; }
    }
    return `${CDN}/embed/avatars/${index}.png`;
}

export function avatarUrl(userId: string, hash: string | null | undefined, discriminator?: string, size = 128, guildId?: string | null, guildHash?: string | null): string {
    if (guildId && guildHash) return `${CDN}/guilds/${guildId}/users/${userId}/avatars/${guildHash}.${ext(guildHash)}?size=${size}`;
    if (hash) return `${CDN}/avatars/${userId}/${hash}.${ext(hash)}?size=${size}`;
    return defaultAvatarUrl(userId, discriminator);
}

export function bannerUrl(userId: string, hash: string | null | undefined, guildId?: string | null, guildHash?: string | null): string | null {
    if (guildId && guildHash) return `${CDN}/guilds/${guildId}/users/${userId}/banners/${guildHash}.${ext(guildHash)}?size=512`;
    if (hash) return `${CDN}/banners/${userId}/${hash}.${ext(hash)}?size=512`;
    return null;
}

export function guildIconUrl(guildId: string, hash: string | null | undefined, size = 128): string | null {
    return hash ? `${CDN}/icons/${guildId}/${hash}.${ext(hash)}?size=${size}` : null;
}

export function emojiUrl(id: string, animated: boolean, size = 64): string {
    return `${CDN}/emojis/${id}.${animated ? "gif" : "webp"}?size=${size}&quality=lossless`;
}

export function stickerUrl(id: string, formatType: number): string | null {
    if (formatType === 3) return null; // Lottie, cannot be shown as an image
    return `https://media.discordapp.net/stickers/${id}.${formatType === 4 ? "gif" : "png"}?size=160`;
}

export const toHex = (n: number | null | undefined): string | null =>
    n ? `#${(n >>> 0).toString(16).padStart(6, "0").slice(-6)}` : null;

/* ───────────── names ───────────── */

export function displayName(user: any, member?: any): string {
    return member?.nick ?? user?.globalName ?? user?.global_name ?? user?.username ?? "Unknown";
}

export function currentContext() {
    return {
        guildId: SelectedGuildStore.getGuildId() ?? null,
        channelId: SelectedChannelStore.getChannelId() ?? null,
    };
}

/* ───────────── sources & channels ───────────── */

export function listSources(): SourceItem[] {
    const out: SourceItem[] = [{ id: "@me", name: "Direct Messages", iconUrl: null, isDm: true }];
    try {
        const guilds = GuildStore.getGuilds() as Record<string, any>;
        const ordered: string[] = (SortedGuildStore as any)?.getFlattenedGuildIds?.() ?? [];
        const ids = [...new Set([...ordered, ...Object.keys(guilds)])].filter(id => guilds[id]);
        const items = ids.map(id => ({
            id, name: guilds[id].name as string, iconUrl: guildIconUrl(id, guilds[id].icon, 64), isDm: false
        }));
        if (!ordered.length) items.sort((a, b) => a.name.localeCompare(b.name));
        out.push(...items);
    } catch { /* stores not ready */ }
    return out;
}

function canRead(channel: any): boolean {
    try {
        return PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)
            && PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, channel);
    } catch {
        return true;
    }
}

function getGuildChannelsRaw(guildId: string): any[] {
    const mutable = (ChannelStore as any).getMutableGuildChannelsForGuild?.(guildId);
    if (mutable && Object.keys(mutable).length) return Object.values(mutable);

    try {
        const res = (GuildChannelStore as any).getChannels?.(guildId);
        if (res) {
            return Object.values(res)
                .filter(Array.isArray)
                .flatMap((arr: any) => arr.map((e: any) => e?.channel).filter(Boolean));
        }
    } catch { /* ignore */ }
    return [];
}

export function getDmNodes(): ChannelNode[] {
    const nodes: ChannelNode[] = [];
    try {
        const raw = (ChannelStore as any).getSortedPrivateChannels?.() ?? [];
        const list: any[] = Array.isArray(raw) ? raw : Object.values(raw);
        list.forEach((c, i) => {
            if (c.type !== 1 && c.type !== 3) return;
            let name: string = c.name ?? "";
            let iconUrl: string | null = null;

            if (c.type === 1) {
                const u: any = UserStore.getUser(c.recipients?.[0]);
                name = name || displayName(u) || `DM ${String(c.id).slice(-4)}`;
                iconUrl = u ? avatarUrl(u.id, u.avatar, u.discriminator, 64) : null;
            } else {
                if (!name) {
                    name = (c.recipients ?? []).slice(0, 4)
                        .map((id: string) => displayName(UserStore.getUser(id)))
                        .join(", ") || `Group ${String(c.id).slice(-4)}`;
                }
                iconUrl = c.icon ? `${CDN}/channel-icons/${c.id}/${c.icon}.webp?size=64` : null;
            }

            nodes.push({
                id: c.id, name, type: c.type, topic: null, categoryId: null,
                categoryName: c.type === 1 ? "Direct Messages" : "Group Chats",
                isThread: false, parentName: null, selectable: true, canRead: true, nsfw: false,
                iconUrl, position: i
            });
        });
    } catch { /* ignore */ }
    return nodes;
}

export function getGuildNodes(guildId: string): ChannelNode[] {
    const all = getGuildChannelsRaw(guildId);
    const categories = new Map<string, any>(all.filter(c => c.type === CATEGORY).map(c => [c.id, c]));
    const nodes: ChannelNode[] = [];

    const catName = (c: any) => categories.get(c.parent_id)?.name ?? "";
    const catPos = (c: any) => categories.get(c.parent_id)?.position ?? -1;

    const toNode = (c: any, parent?: any): ChannelNode => ({
        id: c.id,
        name: c.name ?? `channel-${String(c.id).slice(-4)}`,
        type: c.type,
        topic: c.topic ?? null,
        categoryId: (parent ?? c).parent_id ?? null,
        categoryName: catName(parent ?? c),
        isThread: THREAD_TYPES.has(c.type),
        parentName: parent?.name ?? null,
        selectable: TEXT_LIKE.has(c.type),
        canRead: canRead(c),
        nsfw: !!c.nsfw,
        iconUrl: null,
        position: (catPos(parent ?? c) + 1) * 100_000 + (c.type === 2 || c.type === 13 ? 50_000 : 0) + (c.position ?? 0),
    });

    for (const c of all) {
        if (c.type === CATEGORY || THREAD_TYPES.has(c.type)) continue;
        if (!TEXT_LIKE.has(c.type) && !FORUM_LIKE.has(c.type)) continue;

        const node = toNode(c);
        if (FORUM_LIKE.has(c.type)) node.selectable = false;
        nodes.push(node);

        // active threads below their parent
        try {
            const threads: any[] = (ChannelStore as any).getAllThreadsForParent?.(c.id) ?? [];
            threads.forEach((t, i) => {
                const tn = toNode(t, c);
                tn.position = node.position + 1 + i;
                nodes.push(tn);
            });
        } catch { /* ignore */ }
    }

    return nodes.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
}

export function getChannelNodes(sourceId: string): ChannelNode[] {
    return sourceId === "@me" ? getDmNodes() : getGuildNodes(sourceId);
}

export function channelInfoFor(node: ChannelNode, guildId: string | null): ChannelInfo {
    const guild: any = guildId ? GuildStore.getGuild(guildId) : null;
    const live: any = ChannelStore.getChannel(node.id);
    return {
        id: node.id,
        name: node.name,
        type: node.type,
        topic: live?.topic ?? node.topic,
        guildId,
        guildName: guild?.name ?? (node.type === 3 ? "Group Chat" : "Direct Messages"),
        guildIconUrl: guild ? guildIconUrl(guild.id, guild.icon) : node.iconUrl,
        categoryId: node.categoryId,
        categoryName: node.categoryName || (node.isThread ? (node.parentName ?? "Threads") : ""),
        nsfw: node.nsfw,
    };
}

/** Builds a node for a channel that is not in the picker (e.g. opened from a context menu). */
export function nodeFromChannelId(id: string): { node: ChannelNode; guildId: string | null; } | null {
    const c: any = ChannelStore.getChannel(id);
    if (!c) return null;
    const guildId: string | null = c.guild_id ?? null;
    const found = getChannelNodes(guildId ?? "@me").find(n => n.id === id);
    if (found) return { node: found, guildId };
    return {
        guildId,
        node: {
            id: c.id, name: c.name ?? displayName(UserStore.getUser(c.recipients?.[0])), type: c.type, topic: c.topic ?? null,
            categoryId: c.parent_id ?? null, categoryName: "", isThread: THREAD_TYPES.has(c.type), parentName: null,
            selectable: true, canRead: true, nsfw: !!c.nsfw, iconUrl: null, position: 0
        }
    };
}

/* ───────────── members ───────────── */

export interface MemberEntry { user: User; member: GuildMember; search: string; name: string; status: string; }

export function loadMembers(guildId: string): MemberEntry[] {
    const out: MemberEntry[] = [];
    try {
        const ids: string[] = GuildMemberStore.getMemberIds(guildId) ?? [];
        for (const id of ids) {
            const member = GuildMemberStore.getMember(guildId, id);
            const user = UserStore.getUser(id);
            if (!member || !user) continue;
            const name = displayName(user, member);
            out.push({
                user, member, name,
                status: PresenceStore.getStatus(id) || "offline",
                search: `${name} ${user.username} ${id}`.toLowerCase(),
            });
        }
    } catch { /* ignore */ }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function getGuildRoles(guildId: string): Array<{ id: string; name: string; color: string | null; position: number; }> {
    try {
        const store: any = GuildRoleStore;
        const raw = store.getSortedRoles?.(guildId) ?? store.getRoles?.(guildId) ?? store.getGuildRoles?.(guildId);
        if (!raw) return [];
        return (Array.isArray(raw) ? raw : Object.values(raw))
            .filter((r: any) => r && r.name !== "@everyone" && r.id !== guildId)
            .map((r: any) => ({ id: r.id, name: r.name, color: toHex(r.color), position: r.position ?? 0 }))
            .sort((a, b) => b.position - a.position);
    } catch {
        return [];
    }
}

const BADGES: Array<[number, string]> = [
    [1 << 0, "Discord Staff"], [1 << 1, "Partnered Server Owner"], [1 << 2, "HypeSquad Events"],
    [1 << 3, "Bug Hunter Level 1"], [1 << 6, "HypeSquad Bravery"], [1 << 7, "HypeSquad Brilliance"],
    [1 << 8, "HypeSquad Balance"], [1 << 9, "Early Supporter"], [1 << 10, "Team User"],
    [1 << 14, "Bug Hunter Level 2"], [1 << 16, "Verified Bot"], [1 << 17, "Early Verified Bot Developer"],
    [1 << 18, "Discord Certified Moderator"], [1 << 19, "Bot HTTP Interactions"], [1 << 22, "Active Developer"],
];

export interface SerializedMember {
    id: string;
    username: string;
    globalName: string | null;
    displayName: string;
    nickname: string | null;
    discriminator: string;
    bot: boolean;
    system: boolean;
    avatarUrl: string;
    bannerUrl: string | null;
    createdAt: string;
    accountAgeDays: number;
    joinedAt: string | null;
    serverTenureDays: number | null;
    status: string;
    customStatus: string | null;
    activities: string[];
    badges: string[];
    roles: Array<{ id: string; name: string; color: number; colorHex: string; position: number; }>;
    highestRole: { name: string; colorHex: string; } | null;
    bio: string | null;
    pronouns: string | null;
}

const DAY = 86_400_000;

export function serializeMember(entry: { user: any; member: any; }, guildId: string): SerializedMember {
    const { user, member } = entry;
    const createdMs = snowflakeToMs(user.id);
    const joinedMs = member?.joinedAt ? new Date(member.joinedAt).getTime() : 0;

    let customStatus: string | null = null;
    const activities: string[] = [];
    try {
        for (const act of (PresenceStore.getActivities(user.id) ?? []) as any[]) {
            if (act.type === 4) {
                customStatus = `${act.emoji?.name ? `${act.emoji.name} ` : ""}${act.state ?? ""}`.trim() || null;
            } else if (act.name) activities.push(act.name);
        }
    } catch { /* ignore */ }

    const flags: number = user.publicFlags ?? user.flags ?? 0;
    const badges = BADGES.filter(([bit]) => (flags & bit) === bit).map(([, l]) => l);

    const roles: SerializedMember["roles"] = [];
    for (const rId of member?.roles ?? []) {
        const r: any = GuildRoleStore.getRole(guildId, rId);
        if (r) roles.push({ id: r.id, name: r.name, color: r.color, colorHex: toHex(r.color) ?? "#99aab5", position: r.position });
    }
    roles.sort((a, b) => b.position - a.position);

    let bio: string | null = null;
    let pronouns: string | null = null;
    try {
        const p: any = UserProfileStore.getUserProfile(user.id);
        bio = p?.bio || null;
        pronouns = p?.pronouns || null;
    } catch { /* ignore */ }

    return {
        id: user.id,
        username: user.username,
        globalName: user.globalName ?? null,
        displayName: displayName(user, member),
        nickname: member?.nick ?? null,
        discriminator: user.discriminator ?? "0",
        bot: !!user.bot,
        system: !!user.system,
        avatarUrl: avatarUrl(user.id, user.avatar, user.discriminator, 256, guildId, member?.avatar),
        bannerUrl: bannerUrl(user.id, user.banner, guildId, member?.banner),
        createdAt: new Date(createdMs).toISOString(),
        accountAgeDays: createdMs ? Math.floor((Date.now() - createdMs) / DAY) : 0,
        joinedAt: joinedMs ? new Date(joinedMs).toISOString() : null,
        serverTenureDays: joinedMs ? Math.floor((Date.now() - joinedMs) / DAY) : null,
        status: PresenceStore.getStatus(user.id) || "offline",
        customStatus,
        activities,
        badges,
        roles,
        highestRole: roles.length ? { name: roles[0].name, colorHex: roles[0].colorHex } : null,
        bio,
        pronouns,
    };
}

/* ───────────── author / resolver ───────────── */

/** One author object per user per export: the stores are hit once, not once per message. */
export function createAuthorFactory(guildId: string | null) {
    const cache = new Map<string, ExAuthor>();

    return (raw: any): ExAuthor => {
        const id: string = raw?.id ?? "0";
        const hit = cache.get(id);
        if (hit) return hit;

        const member: any = guildId ? GuildMemberStore.getMember(guildId, id) : null;
        const username: string = raw?.username ?? "Unknown";
        const globalName: string | null = raw?.global_name ?? raw?.globalName ?? null;
        const discriminator: string = raw?.discriminator ?? "0";

        const author: ExAuthor = {
            id,
            username,
            globalName,
            discriminator,
            nickname: member?.nick ?? null,
            name: member?.nick ?? globalName ?? username,
            color: member?.colorString ?? null,
            bot: !!raw?.bot,
            avatarUrl: avatarUrl(id, raw?.avatar, discriminator, 64, guildId, member?.avatar),
        };
        cache.set(id, author);
        return author;
    };
}

export function createResolver(guildId: string | null): Resolver {
    const users = new Map<string, string>();

    return {
        addUser(id, name) { users.set(id, name); },
        user(id) {
            const known = users.get(id);
            if (known) return known;
            const u: any = UserStore.getUser(id);
            if (!u) return null;
            const m: any = guildId ? GuildMemberStore.getMember(guildId, id) : null;
            return displayName(u, m);
        },
        role(id) {
            if (!guildId) return null;
            const r: any = GuildRoleStore.getRole(guildId, id);
            return r ? { name: r.name, color: toHex(r.color) } : null;
        },
        channel(id) {
            const c: any = ChannelStore.getChannel(id);
            return c?.name ?? null;
        },
    };
}
