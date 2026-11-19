/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BadgePosition, type ProfileBadge } from "@api/Badges";
import { GAME_TIME_TIERS, GAME_VARIETY_TIERS, NITRO_LEVELS, STREAMING_TIERS, type TieredBadge } from "@testcordplugins/fakeUserProfile/data";
import { isObject } from "@utils/misc";

import { parseAccountAgeDate, parseAccountAgeYear, type SavedUser } from "./data";

export { GAME_TIME_TIERS, GAME_VARIETY_TIERS, NITRO_LEVELS, STREAMING_TIERS };

const CONTENT_CDN = "https://cdn.discordapp.com/assets/content";
const ACCOUNT_AGE_TIERS = [
    ["Seed", "dda73966211a0c16533f8fcd9f1f27c27a628ef562927270e79df9b9c5e6cb12"],
    ["Sprout", "74e1884f930b0d69986f92aeea77d3ff3d3d00c540f386b63e6ebb382d5e927d"],
    ["Sapling", "217dab12dcb72d4c95f2863e9dddd5c42003345a001684ea55a736172f32eea1"],
    ["Bud", "26b89419a4f562ab31a1a72eac04833aa1026af937f1d53c088ec258df3db84b"],
    ["Blossom", "1db184b6d10a61a37dc30efdc74d587560fac5291c8bb329977e93bb5a312602"],
    ["Redwood", "6b0f2ed5be272942eeabea3a0289027d164c7b1ce6a76166d1c928a57db762c5"],
    ["Sequoia", "c095e3e73591843a22dc979d1fcfe3d6cf6841d1f51387d208d19f8bed01deb7"],
    ["Bristlecone", "867feeff5acd481c80bae557c586718fb5390bbaaa1cbde55fae296a7884e799"],
    ["Stromatolite", "a6f4c487be2aa012f41f1fba40e664f914ede9251f4b967d890ab5c065a29fb7"],
    ["Primordial", "1d8caace0299b12bcc469c35ce927e838abd9c645a22fe7c556f4394e57fa79b"],
].map(([name, hash], i) => ({ name, threshold: i + 1, icon: `${CONTENT_CDN}/${hash}.svg` }));

export const GIFTING_BADGES = [
    { id: "gifting-patron", label: "Patron (1 gift)", icon: "https://cdn.discordapp.com/badge-icons/ac305d1b9481f312ce4419e7f8296558.png" },
    { id: "gifting-champion", label: "Champion (2 gifts)", icon: "https://cdn.discordapp.com/badge-icons/8b7792c4f65953d3ff564f23429cb79e.png" },
    { id: "gifting-luminary", label: "Luminary (3 gifts)", icon: "https://cdn.discordapp.com/badge-icons/3119f5504b2cd09576a323908c7c3517.png" },
    { id: "gifting-icon", label: "Icon (6 gifts)", icon: "https://cdn.discordapp.com/badge-icons/64f2413c9b9803661322aaad25826b62.png" },
    { id: "gifting-hero", label: "Hero (10 gifts)", icon: "https://cdn.discordapp.com/badge-icons/77d65b1f210014a11eb1582ee06ab684.png" },
    { id: "gifting-legend", label: "Legend (20 gifts)", icon: "https://cdn.discordapp.com/badge-icons/7fe346cfc5da1340087d8759a9e7a395.png" },
];

export const CUSTOM_BADGES = [
    { id: "quest", nativeId: "quest_completed", label: "Completed a quest", icon: "https://cdn.discordapp.com/badge-icons/7d9ae358c8c5e118768335dbe68b4fb8.png" },
    { id: "orbs", nativeId: "orb_profile_badge", label: "Orbs Apprentice", icon: "https://cdn.discordapp.com/badge-icons/83d8a1eb09a8d64e59233eec5d4d5c2d.png" },
    { id: "oldname", nativeId: "legacy_username", label: "Old username", icon: "https://cdn.discordapp.com/badge-icons/6de6d34650760ba5551a79732e98ed60.png" },
];

