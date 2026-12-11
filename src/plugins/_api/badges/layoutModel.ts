/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getDirectoryId } from "@api/nativeBadgeIds";

export interface SharedCosmeticBadge {
    key: string;
    name: string;
    iconSrc: string;
    largeIconSrc?: string;
    detail?: string;
    description?: string;
    infoLabel?: string;
    rarity?: number;
    currentTier?: string;
    nextTier?: string;
    obtainedAt?: string;
}

export interface PersonalBadgeLayout {
    version: 1;
    order: string[];
    cosmetics: SharedCosmeticBadge[];
}

export interface LayoutBadge {
    id?: string;
    badge_id?: string | number;
    cosmetic?: boolean;
    layoutKey?: string;
}

export interface HydratableDirectoryTier {
    key?: string;
    name?: string;
    owned?: boolean;
    rarity?: number;
    simple_icon_url?: string;
    simple_icon_raster_url?: string;
    complex_icon_static_url?: string;
    complex_icon_animated_url?: string;
}

export interface HydratableDirectoryBadge extends LayoutBadge {
    name?: string;
    description?: string;
    info_label?: string;
    rarity?: number;
    simple_icon_url?: string;
    simple_icon_raster_url?: string;
    complex_icon_static_url?: string;
    complex_icon_animated_url?: string;
    obtained_at?: string | null;
    owned?: boolean;
    hidden?: boolean;
    is_earnable?: boolean;
    current_tier?: string;
    next_tier?: string;
    tiers?: HydratableDirectoryTier[];
    tier_obtained_at?: Record<string, string>;
    progress?: Array<{ progress_type: number; current: number; floor: number; threshold: number; unit: string; window: null; progress_helper_text: string; }>;
}

const KEY_PATTERN = /^(?:discord:\d+|profile:.+|cosmetic:(?:discord:\d+|profile:.+))$/;

const VC_BADGE_ID_PREFIX_RE = /^vc-\d{15,22}-/;

export function baseLayoutKey(key: string): string {
    return key.startsWith("cosmetic:") ? key.slice(9) : key;
}

export function parseCosmeticDirectoryId(key: string): number | undefined {
    const match = /^cosmetic:discord:(\d+)$/.exec(key);
    if (match) return Number(match[1]);
    const profile = /^cosmetic:profile:(.+)$/.exec(key);
    if (profile) return getDirectoryId(profile[1]);
    return undefined;
}

export function badgeLayoutKey(badge: LayoutBadge): string {
    if (badge.layoutKey) return badge.layoutKey;
    const id = badge.id ?? String(badge.badge_id ?? "");
    const profileId = id.startsWith("vc-") ? id.replace(VC_BADGE_ID_PREFIX_RE, "") : id;
    const nativeId = typeof badge.badge_id === "number" ? badge.badge_id : getDirectoryId(profileId);
    const key = nativeId !== undefined ? `discord:${nativeId}` : `profile:${profileId}`;
    return badge.cosmetic ? `cosmetic:${key}` : key;
}

export function applyBadgeOrder<T extends LayoutBadge>(badges: T[], order: string[]): T[] {
    if (badges.length <= 1 || order.length === 0) return badges.slice();
    const exactRanks = new Map<string, number>();
    const baseRanks = new Map<string, number>();
    for (let i = 0; i < order.length; i++) {
        const key = order[i];
        exactRanks.set(key, i);
        const base = baseLayoutKey(key);
        if (!baseRanks.has(base)) baseRanks.set(base, i);
    }
    const keys = new Array<string>(badges.length);
    const presentExact = new Set<string>();
    for (let i = 0; i < badges.length; i++) {
        const k = badgeLayoutKey(badges[i]);
        keys[i] = k;
        presentExact.add(k);
    }
    const defaultRank = order.length;
    const ranked = new Array<{ badge: T; rank: number; index: number }>(badges.length);
    for (let i = 0; i < badges.length; i++) {
        const key = keys[i];
        let rank = exactRanks.get(key);
        if (rank === undefined) {
            const base = baseLayoutKey(key);
            const other = key.startsWith("cosmetic:") ? base : `cosmetic:${base}`;
            if (!presentExact.has(other)) {
                rank = baseRanks.get(base);
            }
        }
        ranked[i] = { badge: badges[i], rank: rank ?? defaultRank, index: i };
    }
    ranked.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
    const result = new Array<T>(badges.length);
    for (let i = 0; i < ranked.length; i++) result[i] = ranked[i].badge;
    return result;
}

