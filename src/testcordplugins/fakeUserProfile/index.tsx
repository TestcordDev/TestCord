/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addProfileBadge, BadgePosition, type ProfileBadge, removeProfileBadge } from "@api/Badges";
import { UserAreaButton, UserAreaRenderProps } from "@api/UserArea";
import { getUserSettingLazy } from "@api/UserSettings";
import BadgeAPIPlugin from "@plugins/_api/badges";
import { TestcordDevs } from "@utils/constants";
import { openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import type { User } from "@vencord/discord-types";
import { findByPropsLazy, waitFor } from "@webpack";
import { ComponentDispatch, FluxDispatcher, IconUtils, PresenceStore, React, SnowflakeUtils, UsernameUtils, UserProfileStore, UserStore } from "@webpack/common";

const { openBadgeDirectoryModal } = findByPropsLazy("openBadgeDirectoryModal");

let DecorationGridItem: React.ComponentType<any> | null = null;
let DecorationGridDecoration: React.ComponentType<any> | null = null;
let AvatarDecorationModalPreview: React.ComponentType<any> | null = null;

import { buildNativeDirectoryBadge, buildNitroDirectoryBadge, GAME_TIME_TIERS, GAME_VARIETY_TIERS, getCachedTarget, getManualProfile, isActive, isCurrentUser, loadData, loadTarget, logger, makeDateForUser, makeDateInRange, NITRO_LEVELS, restoreManualProfileIfNeeded, restoreStoredTarget, setEnabled, settings, STREAMING_TIERS, subscribe,type TieredBadge } from "./data";
import { FakeUserProfileModal, setCapturedComponents } from "./modal";
import styles from "./styles.css?managed";

const FLAG_BADGES: { flag: number; id: string; image: string; description: string; }[] = [
    { flag: 1 << 0, id: "staff", image: "https://cdn.discordapp.com/badge-icons/5e74e9b61934fc1f67c65515d1f7e60d.png", description: "Discord Staff" },
    { flag: 1 << 1, id: "partner", image: "https://cdn.discordapp.com/badge-icons/3f9748e53446a137a052f3454e2de41e.png", description: "Partnered Server Owner" },
    { flag: 1 << 2, id: "hypesquad", image: "https://cdn.discordapp.com/badge-icons/bf01d1073931f921909045f3a39fd264.png", description: "HypeSquad Events" },
    { flag: 1 << 3, id: "bug_hunter_level_1", image: "https://cdn.discordapp.com/badge-icons/2717692c7dca7289b35297368a940dd0.png", description: "Discord Bug Hunter" },
    { flag: 1 << 6, id: "hypesquad_house_1", image: "https://cdn.discordapp.com/badge-icons/8a88d63823d8a71cd5e390baa45efa02.png", description: "HypeSquad Bravery" },
    { flag: 1 << 7, id: "hypesquad_house_2", image: "https://cdn.discordapp.com/badge-icons/011940fd013da3f7fb926e4a1cd2e618.png", description: "HypeSquad Brilliance" },
    { flag: 1 << 8, id: "hypesquad_house_3", image: "https://cdn.discordapp.com/badge-icons/3aa41de486fa12454c3761e8e223442e.png", description: "HypeSquad Balance" },
    { flag: 1 << 9, id: "early_supporter", image: "https://cdn.discordapp.com/badge-icons/7060786766c9c840eb3019e725d2b358.png", description: "Early Supporter" },
    { flag: 1 << 14, id: "bug_hunter_level_2", image: "https://cdn.discordapp.com/badge-icons/848f79194d4be5ff5f81505cbd0ce1e6.png", description: "Golden Discord Bug Hunter" },
    { flag: 1 << 17, id: "verified_developer", image: "https://cdn.discordapp.com/badge-icons/6df5892e0f35b051f8b61eace34f4967.png", description: "Early Verified Bot Developer" },
    { flag: 1 << 18, id: "certified_moderator", image: "https://cdn.discordapp.com/badge-icons/fee1624003e2fee35cb398e125dc479b.png", description: "Moderator Programs Alumni" },
    { flag: 1 << 22, id: "active_developer", image: "https://cdn.discordapp.com/badge-icons/6bdc42827a38498929a4920da12695d9.png", description: "Active Developer" },
];

const CONTENT_CDN = "https://cdn.discordapp.com/assets/content";

const ACCOUNT_AGE_TIERS: TieredBadge[] = [
    { name: "Seed", threshold: 1, icon: `${CONTENT_CDN}/dda73966211a0c16533f8fcd9f1f27c27a628ef562927270e79df9b9c5e6cb12.svg` },
    { name: "Sprout", threshold: 2, icon: `${CONTENT_CDN}/74e1884f930b0d69986f92aeea77d3ff3d3d00c540f386b63e6ebb382d5e927d.svg` },
    { name: "Sapling", threshold: 3, icon: `${CONTENT_CDN}/217dab12dcb72d4c95f2863e9dddd5c42003345a001684ea55a736172f32eea1.svg` },
    { name: "Bud", threshold: 4, icon: `${CONTENT_CDN}/26b89419a4f562ab31a1a72eac04833aa1026af937f1d53c088ec258df3db84b.svg` },
    { name: "Blossom", threshold: 5, icon: `${CONTENT_CDN}/1db184b6d10a61a37dc30efdc74d587560fac5291c8bb329977e93bb5a312602.svg` },
    { name: "Redwood", threshold: 6, icon: `${CONTENT_CDN}/6b0f2ed5be272942eeabea3a0289027d164c7b1ce6a76166d1c928a57db762c5.svg` },
    { name: "Sequoia", threshold: 7, icon: `${CONTENT_CDN}/c095e3e73591843a22dc979d1fcfe3d6cf6841d1f51387d208d19f8bed01deb7.svg` },
    { name: "Bristlecone", threshold: 8, icon: `${CONTENT_CDN}/867feeff5acd481c80bae557c586718fb5390bbaaa1cbde55fae296a7884e799.svg` },
    { name: "Stromatolite", threshold: 9, icon: `${CONTENT_CDN}/a6f4c487be2aa012f41f1fba40e664f914ede9251f4b967d890ab5c065a29fb7.svg` },
    { name: "Primordial", threshold: 10, icon: `${CONTENT_CDN}/1d8caace0299b12bcc469c35ce927e838abd9c645a22fe7c556f4394e57fa79b.svg` }
];

const GIFTING_BADGES = [
    { id: "gifting-patron", label: "Patron (1 gift)", icon: "https://cdn.discordapp.com/badge-icons/ac305d1b9481f312ce4419e7f8296558.png" },
    { id: "gifting-champion", label: "Champion (2 gifts)", icon: "https://cdn.discordapp.com/badge-icons/8b7792c4f65953d3ff564f23429cb79e.png" },
    { id: "gifting-luminary", label: "Luminary (3 gifts)", icon: "https://cdn.discordapp.com/badge-icons/3119f5504b2cd09576a323908c7c3517.png" },
    { id: "gifting-icon", label: "Icon (6 gifts)", icon: "https://cdn.discordapp.com/badge-icons/64f2413c9b9803661322aaad25826b62.png" },
    { id: "gifting-hero", label: "Hero (10 gifts)", icon: "https://cdn.discordapp.com/badge-icons/77d65b1f210014a11eb1582ee06ab684.png" },
    { id: "gifting-legend", label: "Legend (20 gifts)", icon: "https://cdn.discordapp.com/badge-icons/7fe346cfc5da1340087d8759a9e7a395.png" }
] as const;

function pickTier(tiers: TieredBadge[], value: number): TieredBadge {
    let selected = tiers[0];
    for (const tier of tiers) {
        if (value >= tier.threshold) selected = tier;
        else break;
    }
    return selected;
}

/** Extract the bare hash from a badge-icons CDN URL so Discord's internal renderer can build the URL itself. */
function badgeIconHash(url: string): string {
    const m = url.match(/\/([a-f0-9]+)\.png/);
    return m ? m[1] : url;
}

const SNOWFLAKE_EPOCH = 1420070400000n;
function makeSnowflake(): string {
    return ((BigInt(Date.now()) - SNOWFLAKE_EPOCH) << 22n).toString();
}

function getTargetUser(): User | null {
    const t = getCachedTarget();
    if (!t) return null;
    return t.user;
}

function getTargetProfile(): any {
    const t = getCachedTarget();
    if (!t) return null;
    return t.profile;
}

function getManualAvatarDataUrl(): string | null {
    const target = getCachedTarget();
    if (!target?.manual) return null;
    return target.manualProfile?.avatarDataUrl || getManualProfile().avatarDataUrl || null;
}

function getManualBannerDataUrl(): string | null {
    const target = getCachedTarget();
    if (!target?.manual) return null;
    return target.manualProfile?.bannerDataUrl || getManualProfile().bannerDataUrl || null;
}

function buildOverrides(target: any): Record<string, unknown> {
    const profile = getTargetProfile();
    const banner = target.banner ?? profile?.banner ?? null;
    const overrides: Record<string, unknown> = {
        username: target.username,
        globalName: target.globalName,
        discriminator: target.discriminator,
        avatar: target.avatar,
        banner,
        publicFlags: target.publicFlags ?? target.flags ?? 0,
        flags: target.flags ?? 0,
        premiumType: target.premiumType ?? 0,
        premiumSince: target.premiumSince ?? profile?.premiumSince ?? null,
        premiumGuildSince: target.premiumGuildSince ?? profile?.premiumGuildSince ?? null,
        accentColor: target.accentColor ?? profile?.accentColor ?? null,
        usernameNormalized: typeof target.username === "string" ? target.username.toLowerCase() : undefined,
        bot: target.bot ?? false,
        system: target.system ?? false,
    };
    if (target.primaryGuild !== undefined) overrides.primaryGuild = target.primaryGuild;
    if (settings.store.spoofAvatarDecoration && target.avatarDecorationData !== undefined) overrides.avatarDecorationData = target.avatarDecorationData;
    if (target.clan !== undefined) overrides.clan = target.clan;
    if ((settings.store.spoofAvatarDecoration || settings.store.spoofNameplate || settings.store.spoofProfileEffect || settings.store.spoofProfileFrame) && target.collectibles !== undefined) overrides.collectibles = target.collectibles;
    if (target.displayNameStyles !== undefined) overrides.displayNameStyles = target.displayNameStyles;
    if (target.createdAt !== undefined) overrides.createdAt = target.createdAt;
    overrides.tag = `${target.username}${target.discriminator && target.discriminator !== "0" ? `#${target.discriminator}` : ""}`;
    return overrides;
}

function safeMergeUserProfile(original: any, overrides: any, userId?: string): any {
    if (!original) return { userId, ...overrides };

    let proto = Object.prototype;
    try {
        proto = Object.getPrototypeOf(original) || Object.prototype;
    } catch { /* ignore */ }

    const merged = Object.create(proto);

    try {
        Object.assign(merged, original);
    } catch {
        let keys: (string | symbol)[] = [];
        try {
            keys = [
                ...Object.getOwnPropertyNames(original),
                ...Object.getOwnPropertySymbols(original)
            ];
        } catch {
            try {
                keys = Object.keys(original);
            } catch { /* ignore */ }
        }
        const uniqueKeys = Array.from(new Set(keys));
        for (const key of uniqueKeys) {
            try {
                const desc = Object.getOwnPropertyDescriptor(original, key);
                if (desc) {
                    Object.defineProperty(merged, key, desc);
                } else {
                    merged[key as any] = original[key];
                }
            } catch {
                try {
                    merged[key as any] = original[key];
                } catch { /* ignore */ }
            }
        }
    }

    if (overrides) {
        for (const key of Object.keys(overrides)) {
            try {
                merged[key] = overrides[key];
            } catch { /* ignore */ }
        }
    }

    return merged;
}

function mergeUser(base: any, overrides: Record<string, unknown>): any {
    if (!base) return overrides;
    let proto = Object.prototype;
    try {
        proto = Object.getPrototypeOf(base) || Object.prototype;
    } catch { /* ignore */ }
    const wrap = Object.create(proto);

    let names: string[] = [];
    try {
        names = Array.from(new Set(Object.getOwnPropertyNames(base)));
    } catch {
        try {
            names = Object.keys(base);
        } catch { /* ignore */ }
    }
    for (const key of names) {
        try {
            const desc = Object.getOwnPropertyDescriptor(base, key);
            if (desc) {
                Object.defineProperty(wrap, key, desc);
            }
        } catch { /* ignore */ }
    }

    let symbols: symbol[] = [];
    try {
        symbols = Array.from(new Set(Object.getOwnPropertySymbols(base)));
    } catch { /* ignore */ }
    for (const sym of symbols) {
        try {
            const desc = Object.getOwnPropertyDescriptor(base, sym);
            if (desc) {
                Object.defineProperty(wrap, sym, desc);
            }
        } catch { /* ignore */ }
    }

    if (overrides) {
        for (const key of Object.keys(overrides)) {
            try {
                Object.defineProperty(wrap, key, {
                    value: overrides[key],
                    writable: true,
                    enumerable: true,
                    configurable: true,
                });
            } catch { /* ignore */ }
        }
    }
    return wrap;
}

function useUserAvatarDecoration(user: User) {
    if (!settings.store.spoofAvatarDecoration || !isActive()) return undefined;
    if (!isCurrentUser(user?.id)) return undefined;
    const t = getTargetUser() as any;
    const manual = getCachedTarget()?.manualProfile;
    const decoAsset = t?.avatarDecorationData?.asset || manual?.avatarDecoration || manual?.decorationAsset;
    if (!decoAsset) return undefined;
    return {
        asset: decoAsset,
        skuId: t?.avatarDecorationData?.skuId || manual?.avatarDecorationSkuId || decoAsset,
        animated: t?.avatarDecorationData?.animated ?? decoAsset.startsWith("a_"),
    };
}

let cachedWrap: { base: any; target: any; wrap: any; } | null = null;
let wrapping = false;

function wrapUser(base: any): any {
    const target = getTargetUser();
    if (!base || !target || !isActive()) return base;
    if (wrapping) return base;
    if (cachedWrap && cachedWrap.base === base && cachedWrap.target === target) return cachedWrap.wrap;
    wrapping = true;
    try {
        const wrap = mergeUser(base, buildOverrides(target));
        try {
            const manual = getCachedTarget()?.manualProfile;
            let createdAt: Date;
            if (manual?.createdAt) {
                const dateStr = manual.createdAt.includes("T") ? manual.createdAt : manual.createdAt + "T12:00:00Z";
                const d = new Date(dateStr);
                createdAt = !isNaN(d.getTime()) ? d : new Date(SnowflakeUtils.extractTimestamp(target.id));
            } else {
                createdAt = new Date(SnowflakeUtils.extractTimestamp(target.id));
            }
            Object.defineProperty(wrap, "createdAt", {
                get() { return createdAt; },
                enumerable: true,
                configurable: true,
            });
        } catch { /* ignore */ }
        cachedWrap = { base, target, wrap };
        return wrap;
    } finally {
        wrapping = false;
    }
}

function clearWrapCache() {
    cachedWrap = null;
    clearBadgeCache();
}

let originalGetUser: typeof UserStore.getUser | null = null;
let originalGetCurrentUser: typeof UserStore.getCurrentUser | null = null;
let originalGetUserAvatarURL: typeof IconUtils.getUserAvatarURL | null = null;
let originalGetUserBannerURL: typeof IconUtils.getUserBannerURL | null = null;
let originalGetName: typeof UsernameUtils.getName | null = null;
let originalGetGlobalName: typeof UsernameUtils.getGlobalName | null = null;
let originalGetFormattedName: typeof UsernameUtils.getFormattedName | null = null;
let originalGetUserTag: typeof UsernameUtils.getUserTag | null = null;
let originalUseName: typeof UsernameUtils.useName | null = null;
let originalUseUserTag: typeof UsernameUtils.useUserTag | null = null;
let originalExtractTimestamp: typeof SnowflakeUtils.extractTimestamp | null = null;
let originalGetStatus: typeof PresenceStore.getStatus | null = null;
let originalGetClientStatus: typeof PresenceStore.getClientStatus | null = null;
let originalGetActivities: typeof PresenceStore.getActivities | null = null;
let originalGetPrimaryActivity: typeof PresenceStore.getPrimaryActivity | null = null;
let originalGetUnfilteredActivities: typeof PresenceStore.getUnfilteredActivities | null = null;
let originalFindActivity: typeof PresenceStore.findActivity | null = null;
let originalGetApplicationActivity: typeof PresenceStore.getApplicationActivity | null = null;

let storePatched = false;
let utilsPatched = false;
let presencePatched = false;
let customStatusGetter: (() => any) | null = null;
let customStatusHook: (() => any) | null = null;

function hasManualFakeStatus(): boolean {
    const manual = getCachedTarget()?.manualProfile;
    return !!(manual && (manual.statusText || manual.statusEmojiId || manual.statusEmojiName));
}

// Build a CUSTOM_STATUS (type 4) activity from the manual profile's fake status.
function injectFakeStatus(activities: any[], realActivities: any[] = activities): any[] {
    if (settings.store.spoofStatus === false) return activities;
    const manual = getCachedTarget()?.manualProfile;
    const list = Array.isArray(activities) ? activities : [];
    if (!hasManualFakeStatus()) {
        const realStatus = realActivities?.find(a => a?.type === 4);
        return realStatus ? [realStatus, ...list.filter(a => a?.type !== 4)] : list;
    }
    if (list.some(a => a?.type === 4 && a?.name === "Custom Status" && a?.vcFakeUserProfile)) return list;
    return [
        {
            type: 4,
            name: "Custom Status",
            state: manual!.statusText || undefined,
            emoji: (manual!.statusEmojiId || manual!.statusEmojiName)
                ? { id: manual!.statusEmojiId || null, name: manual!.statusEmojiName || null, animated: manual!.statusEmojiAnimated }
                : null,
            created_at: Date.now(),
            vcFakeUserProfile: true,
        },
        ...list.filter(a => a?.type !== 4),
    ];
}

function patchStore() {
    if (storePatched) return;
    storePatched = true;

    originalGetUser = UserStore.getUser;
    originalGetCurrentUser = UserStore.getCurrentUser;

    UserStore.getUser = function (userId: string) {
        const u = originalGetUser!.call(this, userId);
        if (!isActive() || !u) return u;
        if (!isCurrentUser(userId)) return u;
        return wrapUser(u);
    };

    UserStore.getCurrentUser = function () {
        const u = originalGetCurrentUser!.call(this);
        if (!isActive()) return u;
        return wrapUser(u);
    };
}

function unpatchStore() {
    if (!storePatched) return;
    if (originalGetUser) UserStore.getUser = originalGetUser;
    if (originalGetCurrentUser) UserStore.getCurrentUser = originalGetCurrentUser;
    storePatched = false;
}

function patchUtils() {
    if (utilsPatched) return;
    utilsPatched = true;

    originalGetUserAvatarURL = IconUtils.getUserAvatarURL;
    originalGetUserBannerURL = IconUtils.getUserBannerURL;
    originalGetName = UsernameUtils.getName;
    originalGetGlobalName = UsernameUtils.getGlobalName;
    originalGetFormattedName = UsernameUtils.getFormattedName;
    originalGetUserTag = UsernameUtils.getUserTag;
    originalUseName = UsernameUtils.useName;
    originalUseUserTag = UsernameUtils.useUserTag;

    IconUtils.getUserAvatarURL = function (user: any, animated?: any, size?: any, format?: any) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const manualAvatar = getManualAvatarDataUrl();
            if (manualAvatar) return manualAvatar;
            const t = getTargetUser();
            if (t) {
                // No manual PFP uploaded — fall back to the real user's own avatar.
                // Pairing our avatar hash with the fake target ID builds a broken CDN URL.
                const manual = getCachedTarget()?.manualProfile;
                if (manual && !manual.avatarDataUrl) {
                    const me = UserStore.getCurrentUser();
                    if (me) return originalGetUserAvatarURL!.call(this, me, animated, size, format);
                }
                return originalGetUserAvatarURL!.call(this, t, animated, size, format);
            }
        }
        return originalGetUserAvatarURL!.call(this, user, animated, size, format);
    };

    IconUtils.getUserBannerURL = function (params: any) {
        if (isActive() && params && isCurrentUser(params.id)) {
            const manualBanner = getManualBannerDataUrl();
            if (manualBanner) return manualBanner;
            // No manual banner uploaded — fall back to the real user's own banner.
            const manual = getCachedTarget()?.manualProfile;
            if (manual && !manual.bannerDataUrl) {
                const me = UserStore.getCurrentUser() as any;
                if (me?.banner) return originalGetUserBannerURL!.call(this, { id: me.id, banner: me.banner, size: 600 });
                return originalGetUserBannerURL!.call(this, params);
            }
            const t = getTargetUser() as any;
            const targetBanner = params.banner ?? t?.banner ?? getTargetProfile()?.banner;
            if (t && targetBanner) {
                return originalGetUserBannerURL!.call(this, { ...params, id: t.id, banner: targetBanner });
            }
        }
        return originalGetUserBannerURL!.call(this, params);
    };

    UsernameUtils.getName = function (user: User) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalGetName!.call(this, t);
        }
        return originalGetName!.call(this, user);
    };

    UsernameUtils.getGlobalName = function (user: User) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalGetGlobalName!.call(this, t);
        }
        return originalGetGlobalName!.call(this, user);
    };

    UsernameUtils.getFormattedName = function (user: User, useTag?: boolean) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalGetFormattedName!.call(this, t, useTag);
        }
        return originalGetFormattedName!.call(this, user, useTag);
    };

    UsernameUtils.getUserTag = function (user: User, options?: any) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalGetUserTag!.call(this, t, options);
        }
        return originalGetUserTag!.call(this, user, options);
    };

    UsernameUtils.useName = function (user: User) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalUseName!.call(this, t);
        }
        return originalUseName!.call(this, user);
    };

    UsernameUtils.useUserTag = function (user: User, options?: any) {
        if (isActive() && user && isCurrentUser(user.id)) {
            const t = getTargetUser();
            if (t) return originalUseUserTag!.call(this, t, options);
        }
        return originalUseUserTag!.call(this, user, options);
    };

    originalExtractTimestamp = SnowflakeUtils.extractTimestamp;
    SnowflakeUtils.extractTimestamp = function (id: string) {
        if (isActive() && isCurrentUser(id)) {
            const manual = getCachedTarget()?.manualProfile;
            if (manual?.createdAt) {
                const dateStr = manual.createdAt.includes("T") ? manual.createdAt : manual.createdAt + "T12:00:00Z";
                const ts = new Date(dateStr).getTime();
                if (!isNaN(ts)) return ts;
            }
            const target = getTargetUser();
            if (target && target.id !== id) {
                return originalExtractTimestamp!.call(this, target.id);
            }
        }
        return originalExtractTimestamp!.call(this, id);
    };
}

