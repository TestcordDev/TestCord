/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type Kind = "channel" | "role" | "permission" | "guild" | "event" | "emoji" | "sticker";
export type Severity = "info" | "warn" | "danger";
export type Source = "live" | "interval" | "startup" | "manual" | "revert";

export const KINDS: Kind[] = ["channel", "role", "permission", "guild", "event", "emoji", "sticker"];
export const KIND_LABEL: Record<Kind, string> = {
    channel: "Channels",
    role: "Roles",
    permission: "Channel Permissions",
    guild: "Server Settings",
    event: "Events",
    emoji: "Emojis",
    sticker: "Stickers"
};
export const KIND_ICON: Record<Kind, string> = {
    channel: "#",
    role: "◆",
    permission: "🔒",
    guild: "⚙",
    event: "📅",
    emoji: "☺",
    sticker: "🏷"
};
export const SOURCE_LABEL: Record<Source, string> = {
    live: "live",
    interval: "scheduled",
    startup: "while offline",
    manual: "manual scan",
    revert: "reverted via ServerDiff"
};

/* ---------- snapshots ---------- */
export interface OverwriteSnap { id: string; type: number; allow: string; deny: string; }

export interface ChannelSnap {
    id: string;
    name: string;
    type: number;
    parentId: string | null;
    position: number;
    topic: string | null;
    nsfw: boolean;
    slowmode: number;
    bitrate: number | null;
    userLimit: number | null;
    rtcRegion: string | null;
    overwrites: OverwriteSnap[];
    hidden?: boolean;
}

export interface RoleSnap {
    id: string;
    name: string;
    color: number;
    permissions: string;
    position: number;
    hoist: boolean;
    mentionable: boolean;
    managed: boolean;
    icon: string | null;
    emoji: string | null;
}

export interface EventSnap {
    id: string;
    name: string;
    description: string | null;
    start: string | null;
    end: string | null;
    entityType: number;
    channelId: string | null;
    location: string | null;
    privacy: number;
}

export interface EmojiSnap { id: string; name: string; animated: boolean; }
export interface StickerSnap { id: string; name: string; description: string | null; tags: string | null; }

export interface GuildSnap {
    name: string;
    icon: string | null;
    banner: string | null;
    splash: string | null;
    description: string | null;
    verification: number;
    contentFilter: number;
    notifications: number;
    afkChannelId: string | null;
    afkTimeout: number;
    systemChannelId: string | null;
    rulesChannelId: string | null;
    updatesChannelId: string | null;
    vanity: string | null;
    features: string[];
    ownerId: string | null;
    boostTier: number;
    locale: string | null;
    nsfwLevel: number;
    mfa: number;
}

export interface Snapshot {
    guildId: string;
    ts: number;
    hash: string;
    guild: GuildSnap;
    channels: Record<string, ChannelSnap>;
    roles: Record<string, RoleSnap>;
    events: Record<string, EventSnap>;
    emojis: Record<string, EmojiSnap>;
    stickers: Record<string, StickerSnap>;
}

/* ---------- changes ---------- */
export interface FieldChange { label: string; from?: string; to?: string; }
export interface Actor { id: string; name: string; avatar?: string | null; }

export type RevertOp =
    | { t: "recreateChannel"; channel: ChannelSnap }
    | { t: "patchChannel"; id: string; body: Record<string, any> }
    | { t: "deleteChannel"; id: string }
    | { t: "recreateRole"; role: RoleSnap }
    | { t: "patchRole"; id: string; body: Record<string, any> }
    | { t: "deleteRole"; id: string }
    | { t: "putOverwrite"; channelId: string; ow: OverwriteSnap }
    | { t: "deleteOverwrite"; channelId: string; targetId: string }
    | { t: "recreateEvent"; event: EventSnap }
    | { t: "patchEvent"; id: string; body: Record<string, any> }
    | { t: "deleteEvent"; id: string }
    | { t: "patchGuild"; body: Record<string, any> }
    | { t: "channelPositions"; items: { id: string; position: number; parent_id: string | null; }[] }
    | { t: "rolePositions"; items: { id: string; position: number; }[] };

export interface Change {
    id: string;
    kind: Kind;
    action: "create" | "delete" | "update";
    targetId: string;
    targetName: string;
    severity: Severity;
    summary: string;
    fields: FieldChange[];
    subjectId?: string;
    subjectName?: string;
    channelId?: string;
    hidden?: boolean;
    focus?: boolean;
    actor?: Actor;
    revert?: RevertOp[];
}

export interface Batch {
    id: string;
    guildId: string;
    guildName: string;
    guildIcon: string | null;
    ts: number;
    prevTs: number;
    source: Source;
    changes: Change[];
    read: boolean;
    silent?: boolean;
    note?: string;
}

/* ---------- config ---------- */
export interface FocusTarget { type: "role" | "channel"; id: string; name: string; }
export interface GuildCfg {
    enabled?: boolean;
    mute?: boolean;
    kinds?: Partial<Record<Kind, boolean>>;
    focus?: FocusTarget[];
}
export interface Config { paused: boolean; guilds: Record<string, GuildCfg>; }
