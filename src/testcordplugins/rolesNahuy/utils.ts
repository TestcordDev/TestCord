/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { classNameFactory } from "@utils/css";
import type { Channel, Guild } from "@vencord/discord-types";
import { PermissionOverwriteType } from "@vencord/discord-types/enums";
import { extractAndLoadChunksLazy, findByPropsLazy } from "@webpack";
import { PermissionsBits } from "@webpack/common";

export const cl = classNameFactory("vc-rolesnahuy-");

// Same lookups PermissionsViewer uses to get human readable permission names.
export const loadGetGuildPermissionSpecMap = extractAndLoadChunksLazy([".PRIMARY,badgeTooltipDelay:"]);
const { getGuildPermissionSpecMap } = findByPropsLazy("getGuildPermissionSpecMap");

const GuildChannelsStore: {
    getMutableGuildChannelsForGuild(guildId: string): Record<string, Channel> | undefined;
} = findByPropsLazy("getMutableGuildChannelsForGuild");

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface Overwrite {
    allow: bigint;
    deny: bigint;
}

export type Tri = "allow" | "deny" | "none";

/**
 * How a channel relates to its category *for the selected role*.
 *
 * Discord has no live inheritance: "synced" just means the channel's overwrites
 * are an exact copy of the category's overwrites.
 */
export type Relation =
    | "synced" // channel overwrites are identical to the category's
    | "same" // not synced, but the role's overwrite equals the category's
    | "differs" // role has an overwrite in both places and they differ
    | "added" // role has an overwrite only in the channel
    | "removed" // role has an overwrite only in the category
    | "standalone" // channel has no category
    | "none"; // role has nothing here

export type KindFilter = "all" | "allow" | "deny";
export type TitleResolver = (bit: bigint) => string;

export interface LayoutChannel {
    channel: Channel;
    synced: boolean;
}

export interface LayoutCategory {
    /** null = channels without a category */
    category: Channel | null;
    channels: LayoutChannel[];
}

export interface ChannelRow {
    channel: Channel;
    overwrite: Overwrite | null;
    /** the role's overwrite on the parent category, if any */
    parent: Overwrite | null;
    relation: Relation;
}

export interface CategoryRow {
    category: Channel | null;
    overwrite: Overwrite | null;
    channels: ChannelRow[];
}

export interface VisibleCategoryRow extends CategoryRow {
    /** channel count before filtering */
    total: number;
}

export interface RoleSummary {
    channels: number;
    categories: number;
    channelsWithOverwrite: number;
    categoriesWithOverwrite: number;
    /** channels with a role overwrite that is just a copy of the category's */
    inherited: number;
    /** channels with a role overwrite that is not synced with the category */
    own: number;
    withAllow: number;
    withDeny: number;
    /** most frequent permissions, counting categories + non-synced channels only */
    topAllowed: Array<[bigint, number]>;
    topDenied: Array<[bigint, number]>;
}

export interface RoleAnalysis {
    rows: CategoryRow[];
    summary: RoleSummary;
}

export interface Filters {
    query: string;
    kind: KindFilter;
    onlyOverrides: boolean;
    hideSynced: boolean;
}

export const RELATION_META: Record<Relation, { label: string; hint: string; }> = {
    synced: {
        label: "inherited",
        hint: "Channel overwrites match the category completely (channel is synced)."
    },
    same: {
        label: "same as category",
        hint: "Channel is not synced, but this role has the exact same overwrites as on the category."
    },
    differs: {
        label: "modified",
        hint: "This role has channel overwrites that differ from its category overwrites."
    },
    added: {
        label: "channel only",
        hint: "This role has no overwrites on the category; permissions are set directly on this channel."
    },
    removed: {
        label: "removed in channel",
        hint: "This role has overwrites on the category, but none on this unsynced channel."
    },
    standalone: {
        label: "uncategorized",
        hint: "Channel has no parent category; permissions are set directly on the channel."
    },
    none: {
        label: "",
        hint: "This role has no permission overwrites here."
    }
};

/* ------------------------------------------------------------------ */
/* Permission bits                                                    */
/* ------------------------------------------------------------------ */

let bitNames: Map<bigint, string> | undefined;

function getBitNames() {
    if (!bitNames) {
        bitNames = new Map<bigint, string>();
        for (const [name, bit] of Object.entries(PermissionsBits)) bitNames.set(bit, name);
    }
    return bitNames;
}