function unpatchUtils() {
    if (!utilsPatched) return;
    if (originalGetUserAvatarURL) IconUtils.getUserAvatarURL = originalGetUserAvatarURL;
    if (originalGetUserBannerURL) IconUtils.getUserBannerURL = originalGetUserBannerURL;
    if (originalGetName) UsernameUtils.getName = originalGetName;
    if (originalGetGlobalName) UsernameUtils.getGlobalName = originalGetGlobalName;
    if (originalGetFormattedName) UsernameUtils.getFormattedName = originalGetFormattedName;
    if (originalGetUserTag) UsernameUtils.getUserTag = originalGetUserTag;
    if (originalUseName) UsernameUtils.useName = originalUseName;
    if (originalUseUserTag) UsernameUtils.useUserTag = originalUseUserTag;
    if (originalExtractTimestamp) SnowflakeUtils.extractTimestamp = originalExtractTimestamp;
    utilsPatched = false;
}

function patchPresence() {
    if (presencePatched) return;
    presencePatched = true;

    const { getStatus, getClientStatus } = PresenceStore;
    originalGetStatus = getStatus;
    originalGetClientStatus = getClientStatus;
    originalGetActivities = PresenceStore.getActivities;
    originalGetPrimaryActivity = PresenceStore.getPrimaryActivity;
    originalGetUnfilteredActivities = PresenceStore.getUnfilteredActivities;
    originalFindActivity = PresenceStore.findActivity;
    originalGetApplicationActivity = PresenceStore.getApplicationActivity;

    PresenceStore.getStatus = function (userId: string, guildId?: string | null, defaultStatus?: Parameters<typeof getStatus>[2]) {
        if (isActive() && isCurrentUser(userId)) {
            const target = getTargetUser();
            if (target) {
                const statuses = PresenceStore.getState?.()?.statuses;
                const hasCachedStatus = statuses != null && Object.prototype.hasOwnProperty.call(statuses, target.id);
                const targetStatus = getStatus.call(this, target.id, guildId, defaultStatus);
                if (hasCachedStatus || (targetStatus && targetStatus !== "offline" && targetStatus !== "unknown")) {
                    return targetStatus;
                }
            }
        }
        return getStatus.call(this, userId, guildId, defaultStatus);
    };

    PresenceStore.getClientStatus = function (userId: string) {
        if (isActive() && isCurrentUser(userId)) {
            const target = getTargetUser();
            if (target) {
                const targetClientStatus = getClientStatus.call(this, target.id);
                if (targetClientStatus && Object.keys(targetClientStatus).length > 0) {
                    return targetClientStatus;
                }
            }
        }
        return getClientStatus.call(this, userId);
    };

    PresenceStore.getActivities = function (userId: string, guildId?: string): any {
        if (isActive() && isCurrentUser(userId)) {
            if (settings.store.spoofActivities) {
                const target = getTargetUser();
                if (target) return injectFakeStatus(
                originalGetActivities!.call(this, target.id, guildId),
                originalGetActivities!.call(this, userId, guildId)
            );
            }
            return injectFakeStatus(originalGetActivities!.call(this, userId, guildId));
        }
        return originalGetActivities!.call(this, userId, guildId);
    };

    PresenceStore.getPrimaryActivity = function (userId: string, guildId?: string): any {
        if (isActive() && isCurrentUser(userId)) {
            if (settings.store.spoofActivities) {
                const target = getTargetUser();
                if (target) {
                    const primary = originalGetPrimaryActivity!.call(this, target.id, guildId);
                    return !hasManualFakeStatus() && primary == null
                        ? originalGetPrimaryActivity!.call(this, userId, guildId)
                        : primary;
                }
            }
            return originalGetPrimaryActivity!.call(this, userId, guildId);
        }
        return originalGetPrimaryActivity!.call(this, userId, guildId);
    };

    PresenceStore.getUnfilteredActivities = function (userId: string, guildId?: string): any {
        if (isActive() && isCurrentUser(userId)) {
            if (settings.store.spoofActivities) {
                const target = getTargetUser();
                if (target) return injectFakeStatus(
                originalGetUnfilteredActivities!.call(this, target.id, guildId),
                originalGetUnfilteredActivities!.call(this, userId, guildId)
            );
            }
            return injectFakeStatus(originalGetUnfilteredActivities!.call(this, userId, guildId));
        }
        return originalGetUnfilteredActivities!.call(this, userId, guildId);
    };

    PresenceStore.findActivity = function (userId: string, predicate: any, guildId?: string): any {
        if (isActive() && isCurrentUser(userId) && settings.store.spoofActivities) {
            const target = getTargetUser();
            if (target) {
                const found = originalFindActivity!.call(this, target.id, predicate, guildId);
                return !hasManualFakeStatus() && found == null
                    ? originalFindActivity!.call(this, userId, predicate, guildId)
                    : found;
            }
        }
        return originalFindActivity!.call(this, userId, predicate, guildId);
    };

    PresenceStore.getApplicationActivity = function (userId: string, applicationId: string, guildId?: string): any {
        if (isActive() && isCurrentUser(userId) && settings.store.spoofActivities) {
            const target = getTargetUser();
            if (target) return originalGetApplicationActivity!.call(this, target.id, applicationId, guildId);
        }
        return originalGetApplicationActivity!.call(this, userId, applicationId, guildId);
    };
}