export function moveLayoutBadge<T>(badges: T[], from: number, to: number): T[] {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= badges.length || to >= badges.length || from === to) return badges;
    const next = [...badges];
    const [badge] = next.splice(from, 1);
    next.splice(to, 0, badge);
    return next;
}

const SAFE_COSMETIC_ICON_HOSTS = new Set([
    "cdn.discordapp.com",
    "media.discordapp.net",
    "cdn.discord.com",
    "git.testcord.dev",
    "codeberg.org",
    "raw.githubusercontent.com",
]);
const safeCosmeticIconCache = new Map<string, boolean>();
const SAFE_COSMETIC_ICON_CACHE_MAX = 512;

export function safeCosmeticIcon(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 2048 || !value.startsWith("https://")) return false;
    const cached = safeCosmeticIconCache.get(value);
    if (cached !== undefined) return cached;
    let valid = false;
    try {
        const url = new URL(value);
        valid = url.protocol === "https:" && !url.username && !url.password && !url.port && SAFE_COSMETIC_ICON_HOSTS.has(url.hostname);
    } catch {
        valid = false;
    }
    if (safeCosmeticIconCache.size >= SAFE_COSMETIC_ICON_CACHE_MAX) {
        const oldest = safeCosmeticIconCache.keys().next().value;
        if (oldest !== undefined) safeCosmeticIconCache.delete(oldest);
    }
    safeCosmeticIconCache.set(value, valid);
    return valid;
}

function inferAgeYears(obtainedAt: string | undefined): number | undefined {
    if (!obtainedAt) return undefined;
    const date = new Date(obtainedAt);
    if (!Number.isFinite(date.getTime())) return undefined;
    const now = new Date();
    return Math.max(0, now.getUTCFullYear() - date.getUTCFullYear() - Number(now.getUTCMonth() * 100 + now.getUTCDate() < date.getUTCMonth() * 100 + date.getUTCDate()));
}

function inferInfoLabel(base: HydratableDirectoryBadge, shared: SharedCosmeticBadge): string {
    if (shared.infoLabel) return shared.infoLabel;
    if (Number(base.badge_id) === 18) {
        const years = inferAgeYears(shared.obtainedAt);
        if (years !== undefined) return years < 1 ? "<1 year old" : `${years} year${years === 1 ? "" : "s"} old`;
    }
    if (shared.description) {
        const colon = shared.description.indexOf(": ");
        if (colon > 0 && colon + 2 < shared.description.length) return shared.description.slice(colon + 2);
    }
    return base.info_label ?? shared.description ?? "";
}

const ACCOUNT_AGE_CONTENT_CDN = "https://cdn.discordapp.com/assets/content";
const ACCOUNT_AGE_FALLBACK_TIERS: HydratableDirectoryTier[] = ([
    ["one_year", "Seed", 1, "dda73966211a0c16533f8fcd9f1f27c27a628ef562927270e79df9b9c5e6cb12"],
    ["two_years", "Sprout", 1, "74e1884f930b0d69986f92aeea77d3ff3d3d00c540f386b63e6ebb382d5e927d"],
    ["three_years", "Sapling", 2, "217dab12dcb72d4c95f2863e9dddd5c42003345a001684ea55a736172f32eea1"],
    ["four_years", "Bud", 2, "26b89419a4f562ab31a1a72eac04833aa1026af937f1d53c088ec258df3db84b"],
    ["five_years", "Blossom", 3, "1db184b6d10a61a37dc30efdc74d587560fac5291c8bb329977e93bb5a312602"],
    ["six_years", "Redwood", 3, "6b0f2ed5be272942eeabea3a0289027d164c7b1ce6a76166d1c928a57db762c5"],
    ["seven_years", "Sequoia", 4, "c095e3e73591843a22dc979d1fcfe3d6cf6841d1f51387d208d19f8bed01deb7"],
    ["eight_years", "Bristlecone", 4, "867feeff5acd481c80bae557c586718fb5390bbaaa1cbde55fae296a7884e799"],
    ["nine_years", "Stromatolite", 5, "a6f4c487be2aa012f41f1fba40e664f914ede9251f4b967d890ab5c065a29fb7"],
    ["ten_years", "Primordial", 5, "1d8caace0299b12bcc469c35ce927e838abd9c645a22fe7c556f4394e57fa79b"],
] as const).map(([key, name, rarity, hash]) => {
    const icon = `${ACCOUNT_AGE_CONTENT_CDN}/${hash}.svg`;
    return { key, name, rarity, owned: false, simple_icon_url: icon, simple_icon_raster_url: icon };
});