export const DIRECTORY_IDS: Record<string, number> = {
    premium: 1, partner: 2, certified_moderator: 3, hypesquad: 4,
    hypesquad_house_1: 5, hypesquad_house_2: 6, hypesquad_house_3: 7,
    bug_hunter_level_1: 8, bug_hunter_level_2: 9, verified_developer: 10,
    early_supporter: 11, legacy_username: 13, quest_completed: 14,
    orb_profile_badge: 16, gifting: 17, account_age: 18, streaming: 19,
    game_time: 20, game_variety: 21, staff: 22,
};

export function getDirectoryId(id: string): number | undefined {
    return id.startsWith("guild_booster_lvl") ? 12 : DIRECTORY_IDS[id];
}

export function isProfileBadge(value: unknown): value is { id: string; } {
    if (!isObject(value)) return false;
    const badge = value as Record<string, unknown>;
    return typeof badge.id === "string" && ["description", "icon", "iconSrc", "link"].every(key => badge[key] == null || typeof badge[key] === "string");
}

export interface NativeBadgeTier {
    key: string;
    name?: string;
    owned?: boolean;
    rarity?: ProfileBadge["rarity"];
    simple_icon_url?: string;
    simple_icon_raster_url?: string;
    complex_icon_static_url?: string;
    complex_icon_animated_url?: string;
}

export interface NativeBadge extends Omit<NativeBadgeTier, "key"> {
    badge_id: number;
    description?: string;
    info_label?: string;
    obtained_at?: string | null;
    hidden?: boolean;
    is_earnable?: boolean;
    current_tier?: string;
    next_tier?: string;
    tiers?: NativeBadgeTier[];
    tier_obtained_at?: Record<string, string>;
    progress?: Array<{ progress_type: number; current: number; floor: number; threshold: number; unit: string; window: null; progress_helper_text: string; }>;
}

export function pickTier(tiers: TieredBadge[], value: number): TieredBadge {
    return tiers.findLast(tier => value >= tier.threshold) ?? tiers[0];
}

export function inferNitroLevel(since: Date): number {
    const now = new Date();
    const months = (now.getFullYear() - since.getFullYear()) * 12 + now.getMonth() - since.getMonth() - Number(now.getDate() < since.getDate());
    return Math.max(0, NITRO_LEVELS.findLastIndex(level => months >= level.months));
}

export function getAchievementBadges(manual: Partial<SavedUser>, createdAt: Date): ProfileBadge[] {
    const badges: ProfileBadge[] = [];
    const badgeYear = parseAccountAgeYear(manual.manualAccountAgeYear);
    const badgeDate = parseAccountAgeDate(manual.manualAccountAgeDate) ?? (badgeYear == null ? createdAt : new Date(badgeYear, 0, 1, 12));
    if (manual.manualShowAccountAgeBadge && Number.isFinite(badgeDate.getTime())) {
        const now = new Date();
        const years = Math.max(0, now.getUTCFullYear() - badgeDate.getUTCFullYear() - Number(now.getUTCMonth() * 100 + now.getUTCDate() < badgeDate.getUTCMonth() * 100 + badgeDate.getUTCDate()));
        const tier = pickTier(ACCOUNT_AGE_TIERS, years);
        badges.push({ id: "account_age", description: `Account Age ${tier.name}`, infoLabel: years < 1 ? "<1 year old" : `${years} year${years === 1 ? "" : "s"} old`, iconSrc: tier.icon, obtainedAt: badgeDate.toISOString() });
    }
    for (const [id, label, value, tiers] of [
        ["game_time", "hours of games played", manual.manualGameTimeHours ?? -1, GAME_TIME_TIERS],
        ["streaming", "hours streamed", manual.manualStreamHours ?? -1, STREAMING_TIERS],
        ["game_variety", "games played", manual.manualGameVarietyCount ?? -1, GAME_VARIETY_TIERS],
    ] as const) {
        if (!Number.isFinite(value) || value < 0) continue;
        const tier = pickTier(tiers, value);
        const infoLabel = `${Math.floor(value).toLocaleString()} ${label}`;
        badges.push({ id, description: `${tier.name}: ${infoLabel}`, infoLabel, iconSrc: tier.icon });
    }
    const gifting = GIFTING_BADGES.findLast(b => manual.manualGiftingBadgeIds?.includes(b.id));
    if (gifting) badges.push({ id: "gifting", description: gifting.label, infoLabel: gifting.label, iconSrc: gifting.icon });
    for (const custom of CUSTOM_BADGES) {
        if (!manual.manualCustomBadgeIds?.includes(custom.id)) continue;
        badges.push({ id: custom.nativeId, description: custom.id === "oldname" && manual.manualOldName ? `Old username: ${manual.manualOldName}` : custom.label, iconSrc: custom.icon });
    }
    return badges.map(badge => ({ ...badge, key: `fakeuserswitcher-${badge.id}`, position: BadgePosition.END }));
}