function patchCustomStatus() {
    const CustomStatus = getUserSettingLazy<{ text: string; emojiId: string; emojiName: string; }>("status", "customStatus");
    if (!CustomStatus) return;
    if (customStatusGetter) return; // already patched
    customStatusGetter = CustomStatus.getSetting.bind(CustomStatus);
    customStatusHook = CustomStatus.useSetting.bind(CustomStatus);

    const buildFake = () => {
        if (!isActive()) return null;
        if (settings.store.spoofStatus === false) return null;
        const manual = getCachedTarget()?.manualProfile;
        if (!manual) return null;
        const text = manual.statusText || "";
        const emojiId = manual.statusEmojiId || "0";
        const emojiName = manual.statusEmojiName || "";
        const isCustom = !!manual.statusEmojiId;
        const emojiNameForSetting = isCustom ? emojiName : "";
        if (!text && !emojiName && !emojiId) return null;
        return { text, emojiId, emojiName: emojiNameForSetting, createdAtMs: Date.now().toString(), expiresAtMs: "0" };
    };

    CustomStatus.getSetting = () => {
        const fake = buildFake();
        if (fake) return fake;
        return customStatusGetter!();
    };

    CustomStatus.useSetting = (() => {
        const orig = customStatusHook!;
        return function () {
            settings.use(["spoofStatus", "spoofActive", "targetId", "targetMode"]);
            const realStatus = orig();
            const fake = buildFake();
            if (fake) {
                const storeValue = realStatus ?? {};
                // Return a fresh object every render so Discord's memoized components
                // actually re-render with the fake status (same-ref returns are ignored).
                return { ...storeValue, ...fake };
            }
            return realStatus;
        };
    })();
}