export function buildFallbackNativeDirectoryBadge(nativeId: number, shared: SharedCosmeticBadge): HydratableDirectoryBadge | undefined {
    if (nativeId === 18) {
        return {
            badge_id: 18,
            name: shared.name || "Account Age",
            description: shared.detail ?? "Have an active Discord account for 1 year to unlock this badge.",
            is_earnable: true,
            owned: false,
            hidden: false,
            tiers: ACCOUNT_AGE_FALLBACK_TIERS.map(t => ({ ...t })),
        };
    }
    return undefined;
}

export function hydrateSharedNativeDirectoryBadge<T extends HydratableDirectoryBadge>(
    base: T,
    shared: SharedCosmeticBadge,
    options?: { clearForeignProgress?: boolean }
): T {
    const tiers = Array.isArray(base.tiers) ? base.tiers : [];
    let matchedIndex = -1;
    if (tiers.length > 0) {
        if (shared.currentTier) {
            matchedIndex = tiers.findIndex(t => t.key === shared.currentTier);
        }
        if (matchedIndex === -1) {
            matchedIndex = tiers.findIndex(t =>
                (!!shared.iconSrc && (t.simple_icon_url === shared.iconSrc || t.simple_icon_raster_url === shared.iconSrc))
                || (!!shared.largeIconSrc && (t.complex_icon_static_url === shared.largeIconSrc || t.complex_icon_animated_url === shared.largeIconSrc))
            );
        }
        if (matchedIndex === -1) {
            matchedIndex = tiers.findIndex(t =>
                !!t.name && (!!shared.description?.includes(t.name) || shared.name.includes(t.name))
            );
        }
        if (matchedIndex === -1 && Number(base.badge_id) === 18) {
            const years = inferAgeYears(shared.obtainedAt);
            if (years !== undefined) matchedIndex = Math.min(tiers.length - 1, Math.max(0, years - 1));
        }
    }

    const tier = matchedIndex >= 0 ? tiers[matchedIndex] : undefined;
    const nextTier = matchedIndex >= 0 ? tiers[matchedIndex + 1]?.key : shared.nextTier;
    const isAgeBadge = Number(base.badge_id) === 18;
    const ageDate = isAgeBadge && shared.obtainedAt ? new Date(shared.obtainedAt) : null;
    let { progress } = base;
    if (ageDate && Number.isFinite(ageDate.getTime()) && matchedIndex >= 0) {
        if (tiers[matchedIndex + 1]) {
            const anniversary = (years: number) => {
                const date = new Date(ageDate);
                date.setUTCFullYear(date.getUTCFullYear() + years);
                return date;
            };
            const ageStart = anniversary(matchedIndex + 1).getTime();
            const ageEnd = anniversary(matchedIndex + 2).getTime();
            progress = [{
                progress_type: 1,
                current: Math.max(0, Math.floor((Date.now() - ageStart) / 86_400_000)),
                floor: 0,
                threshold: Math.max(1, Math.round((ageEnd - ageStart) / 86_400_000)),
                unit: "days",
                window: null,
                progress_helper_text: `${Math.max(0, Math.ceil((ageEnd - Date.now()) / 86_400_000))} days until year ${matchedIndex + 2}`,
            }];
        } else {
            progress = [];
        }
    } else if (matchedIndex >= 0 && !tiers[matchedIndex + 1]) {
        progress = [];
    } else if (options?.clearForeignProgress) {
        progress = [];
    }

    return {
        ...base,
        cosmetic: true,
        layoutKey: shared.key,
        tier_obtained_at: {},
        ...(progress !== undefined ? { progress } : {}),
        name: base.name ?? shared.name,
        description: base.description ?? shared.detail ?? shared.description ?? shared.name,
        info_label: inferInfoLabel(base, shared),
        obtained_at: shared.obtainedAt ?? base.obtained_at ?? null,
        rarity: tier?.rarity ?? shared.rarity ?? base.rarity,
        simple_icon_url: tier?.simple_icon_url ?? shared.iconSrc ?? base.simple_icon_url,
        simple_icon_raster_url: tier?.simple_icon_raster_url ?? shared.iconSrc ?? base.simple_icon_raster_url,
        complex_icon_static_url: tier?.complex_icon_static_url ?? shared.largeIconSrc ?? shared.iconSrc ?? base.complex_icon_static_url,
        complex_icon_animated_url: tier?.complex_icon_animated_url ?? base.complex_icon_animated_url,
        owned: true,
        hidden: false,
        current_tier: tier?.key ?? shared.currentTier ?? base.current_tier,
        next_tier: nextTier,
        tiers: matchedIndex >= 0
            ? tiers.map((t, i) => ({
                ...t,
                owned: i <= matchedIndex,
                ...(i === matchedIndex && !t.complex_icon_static_url && shared.largeIconSrc ? { complex_icon_static_url: shared.largeIconSrc } : {}),
            }))
            : tiers,
    };
}

