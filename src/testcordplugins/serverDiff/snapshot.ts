/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findStoreLazy } from "@webpack";
import { ChannelStore, EmojiStore, GuildRoleStore, GuildStore, PermissionsBits, PermissionStore } from "@webpack/common";

import { ChannelSnap, EmojiSnap, EventSnap, GuildSnap, OverwriteSnap, RoleSnap, Snapshot, StickerSnap } from "./types";
import { hashStr } from "./util";

const GuildScheduledEventStore = findStoreLazy("GuildScheduledEventStore");
const StickersStore = findStoreLazy("StickersStore");
const GuildMemberCountStore = findStoreLazy("GuildMemberCountStore");

const str = (v: any): string | null => (v === undefined || v === null || v === "" ? null : String(v));
const num = (v: any, d = 0): number => (typeof v === "number" ? v : Number(v ?? d) || d);

function overwritesOf(c: any): OverwriteSnap[] {
    const raw = c.permissionOverwrites ?? c.permission_overwrites ?? {};
    const list: any[] = Array.isArray(raw) ? raw : Object.values(raw);
    return list
        .filter(Boolean)
        .map(o => ({
            id: String(o.id),
            type: o.type === 1 || o.type === "member" ? 1 : 0,
            allow: String(o.allow ?? 0n),
            deny: String(o.deny ?? 0n)
        }))
        .sort((a, b) => (a.id < b.id ? -1 : 1));
}

function safe<T>(fn: () => T, fallback: T): T {
    try { return fn() ?? fallback; } catch { return fallback; }
}

export function getMemberCount(guildId: string): number | null {
    const n = safe<any>(() => GuildMemberCountStore.getMemberCount(guildId), null);
    return typeof n === "number" ? n : null;
}

export function takeSnapshot(guildId: string): Snapshot | null {
    const g: any = GuildStore.getGuild(guildId);
    if (!g || g.unavailable) return null;

    /* channels */
    const rawCh: Record<string, any> = safe(() => (ChannelStore as any).getMutableGuildChannelsForGuild(guildId), {});
    const channels: Record<string, ChannelSnap> = {};
    for (const id of Object.keys(rawCh).sort()) {
        const c = rawCh[id];
        if (!c || c.type === 10 || c.type === 11 || c.type === 12) continue;
        let hidden = false;
        try { hidden = !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c); } catch { /* ignore */ }
        channels[id] = {
            id,
            name: String(c.name ?? ""),
            type: num(c.type),
            parentId: str(c.parent_id ?? c.parentId),
            position: num(c.position),
            topic: str(c.topic),
            nsfw: !!(c.nsfw ?? c.nsfw_),
            slowmode: num(c.rateLimitPerUser ?? c.rate_limit_per_user),
            bitrate: c.bitrate != null ? num(c.bitrate) : null,
            userLimit: c.userLimit != null ? num(c.userLimit) : null,
            rtcRegion: str(c.rtcRegion ?? c.rtc_region),
            overwrites: overwritesOf(c),
            hidden
        };
    }

    /* roles */
    const rawRoles = GuildRoleStore.getRolesSnapshot(guildId);
    if (!rawRoles || !Object.keys(rawRoles).length) return null;
    const roles: Record<string, RoleSnap> = {};
    for (const id of Object.keys(rawRoles).sort()) {
        const r = rawRoles[id];
        if (!r) continue;
        roles[id] = {
            id,
            name: String(r.name ?? ""),
            color: num(r.color),
            permissions: String(r.permissions ?? 0n),
            position: num(r.position),
            hoist: !!r.hoist,
            mentionable: !!r.mentionable,
            managed: !!r.managed,
            icon: str(r.icon),
            emoji: str(r.unicodeEmoji ?? (r as { unicode_emoji?: string | null; }).unicode_emoji)
        };
    }

    /* events */
    const rawEvents: any[] = safe(() => GuildScheduledEventStore.getGuildScheduledEventsForGuild(guildId), []);
    const events: Record<string, EventSnap> = {};
    for (const e of [...rawEvents].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        events[e.id] = {
            id: e.id,
            name: String(e.name ?? ""),
            description: str(e.description),
            start: str(e.scheduled_start_time ?? e.scheduledStartTime),
            end: str(e.scheduled_end_time ?? e.scheduledEndTime),
            entityType: num(e.entity_type ?? e.entityType),
            channelId: str(e.channel_id ?? e.channelId),
            location: str(e.entity_metadata?.location ?? e.entityMetadata?.location),
            privacy: num(e.privacy_level ?? e.privacyLevel, 2)
        };
    }

    /* emojis */
    const rawEmoji: any[] = safe(
        () => (EmojiStore as any).getGuildEmoji?.(guildId) ?? (EmojiStore as any).getGuilds?.()?.[guildId]?.emojis,
        []
    );
    const emojis: Record<string, EmojiSnap> = {};
    for (const e of [...rawEmoji].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        emojis[e.id] = { id: e.id, name: String(e.name ?? ""), animated: !!e.animated };
    }

    /* stickers */
    const rawStickers: any[] = safe(() => StickersStore.getStickersByGuildId(guildId), []);
    const stickers: Record<string, StickerSnap> = {};
    for (const s of [...rawStickers].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        stickers[s.id] = { id: s.id, name: String(s.name ?? ""), description: str(s.description), tags: str(s.tags) };
    }

    const guild: GuildSnap = {
        name: String(g.name ?? ""),
        icon: str(g.icon),
        banner: str(g.banner),
        splash: str(g.splash),
        description: str(g.description),
        verification: num(g.verificationLevel),
        contentFilter: num(g.explicitContentFilter),
        notifications: num(g.defaultMessageNotifications),
        afkChannelId: str(g.afkChannelId),
        afkTimeout: num(g.afkTimeout),
        systemChannelId: str(g.systemChannelId),
        rulesChannelId: str(g.rulesChannelId),
        updatesChannelId: str(g.publicUpdatesChannelId),
        vanity: str(g.vanityURLCode),
        features: [...(g.features ?? [])].map(String).sort(),
        ownerId: str(g.ownerId),
        boostTier: num(g.premiumTier),
        locale: str(g.preferredLocale),
        nsfwLevel: num(g.nsfwLevel),
        mfa: num(g.mfaLevel)
    };

    const snap: Snapshot = { guildId, ts: Date.now(), hash: "", guild, channels, roles, events, emojis, stickers };
    snap.hash = hashSnapshot(snap);
    return snap;
}

export function hashSnapshot(s: Snapshot): string {
    return hashStr(JSON.stringify(s, (k, v) => (k === "ts" || k === "hash" || k === "hidden" ? undefined : v)));
}