function prettify(name: string) {
    return name
        .toLowerCase()
        .split("_")
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

export function bitsOf(mask: bigint): bigint[] {
    return Object.values(PermissionsBits).filter(bit => (mask & bit) === bit);
}

export function triState(overwrite: Overwrite | null, bit: bigint): Tri {
    if (!overwrite) return "none";
    if ((overwrite.allow & bit) === bit) return "allow";
    if ((overwrite.deny & bit) === bit) return "deny";
    return "none";
}

export function createTitleResolver(guild: Guild): TitleResolver {
    let specMap: Record<string, { title?: unknown; } | undefined> | undefined;
    try {
        specMap = getGuildPermissionSpecMap(guild);
    } catch {
        // spec map unavailable -> fall back to prettified bit names
    }

    return bit => {
        const title = specMap?.[String(bit)]?.title;
        if (typeof title === "string" && title) return title;
        return prettify(getBitNames().get(bit) ?? String(bit));
    };
}

export interface BitDiff {
    bit: bigint;
    from: Tri;
    to: Tri;
}

/** Permissions whose state differs between the category's and the channel's overwrite. */
export function diffOverwrites(parent: Overwrite | null, own: Overwrite | null): BitDiff[] {
    const mask = (parent?.allow ?? 0n) | (parent?.deny ?? 0n) | (own?.allow ?? 0n) | (own?.deny ?? 0n);

    return bitsOf(mask)
        .map(bit => ({ bit, from: triState(parent, bit), to: triState(own, bit) }))
        .filter(diff => diff.from !== diff.to);
}

/* ------------------------------------------------------------------ */
/* Channel layout                                                     */
/* ------------------------------------------------------------------ */

// text, voice, category, announcement, stage, directory, forum, media (threads are skipped on purpose)
const SHOWN_TYPES = new Set<number>([0, 2, 4, 5, 13, 14, 15, 16]);
const VOICE_TYPES = new Set<number>([2, 13]);
const CATEGORY_TYPE = 4;

export const isVoiceType = (type: number) => VOICE_TYPES.has(type);

const toBig = (value: bigint | number | string | null | undefined) => BigInt(value ?? 0);

function compareIds(a: string, b: string) {
    if (a.length !== b.length) return a.length - b.length;
    if (a === b) return 0;
    return a < b ? -1 : 1;
}

// Discord lists non-voice channels first, then voice, each ordered by position and then by id
function compareChannels(a: Channel, b: Channel) {
    const voiceA = isVoiceType(a.type) ? 1 : 0;
    const voiceB = isVoiceType(b.type) ? 1 : 0;

    return voiceA - voiceB
        || (a.position ?? 0) - (b.position ?? 0)
        || compareIds(a.id, b.id);
}

function sameOverwrites(a: Channel, b: Channel) {
    const first = Object.values(a.permissionOverwrites ?? {});
    const second = b.permissionOverwrites ?? {};

    if (first.length !== Object.keys(second).length) return false;

    return first.every(overwrite => {
        const other = second[overwrite.id];
        return other != null
            && other.type === overwrite.type
            && toBig(other.allow) === toBig(overwrite.allow)
            && toBig(other.deny) === toBig(overwrite.deny);
    });
}

export function buildLayout(guildId: string): LayoutCategory[] {
    const all = Object.values(GuildChannelsStore.getMutableGuildChannelsForGuild(guildId) ?? {})
        .filter(channel => channel != null && SHOWN_TYPES.has(channel.type));

    const categories = all.filter(channel => channel.type === CATEGORY_TYPE).sort(compareChannels);
    const categoryIds = new Set(categories.map(category => category.id));

    const buckets = new Map<string | null, Channel[]>();
    for (const channel of all) {
        if (channel.type === CATEGORY_TYPE) continue;

        const key = channel.parent_id != null && categoryIds.has(channel.parent_id) ? channel.parent_id : null;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(channel);
        else buckets.set(key, [channel]);
    }

    const toLayoutChannels = (channels: Channel[], category: Channel | null): LayoutChannel[] =>
        channels
            .sort(compareChannels)
            .map(channel => ({ channel, synced: category != null && sameOverwrites(channel, category) }));

    const layout: LayoutCategory[] = [];

    const orphans = buckets.get(null);
    if (orphans?.length) layout.push({ category: null, channels: toLayoutChannels(orphans, null) });

    for (const category of categories) {
        layout.push({ category, channels: toLayoutChannels(buckets.get(category.id) ?? [], category) });
    }

    return layout;
}

/* ------------------------------------------------------------------ */
/* Role analysis                                                      */
/* ------------------------------------------------------------------ */

export function getRoleOverwrite(channel: Channel, roleId: string): Overwrite | null {
    const overwrite = channel.permissionOverwrites?.[roleId];
    if (!overwrite || overwrite.type !== PermissionOverwriteType.ROLE) return null;

    const allow = toBig(overwrite.allow);
    const deny = toBig(overwrite.deny);
    if (allow === 0n && deny === 0n) return null;

    return { allow, deny };
}

/** How many categories/channels carry an overwrite for each role id. */
export function countRoleOverwrites(layout: LayoutCategory[]): Map<string, number> {
    const counts = new Map<string, number>();

    const add = (channel: Channel) => {
        for (const overwrite of Object.values(channel.permissionOverwrites ?? {})) {
            if (overwrite.type !== PermissionOverwriteType.ROLE) continue;
            if (toBig(overwrite.allow) === 0n && toBig(overwrite.deny) === 0n) continue;

            counts.set(overwrite.id, (counts.get(overwrite.id) ?? 0) + 1);
        }
    };

    for (const { category, channels } of layout) {
        if (category) add(category);
        for (const { channel } of channels) add(channel);
    }

    return counts;
}

function getRelation(category: Channel | null, synced: boolean, own: Overwrite | null, parent: Overwrite | null): Relation {
    if (!category) return own ? "standalone" : "none";
    if (synced) return own ? "synced" : "none";
    if (own && parent) return own.allow === parent.allow && own.deny === parent.deny ? "same" : "differs";
    if (own) return "added";
    if (parent) return "removed";
    return "none";
}

const top = (counts: Map<bigint, number>) =>
    [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

export function analyzeRole(layout: LayoutCategory[], roleId: string): RoleAnalysis {
    const summary: RoleSummary = {
        channels: 0,
        categories: 0,
        channelsWithOverwrite: 0,
        categoriesWithOverwrite: 0,
        inherited: 0,
        own: 0,
        withAllow: 0,
        withDeny: 0,
        topAllowed: [],
        topDenied: []
    };

    const allowed = new Map<bigint, number>();
    const denied = new Map<bigint, number>();

    const tally = (overwrite: Overwrite) => {
        for (const bit of bitsOf(overwrite.allow)) allowed.set(bit, (allowed.get(bit) ?? 0) + 1);
        for (const bit of bitsOf(overwrite.deny)) denied.set(bit, (denied.get(bit) ?? 0) + 1);
    };

    const rows = layout.map(({ category, channels }): CategoryRow => {
        const parent = category ? getRoleOverwrite(category, roleId) : null;

        if (category) {
            summary.categories++;
            if (parent) {
                summary.categoriesWithOverwrite++;
                tally(parent);
            }
        }

        return {
            category,
            overwrite: parent,
            channels: channels.map(({ channel, synced }): ChannelRow => {
                const overwrite = getRoleOverwrite(channel, roleId);
                summary.channels++;

                if (overwrite) {
                    summary.channelsWithOverwrite++;

                    if (synced) {
                        summary.inherited++;
                    } else {
                        summary.own++;
                        tally(overwrite);
                    }

                    if (overwrite.allow !== 0n) summary.withAllow++;
                    if (overwrite.deny !== 0n) summary.withDeny++;
                }

                return { channel, overwrite, parent, relation: getRelation(category, synced, overwrite, parent) };
            })
        };
    });

    summary.topAllowed = top(allowed);
    summary.topDenied = top(denied);

    return { rows, summary };
}

/* ------------------------------------------------------------------ */
/* Filtering                                                          */
/* ------------------------------------------------------------------ */

export function filterRows(rows: CategoryRow[], filters: Filters): VisibleCategoryRow[] {
    const query = filters.query.trim().toLowerCase();
    const matches = (name: string | undefined) => !query || (name ?? "").toLowerCase().includes(query);

    const kindOk = (overwrite: Overwrite | null) =>
        filters.kind === "all"
        || (overwrite != null && (filters.kind === "allow" ? overwrite.allow !== 0n : overwrite.deny !== 0n));

    const channelOk = (row: ChannelRow) => {
        if (filters.hideSynced && row.relation === "synced") return false;
        // "removed" has no own overwrite but is interesting: the category's override is not applied here
        if (filters.onlyOverrides && row.overwrite == null && row.relation !== "removed") return false;
        return kindOk(row.overwrite);
    };

    const result: VisibleCategoryRow[] = [];

    for (const row of rows) {
        const categoryMatches = row.category != null && matches(row.category.name);

        const channels = row.channels.filter(channelRow =>
            channelOk(channelRow) && (!query || categoryMatches || matches(channelRow.channel.name))
        );

        const strict = filters.onlyOverrides || filters.kind !== "all";
        const showCategory = row.category != null
            && categoryMatches
            && (!strict || (row.overwrite != null && kindOk(row.overwrite)));

        if (channels.length > 0 || showCategory) {
            result.push({ ...row, channels, total: row.channels.length });
        }
    }

    return result;
}