export function parsePersonalBadgeLayout(value: unknown): PersonalBadgeLayout | null {
    if (!value || typeof value !== "object") return null;
    const layout = value as Record<string, unknown>;
    if (layout.version !== 1 || !Array.isArray(layout.order) || layout.order.length > 128 || !Array.isArray(layout.cosmetics) || layout.cosmetics.length > 64) return null;
    const order: string[] = [];
    for (const key of layout.order) {
        if (typeof key !== "string" || !key.length || key.length > 2048 || !KEY_PATTERN.test(key) || order.includes(key)) return null;
        order.push(key);
    }
    const cosmetics: SharedCosmeticBadge[] = [];
    for (const item of layout.cosmetics) {
        if (!item || typeof item !== "object") return null;
        const badge = item as Record<string, unknown>;
        if (typeof badge.key !== "string" || !badge.key.startsWith("cosmetic:") || !order.includes(badge.key) || cosmetics.some(b => b.key === badge.key) || typeof badge.name !== "string" || !badge.name.trim() || badge.name.length > 128 || !safeCosmeticIcon(badge.iconSrc)) return null;
        const record: SharedCosmeticBadge = { key: badge.key, name: badge.name, iconSrc: badge.iconSrc };
        if (badge.largeIconSrc !== undefined) {
            if (!safeCosmeticIcon(badge.largeIconSrc)) return null;
            record.largeIconSrc = badge.largeIconSrc;
        }
        for (const key of ["detail", "description", "obtainedAt", "infoLabel", "currentTier", "nextTier"] as const) {
            if (badge[key] !== undefined) {
                const maxLen = key === "obtainedAt" ? 40 : key === "detail" || key === "description" ? 500 : 128;
                if (typeof badge[key] !== "string" || badge[key].length > maxLen) return null;
                record[key] = badge[key];
            }
        }
        if (badge.rarity !== undefined) {
            if (typeof badge.rarity !== "number" || !Number.isInteger(badge.rarity) || badge.rarity < 0 || badge.rarity > 10) return null;
            record.rarity = badge.rarity;
        }
        if (record.obtainedAt !== undefined && !Number.isFinite(Date.parse(record.obtainedAt))) return null;
        cosmetics.push(record);
    }
    return { version: 1, order, cosmetics };
}