function unpatchCustomStatus() {
    const CustomStatus = getUserSettingLazy<{ text: string; emojiId: string; emojiName: string; }>("status", "customStatus");
    if (!CustomStatus) return;
    if (customStatusGetter) CustomStatus.getSetting = customStatusGetter;
    if (customStatusHook) CustomStatus.useSetting = customStatusHook;
    customStatusGetter = null;
    customStatusHook = null;
}
function unpatchPresence() {
    if (!presencePatched) return;
    if (originalGetStatus) PresenceStore.getStatus = originalGetStatus;
    if (originalGetClientStatus) PresenceStore.getClientStatus = originalGetClientStatus;
    if (originalGetActivities) PresenceStore.getActivities = originalGetActivities;
    if (originalGetPrimaryActivity) PresenceStore.getPrimaryActivity = originalGetPrimaryActivity;
    if (originalGetUnfilteredActivities) PresenceStore.getUnfilteredActivities = originalGetUnfilteredActivities;
    if (originalFindActivity) PresenceStore.findActivity = originalFindActivity;
    if (originalGetApplicationActivity) PresenceStore.getApplicationActivity = originalGetApplicationActivity;
    presencePatched = false;
}

interface FakeNitroData {
    level: number;
    since: Date;
    native: any;
}

function inferNitroLevel(since: Date): number {
    const now = new Date();
    let months = (now.getFullYear() - since.getFullYear()) * 12 + now.getMonth() - since.getMonth();
    if (now.getDate() < since.getDate()) months--;
    let level = 0;
    for (let i = 1; i < NITRO_LEVELS.length; i++) {
        if (months < NITRO_LEVELS[i].months) break;
        level = i;
    }
    return level;
}

function getFakeNitro(): FakeNitroData | null {
    const target = getTargetUser() as any;
    if (!target) return null;
    const profile = getTargetProfile();
    const manual = getCachedTarget()?.manualProfile;
    const premiumType = target.premiumType ?? profile?.premiumType ?? 0;
    if (premiumType < 1 || (manual && manual.nitroLevel < 0)) return null;

    const rawSince = target.premiumSince ?? profile?.premiumSince;
    const parsedSince = rawSince ? new Date(rawSince) : null;
    const hasValidSince = parsedSince && !Number.isNaN(parsedSince.getTime());
    const level = manual
        ? Math.max(0, Math.min(NITRO_LEVELS.length - 1, manual.nitroLevel))
        : hasValidSince ? inferNitroLevel(parsedSince) : 0;
    const since = hasValidSince
        ? parsedSince
        : makeDateForUser(target.id, NITRO_LEVELS[level].months);
    const native = profile?.badges?.find((b: any) => b.id === "premium" || b.id?.startsWith("premium_tenure"));
    return { level, since, native };
}

let BadgeDirectoryStore: any = null;
let originalGetDirectoryBadges: any = null;
let originalGetDirectoryBadgeById: any = null;
let directoryPatched = false;
let directoryWatchEnabled = false;

const NATIVE_DIRECTORY_IDS: Record<string, number> = {
    premium: 1,
    partner: 2,
    certified_moderator: 3,
    hypesquad: 4,
    hypesquad_house_1: 5,
    hypesquad_house_2: 6,
    hypesquad_house_3: 7,
    bug_hunter_level_1: 8,
    bug_hunter_level_2: 9,
    verified_developer: 10,
    early_supporter: 11,
    guild_booster_lvl1: 12,
    guild_booster_lvl2: 12,
    guild_booster_lvl3: 12,
    guild_booster_lvl4: 12,
    guild_booster_lvl5: 12,
    guild_booster_lvl6: 12,
    guild_booster_lvl7: 12,
    guild_booster_lvl8: 12,
    guild_booster_lvl9: 12,
    legacy_username: 13,
    quest_completed: 14,
    orb_profile_badge: 16,
    gifting: 17,
    account_age: 18,
    streaming: 19,
    game_time: 20,
    game_variety: 21,
    staff: 22,
};

function openNativeBadgeDirectory(legacyId: string, userId: string) {
    const initialBadgeId = NATIVE_DIRECTORY_IDS[legacyId];
    const user = UserStore.getUser(userId);
    openBadgeDirectoryModal({
        initialBadgeId,
        targetUserId: userId,
        targetUsername: user?.globalName ?? user?.username,
    });
}

function getNativeBase(directoryId: number, userId: string) {
    return originalGetDirectoryBadgeById?.call(BadgeDirectoryStore, directoryId, userId);
}

function getNativeTierIndex(badge: ProfileBadge, base: any): number {
    const tiers = base?.tiers ?? [];
    if (badge.id?.startsWith("guild_booster_lvl")) {
        return Math.max(0, Number(badge.id.slice("guild_booster_lvl".length)) - 1);
    }
    const index = tiers.findIndex((t: any) => t.name && badge.description?.includes(t.name));
    return index >= 0 ? index : 0;
}