export function buildDirectoryBadge(badge: ProfileBadge, base?: NativeBadge, nitroLevel?: number): NativeBadge {
    const directoryId = getDirectoryId(badge.id) ?? 0;
    const tiers = base?.tiers ?? [];
    const level = nitroLevel == null ? undefined : NITRO_LEVELS[nitroLevel];
    const index = level ? nitroLevel ?? 0 : badge.id.startsWith("guild_booster_lvl")
        ? Number(badge.id.slice("guild_booster_lvl".length)) - 1
        : Math.max(0, tiers.findIndex(t => !!t.name && !!badge.description?.includes(t.name)));
    const tier = tiers[index];
    const ageDate = badge.id === "account_age" && badge.obtainedAt ? new Date(badge.obtainedAt) : null;
    const anniversary = (years: number) => {
        const date = new Date(ageDate ?? NaN);
        date.setUTCFullYear(date.getUTCFullYear() + years);
        return date;
    };
    const ageStart = ageDate ? anniversary(index + 1).getTime() : 0;
    const ageEnd = ageDate ? anniversary(index + 2).getTime() : 0;
    return {
        ...base,
        ...(ageDate ? {
            tier_obtained_at: {},
            progress: tiers[index + 1] ? [{
                progress_type: 1,
                current: Math.max(0, Math.floor((Date.now() - ageStart) / 86_400_000)),
                floor: 0,
                threshold: Math.round((ageEnd - ageStart) / 86_400_000),
                unit: "days",
                window: null,
                progress_helper_text: `${Math.max(0, Math.ceil((ageEnd - Date.now()) / 86_400_000))} days until year ${index + 2}`,
            }] : [],
        } : {}),
        badge_id: directoryId,
        name: badge.name ?? base?.name ?? badge.description,
        description: badge.detail ?? base?.description ?? badge.description,
        info_label: badge.infoLabel ?? badge.description ?? "",
        obtained_at: badge.obtainedAt ?? null,
        rarity: level ? level.rarity as ProfileBadge["rarity"] : tier?.rarity ?? base?.rarity,
        simple_icon_url: level?.menuIcon ?? tier?.simple_icon_url ?? badge.iconSrc,
        simple_icon_raster_url: level?.icon ?? tier?.simple_icon_raster_url ?? badge.iconSrc,
        complex_icon_static_url: level?.complexIcon ?? tier?.complex_icon_static_url ?? badge.largeIconSrc ?? badge.iconSrc,
        complex_icon_animated_url: level?.animatedIcon ?? tier?.complex_icon_animated_url,
        owned: true,
        hidden: false,
        is_earnable: base?.is_earnable ?? false,
        current_tier: level?.key ?? tier?.key ?? base?.current_tier,
        next_tier: level ? NITRO_LEVELS[index + 1]?.key : tiers[index + 1]?.key,
        tiers: tiers.map((t, i) => ({ ...t, owned: i <= index })),
    };
}
