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

export function baseLayoutKey(key: string): string {
    return key.replace(/^cosmetic:/, "");
}

export function parseCosmeticDirectoryId(key: string): number | undefined {
    const match = /^cosmetic:discord:(\d+)$/.exec(key);
    return match ? Number(match[1]) : undefined;
}

export function badgeLayoutKey(badge: LayoutBadge): string {
    if (badge.layoutKey) return badge.layoutKey;
    const id = badge.id ?? String(badge.badge_id ?? "");
    const profileId = id.replace(/^vc-\d{15,22}-/, "");
    const nativeId = typeof badge.badge_id === "number" ? badge.badge_id : getDirectoryId(profileId);
    const key = nativeId !== undefined ? `discord:${nativeId}` : `profile:${profileId}`;
    return badge.cosmetic ? `cosmetic:${key}` : key;
}

export function applyBadgeOrder<T extends LayoutBadge>(badges: T[], order: string[]): T[] {
    const exactRanks = new Map<string, number>();
    const baseRanks = new Map<string, number>();
    order.forEach((key, index) => {
        exactRanks.set(key, index);
        const base = baseLayoutKey(key);
        if (!baseRanks.has(base)) baseRanks.set(base, index);
    });
    const presentExact = new Set(badges.map(badgeLayoutKey));
    const rankOf = (badge: T) => {
        const key = badgeLayoutKey(badge);
        const exact = exactRanks.get(key);
        if (exact !== undefined) return exact;
        const base = baseLayoutKey(key);
        const other = key.startsWith("cosmetic:") ? base : `cosmetic:${base}`;
        if (!presentExact.has(other)) {
            const baseRank = baseRanks.get(base);
            if (baseRank !== undefined) return baseRank;
        }
        return order.length;
    };
    return [...badges].sort((a, b) => rankOf(a) - rankOf(b));
}

export function moveLayoutBadge<T>(badges: T[], from: number, to: number): T[] {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= badges.length || to >= badges.length || from === to) return badges;
    const next = [...badges];
    const [badge] = next.splice(from, 1);
    next.splice(to, 0, badge);
    return next;
}

export function safeCosmeticIcon(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 2048) return false;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port && ["cdn.discordapp.com", "media.discordapp.net", "cdn.discord.com", "git.testcord.dev", "codeberg.org", "raw.githubusercontent.com"].includes(url.hostname);
    } catch {
        return false;
    }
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

export function hydrateSharedNativeDirectoryBadge<T extends HydratableDirectoryBadge>(base: T, shared: SharedCosmeticBadge): T {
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
    }

    return {
        ...base,
        cosmetic: true,
        layoutKey: shared.key,
        ...(isAgeBadge && ageDate && Number.isFinite(ageDate.getTime()) ? { tier_obtained_at: {} } : {}),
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
        tiers: matchedIndex >= 0 ? tiers.map((t, i) => ({ ...t, owned: i <= matchedIndex })) : tiers,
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