function enrichNativeBadge(badge: ProfileBadge, userId: string): ProfileBadge {
    badge = { ...badge, cosmetic: true };
    const directoryId = NATIVE_DIRECTORY_IDS[badge.id];
    if (!directoryId || directoryId === 1) return { ...badge, infoLabel: badge.infoLabel ?? "" };
    const base = getNativeBase(directoryId, userId);
    const native = buildNativeDirectoryBadge(base, directoryId, getNativeTierIndex(badge, base), {
        infoLabel: badge.infoLabel ?? badge.description,
        obtainedAt: badge.obtainedAt ?? "",
    });
    return {
        ...badge,
        name: native?.name ?? badge.name ?? badge.description,
        detail: native?.description ?? badge.detail ?? badge.description,
        infoLabel: badge.infoLabel ?? badge.description ?? native?.info_label ?? "",
        iconSrc: native?.simple_icon_raster_url ?? badge.iconSrc,
        largeIconSrc: native?.complex_icon_static_url ?? badge.largeIconSrc ?? badge.iconSrc,
        rarity: native?.rarity ?? badge.rarity,
        obtainedAt: badge.obtainedAt ?? native?.obtained_at,
        onClick: badge.onClick ?? ((_, { userId: id }) => openNativeBadgeDirectory(badge.id, id)),
    };
}

function getFakeDirectoryNitro(userId: string) {
    const nitro = getFakeNitro();
    if (!nitro) return undefined;
    const base = getNativeBase(1, userId);
    return buildNitroDirectoryBadge(base, nitro.level, nitro.since);
}

function nativeBaseOrFallback(badge: ProfileBadge, directoryId: number, base: any) {
    return base ?? {
        badge_id: directoryId,
        name: badge.name ?? badge.description ?? "",
        description: badge.detail ?? badge.description ?? "",
        info_label: badge.infoLabel ?? badge.description ?? "",
        rarity: badge.rarity ?? 1,
        simple_icon_url: badge.iconSrc,
        simple_icon_raster_url: badge.iconSrc,
        complex_icon_static_url: badge.largeIconSrc ?? badge.iconSrc,
        obtained_at: badge.obtainedAt,
        is_earnable: false,
        owned: true,
        hidden: false,
        tiers: [],
    };
}

function getFakeDirectoryBadges(userId: string): any[] {
    return dynamicBadge.getBadges!({ userId, guildId: "" }).flatMap(badge => {
        const directoryId = NATIVE_DIRECTORY_IDS[badge.id];
        if (!directoryId) return [];
        if (directoryId === 1) {
            const nitro = getFakeDirectoryNitro(userId);
            return nitro ? [{ ...nitro, cosmetic: true }] : [];
        }
        const base = nativeBaseOrFallback(badge, directoryId, getNativeBase(directoryId, userId));
        const native = buildNativeDirectoryBadge(base, directoryId, getNativeTierIndex(badge, base), {
            infoLabel: badge.infoLabel ?? badge.description,
            obtainedAt: badge.obtainedAt ?? "",
        });
        return native ? [{ ...native, cosmetic: true }] : [];
    });
}

function patchBadgeDirectory(store: any) {
    if (directoryPatched || !store?.getBadges || !store?.getBadgeById) return;
    BadgeDirectoryStore = store;
    originalGetDirectoryBadges = store.getBadges;
    originalGetDirectoryBadgeById = store.getBadgeById;
    directoryPatched = true;

    store.getBadges = function (userId?: string) {
        const id = userId ?? UserStore.getCurrentUser()?.id;
        const badges = originalGetDirectoryBadges.call(this, userId);
        if (!settings.store.spoofBadges || !isActive() || !isCurrentUser(id)) return badges;
        return getFakeDirectoryBadges(id!);
    };
    store.getBadgeById = function (badgeId: number, userId?: string) {
        const id = userId ?? UserStore.getCurrentUser()?.id;
        if (settings.store.spoofBadges && isActive() && isCurrentUser(id)) {
            return getFakeDirectoryBadges(id!).find(b => b.badge_id === badgeId);
        }
        return originalGetDirectoryBadgeById.call(this, badgeId, userId);
    };
    store.emitChange?.();
}

function watchBadgeDirectory() {
    directoryWatchEnabled = true;
    waitFor(["getBadgeById", "hasCatalogFor"], store => {
        if (directoryWatchEnabled) patchBadgeDirectory(store);
    });
}

function unpatchBadgeDirectory() {
    directoryWatchEnabled = false;
    if (!directoryPatched || !BadgeDirectoryStore) return;
    BadgeDirectoryStore.getBadges = originalGetDirectoryBadges;
    BadgeDirectoryStore.getBadgeById = originalGetDirectoryBadgeById;
    BadgeDirectoryStore.emitChange?.();
    directoryPatched = false;
    BadgeDirectoryStore = null;
    originalGetDirectoryBadges = null;
    originalGetDirectoryBadgeById = null;
}

export function prioritizeFakeBadges<T extends { id?: string; key?: string; }>(badges: T[]): T[] {
    const isFake = (b: T) => b.id?.startsWith("fakeUserProfile-") || b.key?.startsWith("fakeUserProfile-");
    return [...badges.filter(b => isFake(b)), ...badges.filter(b => !isFake(b))];
}

// Redirect custom Testcord badges (managed by /badge, NOT the hardcoded admin/owner/dev/contributor
// ones — those have their own shouldShow() against fixed user-id lists, so they remain unspoofable).
let originalGetTestcordCustomBadges: any = null;
let originalGetBadges: any = null;
let originalGetDirectoryBadgesForUser: any = null;
let badgesPatched = false;

function patchBadges() {
    if (badgesPatched) return;
    badgesPatched = true;

    if (typeof BadgeAPIPlugin?.getTestCordCustomBadges === "function") {
        originalGetTestcordCustomBadges = BadgeAPIPlugin.getTestCordCustomBadges.bind(BadgeAPIPlugin);
        BadgeAPIPlugin.getTestCordCustomBadges = function (userId: string) {
            if (settings.store.spoofBadges && isActive() && isCurrentUser(userId)) {
                const target = getTargetUser();
                if (target) return originalGetTestcordCustomBadges(target.id);
            }
            return originalGetTestcordCustomBadges(userId);
        };
    }

    originalGetBadges = BadgeAPIPlugin.getBadges.bind(BadgeAPIPlugin);
    BadgeAPIPlugin.getBadges = function (profile: { userId: string; guildId: string; }) {
        const badges = originalGetBadges(profile);
        return settings.store.spoofBadges && isActive() && isCurrentUser(profile.userId)
            ? prioritizeFakeBadges(badges)
            : badges;
    };

    if (typeof BadgeAPIPlugin.getDirectoryBadges === "function") {
        originalGetDirectoryBadgesForUser = BadgeAPIPlugin.getDirectoryBadges.bind(BadgeAPIPlugin);
        BadgeAPIPlugin.getDirectoryBadges = function (userId: string) {
            const badges = originalGetDirectoryBadgesForUser(userId);
            if (!settings.store.spoofBadges || !isActive() || !isCurrentUser(userId)) return badges;
            const nativeIds = new Set(dynamicBadge.getBadges!({ userId, guildId: "" })
                .filter(b => NATIVE_DIRECTORY_IDS[b.id])
                .map(b => `vc-${userId}-${b.id}`));
            return badges.filter((b: any) => !nativeIds.has(b.badge_id));
        };
    }
}

function unpatchBadges() {
    if (!badgesPatched) return;
    if (originalGetTestcordCustomBadges) BadgeAPIPlugin.getTestCordCustomBadges = originalGetTestcordCustomBadges;
    if (originalGetBadges) BadgeAPIPlugin.getBadges = originalGetBadges;
    if (originalGetDirectoryBadgesForUser) BadgeAPIPlugin.getDirectoryBadges = originalGetDirectoryBadgesForUser;
    originalGetTestcordCustomBadges = null;
    originalGetBadges = null;
    originalGetDirectoryBadgesForUser = null;
    badgesPatched = false;
}

function notifyUpdate() {
    clearWrapCache();
    const me = originalGetCurrentUser ? originalGetCurrentUser.call(UserStore) : UserStore.getCurrentUser();
    if (!me) return;
    try {
        FluxDispatcher.dispatch({ type: "USER_UPDATE", user: me });
    } catch (e) {
        logger.warn("USER_UPDATE dispatch failed", e);
    }
}

function syncSpoofState() {
    clearWrapCache();
    notifyUpdate();
    BadgeDirectoryStore?.emitChange?.();
    UserProfileStore.emitChange?.();
}

function FakeUserProfileIcon({ className, style }: { className?: string; style?: React.CSSProperties; }) {
    const lineLength = 30;
    const lineStyle: React.CSSProperties = {
        strokeDasharray: lineLength,
        strokeDashoffset: isActive() ? lineLength : 0,
        transition: "stroke-dashoffset 0.1s ease-in-out",
    };

    return (
        <svg className={className} style={style} width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <mask id="fakeUserProfileLine">
                <rect width="100%" height="100%" fill="#ffffff" />
                <line
                    className="blackLine"
                    x1="22"
                    y1="2"
                    x2="2"
                    y2="22"
                    stroke="#000000"
                    strokeWidth="6"
                    strokeLinecap="round"
                    style={lineStyle}
                />
            </mask>

            <path mask="url(#fakeUserProfileLine)" fill={!isActive() ? "var(--status-danger)" : "currentColor"} d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.42 0-8 2.24-8 5v2h16v-2c0-2.76-3.58-5-8-5Zm5.5-3.5 2.3 2.3a1 1 0 0 1-1.42 1.42L16.08 12l-2.3 2.3a1 1 0 1 1-1.42-1.42l2.3-2.3-2.3-2.3a1 1 0 0 1 1.42-1.42l2.3 2.3 2.3-2.3a1 1 0 0 1 1.42 1.42L17.5 10.5Z" />

            <line
                x1="22"
                y1="2"
                x2="2"
                y2="22"
                stroke="var(--status-danger, currentColor)"
                strokeWidth="2"
                strokeLinecap="round"
                style={lineStyle}
            />
        </svg>
    );
}

function FakeUserProfileButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const [, force] = React.useReducer(x => x + 1, 0);
    React.useEffect(() => { return subscribe(() => force()); }, []);

    const target = getCachedTarget();
    const active = isActive();
    const manualProfile = getManualProfile();
    const hasManualProfile = settings.store.targetMode === "manual" && manualProfile.username;

    let tooltip: string | undefined;
    if (!hideTooltips) {
        if (target) {
            tooltip = active ? `Spoofing as ${target.user.username} \u2014 click to manage` : `Click to spoof as ${target.user.username}`;
        } else if (hasManualProfile) {
            tooltip = active ? `Spoofing as ${manualProfile.username} \u2014 click to manage` : `Click to spoof as ${manualProfile.username}`;
        } else {
            tooltip = "Fake User Profile";
        }
    }

    return (
        <UserAreaButton
            tooltipText={tooltip}
            icon={<FakeUserProfileIcon className={iconForeground} />}
            role="button"
            plated={nameplate != null}
            redGlow={!active}
            onClick={() => openModal(modalProps => <FakeUserProfileModal modalProps={modalProps as any} />)}
            onContextMenu={() => {
                if (!target && !restoreManualProfileIfNeeded()) {
                    openModal(modalProps => <FakeUserProfileModal modalProps={modalProps as any} />);
                    return;
                }
                setEnabled(!settings.store.spoofActive);
                force();
            }}
        />
    );
}

let cachedBadges: ProfileBadge[] | null = null;
let cachedBadgesTarget: User | null = null;
let cachedBadgesManual: any = null;

function clearBadgeCache() {
    cachedBadges = null;
    cachedBadgesTarget = null;
    cachedBadgesManual = null;
}

const dynamicBadge: ProfileBadge = {
    id: "fakeUserProfile-target",
    description: "Fake User Profile",
    position: BadgePosition.START,
    shouldShow: ({ userId }) => settings.store.spoofBadges && isActive() && isCurrentUser(userId),
    getBadges: () => {
        const target = getTargetUser();
        const manual = getCachedTarget()?.manualProfile;
        if (!target) return [];

        if (cachedBadges && cachedBadgesTarget === target && cachedBadgesManual === manual) {
            return cachedBadges;
        }

        const flags = (target as any).publicFlags ?? (target as any).flags ?? 0;
        const badges: ProfileBadge[] = [];
        const nitro = getFakeNitro();

        if (nitro) {
            const level = NITRO_LEVELS[nitro.level];
            const description = nitro.native?.description?.startsWith("Subscriber since")
                ? nitro.native.description
                : `Subscriber since ${nitro.since.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
            badges.push({
                id: "premium",
                key: "fakeUserProfile-nitro",
                name: "Nitro",
                detail: "Stay subscribed to Nitro to level up this badge.",
                description,
                iconSrc: nitro.native?.iconSrc ?? (nitro.native?.icon
                    ? `https://cdn.discordapp.com/badge-icons/${nitro.native.icon}.png`
                    : level.icon),
                largeIconSrc: level.complexIcon,
                link: nitro.native?.link ?? "https://discord.com/settings/premium",
                infoLabel: `Subscriber since ${nitro.since.getMonth() + 1}/${nitro.since.getDate()}/${String(nitro.since.getFullYear()).slice(-2)}`,
                obtainedAt: nitro.since.toISOString(),
                rarity: level.rarity as ProfileBadge["rarity"],
                position: BadgePosition.START,
            });
        }

        for (const fb of FLAG_BADGES) {
            if ((flags & fb.flag) === fb.flag) {
                badges.push({
                    id: fb.id,
                    key: `fakeUserProfile-flag-${fb.flag}`,
                    description: fb.description,
                    iconSrc: fb.image,
                    position: BadgePosition.END,
                });
            }
        }

        // Account age badge — tier follows the fake account age set in the menu
        if (manual?.showAccountAgeBadge) {
            const createdAt = (target as any).createdAt instanceof Date
                ? (target as any).createdAt
                : new Date(SnowflakeUtils.extractTimestamp(target.id));
            const years = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / (365.25 * 86_400_000)));
            const tier = pickTier(ACCOUNT_AGE_TIERS, years);
            badges.push({
                id: "account_age",
                key: "fakeUserProfile-account-age",
                description: `Account Age ${tier.name}\nSince ${createdAt.toLocaleDateString()}`,
                infoLabel: years < 1 ? "<1 year old" : `${years === 1 ? "1 year" : `${years} years`} old`,
                obtainedAt: createdAt.toISOString(),
                iconSrc: tier.icon,
                position: BadgePosition.END,
            });
        }

        // Game time badge
        const gameTimeHours = manual?.gameTimeHours ?? -1;
        if (gameTimeHours >= 0) {
            const tier = pickTier(GAME_TIME_TIERS, gameTimeHours);
            badges.push({
                id: "game_time",
                key: "fakeUserProfile-game-time",
                description: `Game Time ${tier.name}\n${Math.floor(gameTimeHours).toLocaleString()} hours played`,
                infoLabel: `${Math.floor(gameTimeHours).toLocaleString()} hours of games played`,
                iconSrc: tier.icon,
                position: BadgePosition.END,
            });
        }

        // Streaming hours badge
        const streamHours = manual?.streamHours ?? -1;
        if (streamHours >= 0) {
            const tier = pickTier(STREAMING_TIERS, streamHours);
            badges.push({
                id: "streaming",
                key: "fakeUserProfile-streaming",
                description: `Streaming ${tier.name}\n${Math.floor(streamHours).toLocaleString()} hours streamed`,
                infoLabel: `${Math.floor(streamHours).toLocaleString()} hours streamed`,
                iconSrc: tier.icon,
                position: BadgePosition.END,
            });
        }

        // Game variety badge
        const gameVarietyCount = manual?.gameVarietyCount ?? -1;
        if (gameVarietyCount >= 0) {
            const tier = pickTier(GAME_VARIETY_TIERS, gameVarietyCount);
            badges.push({
                id: "game_variety",
                key: "fakeUserProfile-game-variety",
                description: `Game Variety ${tier.name}\n${Math.floor(gameVarietyCount).toLocaleString()} games played`,
                infoLabel: `${Math.floor(gameVarietyCount).toLocaleString()} games played`,
                iconSrc: tier.icon,
                position: BadgePosition.END,
            });
        }

        // Discord displays only the highest unlocked Gifting tier.
        const gifting = [...GIFTING_BADGES].reverse().find(g => manual?.giftingBadgeIds?.includes(g.id));
        if (gifting) {
            badges.push({
                id: "gifting",
                key: `fakeUserProfile-${gifting.id}`,
                description: gifting.label,
                infoLabel: gifting.label,
                iconSrc: gifting.icon,
                position: BadgePosition.END,
            });
        }

        if (manual?.customBadgeIds?.includes("quest")) {
            badges.push({
                id: "quest_completed",
                key: "fakeUserProfile-quest",
                description: "Completed a quest",
                iconSrc: "https://cdn.discordapp.com/badge-icons/7d9ae358c8c5e118768335dbe68b4fb8.png",
                position: BadgePosition.END,
            });
        }
        if (manual?.customBadgeIds?.includes("orbs")) {
            badges.push({
                id: "orb_profile_badge",
                key: "fakeUserProfile-orbs",
                description: "Orbs — Apprentice",
                iconSrc: "https://cdn.discordapp.com/badge-icons/83d8a1eb09a8d64e59233eec5d4d5c2d.png",
                position: BadgePosition.END,
            });
        }
        if (manual?.customBadgeIds?.includes("oldname")) {
            badges.push({
                id: "legacy_username",
                key: "fakeUserProfile-oldname",
                description: manual.oldName ? `Old username: ${manual.oldName}` : "Old username",
                iconSrc: "https://cdn.discordapp.com/badge-icons/6de6d34650760ba5551a79732e98ed60.png",
                position: BadgePosition.END,
            });
        }

        // Boost badge
        const boostMonths = manual?.boostMonths ?? -1;
        if (boostMonths >= 0) {
            const BOOST_ICONS = [
                "https://cdn.discordapp.com/badge-icons/51040c70d4f20a921ad6674ff86fc95c.png",
                "https://cdn.discordapp.com/badge-icons/0e4080d1d333bc7ad29ef6528b6f2fb7.png",
                "https://cdn.discordapp.com/badge-icons/72bed924410c304dbe3d00a6e593ff59.png",
                "https://cdn.discordapp.com/badge-icons/df199d2050d3ed4ebf84d64ae83989f8.png",
                "https://cdn.discordapp.com/badge-icons/996b3e870e8a22ce519b3a50e6bdd52f.png",
                "https://cdn.discordapp.com/badge-icons/991c9f39ee33d7537d9f408c3e53141e.png",
                "https://cdn.discordapp.com/badge-icons/cb3ae83c15e970e8f3d410bc62cb8b99.png",
                "https://cdn.discordapp.com/badge-icons/7142225d31238f6387d9f09efaa02759.png",
                "https://cdn.discordapp.com/badge-icons/ec92202290b48d0879b7413d2dde3bab.png",
            ];
            if (boostMonths < BOOST_ICONS.length) {
                const BOOST_M = [1, 2, 3, 6, 9, 12, 15, 18, 24];
                const minMonths = BOOST_M[boostMonths] ?? 1;
                const maxMonths = BOOST_M[boostMonths + 1] ?? minMonths + 6;
                const boostDate = makeDateInRange(target.id, minMonths, maxMonths);
                const BOOST_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                const dateStr = `${BOOST_MONTHS[boostDate.getMonth()]} ${boostDate.getDate()}, ${boostDate.getFullYear()}`;
                badges.push({
                    id: `guild_booster_lvl${boostMonths + 1}`,
                    key: "fakeUserProfile-boost",
                    description: `Server boosting since ${dateStr}`,
                    infoLabel: `Server boosting since ${dateStr}`,
                    obtainedAt: boostDate.toISOString(),
                    iconSrc: BOOST_ICONS[boostMonths],
                    position: BadgePosition.END,
                });
            }
        }

        const selfId = UserStore.getCurrentUser()?.id ?? target.id;
        const enriched = badges.map(badge => enrichNativeBadge(badge, selfId));
        cachedBadges = enriched;
        cachedBadgesTarget = target;
        cachedBadgesManual = manual;
        return enriched;
    },
};

