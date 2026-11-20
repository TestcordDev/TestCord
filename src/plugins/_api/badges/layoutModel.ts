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

const KEY_PATTERN = /^(?:discord:\d+|profile:.+|cosmetic:(?:discord:\d+|profile:.+))$/;

export function badgeLayoutKey(badge: LayoutBadge): string {
    if (badge.layoutKey) return badge.layoutKey;
    const id = badge.id ?? String(badge.badge_id ?? "");
    const profileId = id.replace(/^vc-\d{15,22}-/, "");
    const nativeId = typeof badge.badge_id === "number" ? badge.badge_id : getDirectoryId(profileId);
    const key = nativeId !== undefined ? `discord:${nativeId}` : `profile:${profileId}`;
    return badge.cosmetic ? `cosmetic:${key}` : key;
}

export function applyBadgeOrder<T extends LayoutBadge>(badges: T[], order: string[]): T[] {
    const ranks = new Map(order.map((key, index) => [key, index]));
    return [...badges].sort((a, b) => (ranks.get(badgeLayoutKey(a)) ?? order.length) - (ranks.get(badgeLayoutKey(b)) ?? order.length));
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
        for (const key of ["detail", "description", "obtainedAt"] as const) {
            if (badge[key] !== undefined) {
                if (typeof badge[key] !== "string" || badge[key].length > (key === "obtainedAt" ? 40 : 500)) return null;
                record[key] = badge[key];
            }
        }
        if (record.obtainedAt !== undefined && !Number.isFinite(Date.parse(record.obtainedAt))) return null;
        cosmetics.push(record);
    }
    return { version: 1, order, cosmetics };
}