function buildFakeMessage(channelId: string, content: string, replyMessageReference: any) {
    const target = getCachedTarget();
    if (!target) return null;

    const u = target.user as any;
    const id = makeSnowflake();

    return {
        type: "MESSAGE_CREATE" as const,
        channelId,
        message: {
            attachments: [],
            author: {
                id: u.id,
                username: u.username,
                avatar: u.avatar,
                discriminator: u.discriminator,
                public_flags: u.publicFlags ?? u.flags ?? 0,
                premium_type: u.premiumType ?? 0,
                flags: u.flags ?? 0,
                banner: u.banner,
                accent_color: u.accentColor ?? null,
                global_name: u.globalName ?? null,
                avatar_decoration_data: settings.store.spoofAvatarDecoration && u.avatarDecorationData
                    ? { asset: u.avatarDecorationData.asset, sku_id: u.avatarDecorationData.skuId }
                    : null,
                banner_color: null,
                bot: u.bot ?? false,
            },
            channel_id: channelId,
            components: [],
            content,
            edited_timestamp: null,
            embeds: [],
            flags: 0,
            id,
            mention_everyone: false,
            mention_roles: [],
            mentions: [],
            nonce: id,
            pinned: false,
            timestamp: new Date().toISOString(),
            tts: false,
            type: replyMessageReference ? 19 : 0,
            message_reference: replyMessageReference ?? undefined,
        },
        optimistic: false,
        isPushNotification: false,
    };
}

let unsub: (() => void) | null = null;

export default definePlugin({
    id: "FakeUserProfile",
    name: "FakeUserProfile",
    description: "Click a user area button to visually spoof your client as another Discord user. Avatar, banner, badges, bio, pronouns, decorations, activities, and outgoing messages all appear as them locally.",
    tags: ["Customisation", "Privacy", "Fun"],
    authors: [TestcordDevs.x2b],
    dependencies: ["UserAreaAPI", "BadgeAPI", "MessageEventsAPI"],

    settings,
    managedStyle: styles,

    userAreaButton: {
        icon: FakeUserProfileIcon,
        render: (props: UserAreaRenderProps) => <FakeUserProfileButton {...props} />,
    },

    async start() {
        await loadData();
        addProfileBadge(dynamicBadge);
        patchStore();
        patchUtils();
        patchBadges();
        watchBadgeDirectory();
        patchPresence();
        patchCustomStatus();

        unsub = subscribe(syncSpoofState);

        const { targetId } = settings.store;
        if (restoreStoredTarget()) {
            if (settings.store.spoofActive) syncSpoofState();
            return;
        }

        if (targetId) {
            try {
                await loadTarget(targetId);
                if (settings.store.spoofActive) syncSpoofState();
            } catch (e) {
                logger.warn("Failed to restore cached target, clearing stale ID", e);
                // Old target ID is invalid (deleted account / bad ID). Clear it so we don't
                // spam the console on every restart and don't leave spoofActive on with no target.
                settings.store.targetId = "";
                settings.store.spoofActive = false;
            }
        }
    },

    stop() {
        clearWrapCache();
        unpatchPresence();
        unpatchBadges();
        unpatchBadgeDirectory();
        unpatchCustomStatus();
        unpatchUtils();
        unpatchStore();
        removeProfileBadge(dynamicBadge);
        if (unsub) { unsub(); unsub = null; }
        notifyUpdate();
    },

    flux: {
        CONNECTION_OPEN() {
            if (settings.store.spoofActive && getCachedTarget()) {
                syncSpoofState();
            }
            patchCustomStatus();
        },
    },

    patches: [
        {
            find: ",getUserTag:",
            replacement: [
                {
                    match: /(?<=function u\(e\)\{)(?=return c\(e\.global_name\))/,
                    replace: "const vcFupName=$self.getUsername(e);if(vcFupName)return vcFupName;"
                },
                {
                    match: /(?<=function I\(e,t,n\)\{)/,
                    replace: "const vcFupName=$self.getUsername(e);if(vcFupName)return vcFupName;"
                },
                {
                    match: /(?<=function A\(e\)\{)(?=if\(null!=e\))/,
                    replace: "const vcFupName=$self.getUsername(e);if(vcFupName)return vcFupName;"
                }
            ]
        },
        {
            find: "getUserAvatarURL:",
            replacement: {
                // UserPFP may already have wrapped this export.
                match: /(?<=\bgetUserAvatarURL:)[^,]+(?=,getDefaultAvatarURL:)/,
                replace: "$self.wrapAvatar($&)"
            }
        },
        {
            find: "getAvatarDecorationURL:",
            replacement: {
                match: /(?<=function \i\(\i\){)(?=[^{}]*let{avatarDecoration)/,
                replace: "const vcFupDeco=$self.getAvatarDecorationURL(arguments[0]);if(vcFupDeco)return vcFupDeco;"
            }
        },
        {
            find: "UserProfileStore",
            replacement: {
                match: /(?<=getUserProfile\(\i\){return )(.+?)(?=})/,
                replace: "$self.profileHook(arguments[0],$1)"
            }
        },
        {
            find: ":\"SHOULD_LOAD\");",
            replacement: {
                match: /\i(?:\?)?\.getPreviewBanner\(\i,\i,\i\)(?=.{0,100}"COMPLETE")/,
                replace: "($self.bannerHook(arguments[0])??($&))"
            }
        },
        {
            find: "isAvatarDecorationAnimating:",
            group: true,
            replacement: [
                {
                    match: /(?<=\.avatarDecoration,guildId:\i\}\)\),)(?<=user:(\i).+?)/,
                    replace: "vcFupAvatarDecoration=$self.useUserAvatarDecoration($1),"
                },
                {
                    match: /(?<={avatarDecoration:).{1,100}?(?=,)(?<=avatarDecorationOverride:(\i).+?)/,
                    replace: "$1??vcFupAvatarDecoration??($&)"
                },
                {
                    match: /(?<=size:\i}\),\[)/,
                    replace: "vcFupAvatarDecoration,"
                }
            ]
        },
        {
            find: "renderNameTag",
            replacement: [
                {
                    match: /(?<=\i\)\({avatarDecoration:)\i(?=,)(?<=currentUser:(\i).+?)/,
                    replace: "$self.useUserAvatarDecoration($1)??$&"
                }
            ]
        },
        ...[
            "#{intl::ayozFl::raw}",
        ].map(find => ({
            find,
            replacement: [
                {
                    match: /avatarDecoration:c,/,
                    replace: "avatarDecoration:$self.getAvatarDecorationURL({user:i,avatarDecoration:$self.useUserAvatarDecoration(i),canAnimate:!0})??c,"
                }
            ]
        })),
        {
            find: "avatarDecorationPreview",
            replacement: [
                {
                    match: /(?<=function L\(e\)\{)/,
                    replace: "$self.AvatarDecorationModalPreview=L;"
                }
            ]
        },
    ],

    getUsername(user: User) {
        if (!isActive() || !isCurrentUser(user?.id)) return undefined;
        const t = getTargetUser();
        if (!t) return undefined;
        return t.globalName || t.username;
    },

    useUserAvatarDecoration,

    set DecorationGridItem(e: any) {
        DecorationGridItem = e;
        setCapturedComponents({ DecorationGridItem, DecorationGridDecoration, AvatarDecorationModalPreview });
    },

    set DecorationGridDecoration(e: any) {
        DecorationGridDecoration = e;
        setCapturedComponents({ DecorationGridItem, DecorationGridDecoration, AvatarDecorationModalPreview });
    },

    set AvatarDecorationModalPreview(e: any) {
        AvatarDecorationModalPreview = e;
        setCapturedComponents({ DecorationGridItem, DecorationGridDecoration, AvatarDecorationModalPreview });
    },

    wrapAvatar(original: any) {
        return (user: User, animated: boolean, size: number) => {
            if (isActive() && isCurrentUser(user?.id)) {
                const manualAvatar = getManualAvatarDataUrl();
                if (manualAvatar) return manualAvatar;
                const t = getTargetUser();
                if (t) {
                    // No manual PFP — render the real user's own avatar instead of a
                    // broken CDN URL that pairs our avatar hash with the fake ID.
                    const manual = getCachedTarget()?.manualProfile;
                    if (manual && !manual.avatarDataUrl) {
                        const me = UserStore.getCurrentUser();
                        if (me) return original(me, animated, size);
                    }
                    return original(t, animated, size);
                }
            }
            return original(user, animated, size);
        };
    },

    getAvatarDecorationURL(args: { user?: User; avatarDecoration?: any; canAnimate?: boolean; }) {
        if (!settings.store.spoofAvatarDecoration || !isActive()) return undefined;
        const { user, avatarDecoration, canAnimate } = args ?? {};
        const t = getTargetUser() as any;
        const manual = getCachedTarget()?.manualProfile;
        const spoofedAsset = t?.avatarDecorationData?.asset || manual?.avatarDecoration || manual?.decorationAsset;
        if (!spoofedAsset) return undefined;
        const callerAsset: string | undefined = avatarDecoration?.asset;
        const isOurUser = user?.id != null && isCurrentUser(user.id);
        const isOurDecoration = callerAsset === spoofedAsset;
        if (!isOurUser && !isOurDecoration) return undefined;
        const skuId = t?.avatarDecorationData?.skuId || manual?.avatarDecorationSkuId;
        if (skuId && /^\d{17,20}$/.test(skuId)) {
            const format = canAnimate && spoofedAsset.startsWith("a_") ? "animated" : "static";
            return `https://cdn.discordapp.com/media/v1/collectibles-shop/${skuId}/${format}`;
        }
        const asset = canAnimate && spoofedAsset.startsWith("a_") ? spoofedAsset : spoofedAsset.replace(/^a_/, "");
        const passthrough = canAnimate && spoofedAsset.startsWith("a_") ? "" : "?passthrough=false";
        return `https://cdn.discordapp.com/avatar-decoration-presets/${asset}.png${passthrough}`;
    },

    profileHook(userId: string, original: any) {
        if (!isActive() || !isCurrentUser(userId)) return original;
        const targetProfile = getTargetProfile();
        const target = getTargetUser();
        if (!targetProfile || !target) return original;
        const manual = getCachedTarget()?.manualProfile;

        const overrides: any = {};
        if (targetProfile.bio != null) overrides.bio = targetProfile.bio;
        if (targetProfile.pronouns != null) overrides.pronouns = targetProfile.pronouns;
        if (targetProfile.themeColors) overrides.themeColors = targetProfile.themeColors;
        // Always override banner / accentColor so a target without one actually clears ours.
        overrides.banner = targetProfile.banner ?? (target as any).banner ?? null;
        overrides.accentColor = targetProfile.accentColor ?? (target as any).accentColor ?? null;
        if (settings.store.spoofProfileEffect) overrides.profileEffect = targetProfile.profileEffect ?? null;
        if (settings.store.spoofProfileFrame) overrides.profileFrame = targetProfile.profileFrame ?? null;
        if (settings.store.spoofProfileEffect && targetProfile.popoutAnimationParticleType != null) overrides.popoutAnimationParticleType = targetProfile.popoutAnimationParticleType;
        if (settings.store.spoofProfileEffect && targetProfile.profileEffectExpiresAt != null) overrides.profileEffectExpiresAt = targetProfile.profileEffectExpiresAt;
        if (targetProfile.premiumType != null) overrides.premiumType = targetProfile.premiumType;
        if (targetProfile.premiumSince != null) overrides.premiumSince = targetProfile.premiumSince;
        if (targetProfile.premiumGuildSince != null) overrides.premiumGuildSince = targetProfile.premiumGuildSince;

        // Gradient theme colors from accentColor2 in manual mode
        if (manual && overrides.accentColor != null) {
            const raw = manual.accentColor2 ? Number(manual.accentColor2) : overrides.accentColor as number;
            const c2 = Number.isFinite(raw) && raw >= 0 && raw <= 0xffffff ? raw : overrides.accentColor as number;
            const c1 = Number.isFinite(overrides.accentColor as number) ? overrides.accentColor as number : null;
            if (c1 != null) overrides.themeColors = [c1, c2 as number];
            else delete (overrides as any).themeColors;
        }
        // Sanitize any NaN accentColor that might have slipped through
        if (overrides.accentColor != null && !Number.isFinite(overrides.accentColor as number)) {
            overrides.accentColor = null;
            delete (overrides as any).themeColors;
        }
        if (Array.isArray(overrides.themeColors)) {
            overrides.themeColors = (overrides.themeColors as any[]).filter((c: any) => Number.isFinite(c) && c >= 0 && c <= 0xffffff);
            if ((overrides.themeColors as any[]).length === 0) delete (overrides as any).themeColors;
        }

        // Mirror the userProfile sub-object so the popout's display-name section reflects the target.
        const targetUserProfile = (targetProfile as any).userProfile ?? {};
        const spoofedDisplayName = targetUserProfile.displayName
            ?? targetUserProfile.display_name
            ?? (target as any).globalName
            ?? (target as any).username;
        overrides.userProfile = {
            ...(original?.userProfile ?? {}),
            ...targetUserProfile,
            displayName: spoofedDisplayName,
        };

        if (settings.store.spoofBadges) {
            overrides.badges = [];
            overrides.legacyUsername = manual?.customBadgeIds?.includes("oldname")
                ? manual.oldName || null
                : targetProfile.legacyUsername ?? null;
        }

        if (settings.store.spoofActivities) {
            if (targetProfile.connectedAccounts) overrides.connectedAccounts = targetProfile.connectedAccounts;
            if (targetProfile.legacyApplications) overrides.legacyApplications = targetProfile.legacyApplications;
            if (targetProfile.applicationRoleConnections) overrides.applicationRoleConnections = targetProfile.applicationRoleConnections;
            if (targetProfile.userProfile) {
                overrides.userProfile = {
                    ...overrides.userProfile,
                    ...targetProfile.userProfile,
                    displayName: spoofedDisplayName,
                };
            }
        }

        const merged = safeMergeUserProfile(original, overrides, userId);
        return merged;
    },

    bannerHook({ displayProfile, user }: any) {
        if (!isActive()) return undefined;
        const id = displayProfile?.userId ?? user?.id;
        if (!isCurrentUser(id)) return undefined;
        const manualBanner = getManualBannerDataUrl();
        if (manualBanner) return manualBanner;
        // Manual mode with no banner uploaded — let the real banner show through.
        if (getCachedTarget()?.manual && !getCachedTarget()?.manualProfile?.bannerDataUrl) return undefined;
        const target = getTargetUser() as any;
        if (target?.banner) {
            const animated = target.banner.startsWith("a_");
            const ext = animated ? "gif" : "png";
            return `https://cdn.discordapp.com/banners/${target.id}/${target.banner}.${ext}?size=600`;
        }
        // Spoofing as someone with no banner — return empty string so the `??` patches
        // suppress the user's real banner instead of falling through to it.
        return "";
    },

    onBeforeMessageSend(channelId, msg, options) {
        if (!isActive() || !settings.store.fakeMessages) return;
        if (settings.store.sendRealToo) return;
        const target = getCachedTarget();
        if (!target) return;

        const replyRef = options?.messageReference;
        const fake = buildFakeMessage(channelId, msg.content, replyRef);
        if (!fake) return;

        try {
            FluxDispatcher.dispatch(fake);
        } catch (e) {
            logger.error("Failed to dispatch fake message", e);
        }

        ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");

        return { cancel: true };
    },
});
