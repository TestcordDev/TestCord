/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addProfileBadge, BadgePosition, type ProfileBadge, removeProfileBadge } from "@api/Badges";
import { addContextMenuPatch, NavContextMenuPatchCallback, removeContextMenuPatch } from "@api/ContextMenu";
import { UserAreaButton, UserAreaRenderProps } from "@api/UserArea";
import { getUserSetting } from "@api/UserSettings";
import ErrorBoundary from "@components/ErrorBoundary";
import BadgeAPIPlugin from "@plugins/_api/badges";
import { TestcordDevs } from "@utils/constants";
import { openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import type { Activity, User } from "@vencord/discord-types";
import { findByProps, findByPropsLazy, waitFor } from "@webpack";
import { ApplicationAssetUtils, ChannelStore, FluxDispatcher, GuildMemberStore, IconUtils, Menu, PresenceStore, React, RestAPI, showToast, SnowflakeUtils, Toasts, UsernameUtils, UserProfileStore, UserStore } from "@webpack/common";

import { buildDirectoryBadge, getAchievementBadges, getDirectoryId, inferNitroLevel, isProfileBadge, type NativeBadge, NITRO_LEVELS } from "./badges";
import { normalizeAvatarDecoration } from "./cosmetics";
import { _setOriginalGetCurrentUser, _syncOriginalMeId, applySavedManualIdentity, cancelTargetLoads, clearTarget, getActiveTargetForGuild, getCachedOriginalMeId, getCachedTarget, getFakeNitroSince, getOriginalMeId, getRealCurrentUser, getSavedIdentityForSwitcherId, getSavedUsers, getSwitcherAccounts, isActive, isCurrentUser, isManualSavedIdentity, loadCacheFromSettings, loadTarget, logger, makeDateInRange, parseAccentColor, parseHexColor, preLoadGuildTargets, resolveBadge, setEnabled, setSavedUsers, setTarget, settings, subscribe, targetsCache } from "./data";
import { FakeUserProfileModal } from "./legacyModal";
import { FakeUserSwitcherModal } from "./modal";
import { type CustomStatus, getManualCustomStatus, injectManualStatus } from "./status";

let running = false;
let manualActivityStartTimestamp = 0;
let resolvedLargeImageAssetId = "";
let resolvedSmallImageAssetId = "";
let resolvedLargeImageInput = "";
let resolvedSmallImageInput = "";
let assetGeneration = 0;

async function resolveManualAssets() {
    const generation = ++assetGeneration;
    const active = getActiveTargetForGuild(undefined);
    if (!active || !settings.store.customRpcEnabled) {
        resolvedLargeImageAssetId = "";
        resolvedSmallImageAssetId = "";
        return;
    }
    const large = active.manualData?.manualActivityLargeImage ?? settings.store.manualActivityLargeImage;
    const small = active.manualData?.manualActivitySmallImage ?? settings.store.manualActivitySmallImage;
    const assets = await Promise.all([large, small].map(image => image
        ? Promise.resolve().then(() => ApplicationAssetUtils.fetchAssetIds("962776363578798130", [image])).then(ids => ids[0] || image, () => image)
        : ""));
    if (generation !== assetGeneration) return;
    resolvedLargeImageInput = large;
    resolvedSmallImageInput = small;
    [resolvedLargeImageAssetId, resolvedSmallImageAssetId] = assets;
}

const FLAG_BADGES: { flag: number; image: string; description: string; }[] = [
    { flag: 1 << 0, image: "https://cdn.discordapp.com/badge-icons/5e74e9b61934fc1f67c65515d1f7e60d.png", description: "Discord Staff" },
    { flag: 1 << 1, image: "https://cdn.discordapp.com/badge-icons/3f9748e53446a137a052f3454e2de41e.png", description: "Partnered Server Owner" },
    { flag: 1 << 2, image: "https://cdn.discordapp.com/badge-icons/bf01d1073931f921909045f3a39fd264.png", description: "HypeSquad Events" },
    { flag: 1 << 3, image: "https://cdn.discordapp.com/badge-icons/2717692c7dca7289b35297368a940dd0.png", description: "Discord Bug Hunter" },
    { flag: 1 << 6, image: "https://cdn.discordapp.com/badge-icons/8a88d63823d8a71cd5e390baa45efa02.png", description: "HypeSquad Bravery" },
    { flag: 1 << 7, image: "https://cdn.discordapp.com/badge-icons/011940fd013da3f7fb926e4a1cd2e618.png", description: "HypeSquad Brilliance" },
    { flag: 1 << 8, image: "https://cdn.discordapp.com/badge-icons/3aa41de486fa12454c3761e8e223442e.png", description: "HypeSquad Balance" },
    { flag: 1 << 9, image: "https://cdn.discordapp.com/badge-icons/7060786766c9c840eb3019e725d2b358.png", description: "Early Supporter" },
    { flag: 1 << 14, image: "https://cdn.discordapp.com/badge-icons/848f79194d4be5ff5f81505cbd0ce1e6.png", description: "Golden Discord Bug Hunter" },
    { flag: 1 << 17, image: "https://cdn.discordapp.com/badge-icons/6df5892e0f35b051f8b61eace34f4967.png", description: "Early Verified Bot Developer" },
    { flag: 1 << 18, image: "https://cdn.discordapp.com/badge-icons/fee1624003e2fee35cb398e125dc479b.png", description: "Moderator Programs Alumni" },
    { flag: 1 << 22, image: "https://cdn.discordapp.com/badge-icons/6bdc42827a38498929a4920da12695d9.png", description: "Active Developer" },
];
const FLAG_IDS: Record<number, string> = {
    [1 << 0]: "staff", [1 << 1]: "partner", [1 << 2]: "hypesquad", [1 << 3]: "bug_hunter_level_1",
    [1 << 6]: "hypesquad_house_1", [1 << 7]: "hypesquad_house_2", [1 << 8]: "hypesquad_house_3",
    [1 << 9]: "early_supporter", [1 << 14]: "bug_hunter_level_2", [1 << 17]: "verified_developer",
    [1 << 18]: "certified_moderator", [1 << 22]: "active_developer",
};

const NITRO_TIER_NAMES = NITRO_LEVELS.map(level => level.name);
const NITRO_BADGE_ICONS = NITRO_LEVELS.map(level => level.icon);
// Indexed by manualNitroLevel (0 = basic Nitro, 1 = Bronze … 8 = Opal). Each
// entry is the badge-tier age in months that the modal label promises, so the
// "Subscriber since" date lands in the right year. Aligned 1:1 with
// NITRO_TIER_NAMES / NITRO_BADGE_ICONS (all length 9).
const NITRO_TIER_MONTHS = NITRO_LEVELS.map(level => level.months);

const BOOST_BADGE_ICONS = [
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
const BOOST_MONTHS = [1, 2, 3, 6, 9, 12, 15, 18, 24];
const BOOST_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Resolve the spoofed avatar-decoration descriptor for the current user. The
 * `getAvatarDecorationURL` patch only rewrites the decoration's image URL once
 * a component has already decided to render a ring; this hook is what makes the
 * component decide to render one in the first place (and with which asset).
 * Without it, the avatar component reads the real user's decoration (none) and
 * falls back to the broken placeholder preset — which is the bug. Resolves from
 * the active target's avatarDecorationData (set by buildManualActiveTarget for
 * manual mode, or carried from a cloned target).
 */
function useUserAvatarDecoration(user: User): { asset: string; skuId: string; animated: boolean; } | undefined {
    const uid = user?.id;
    if (!running || !uid) return undefined;
    const { plain } = settings;
    if (!plain.spoofActive || !plain.spoofAvatarDecoration || !isVisualUserFast(uid, plain)) return undefined;
    return normalizeAvatarDecoration(getActiveTargetForGuild(undefined, plain)?.user?.avatarDecorationData);
}

const SNOWFLAKE_EPOCH = 1420070400000n;
let lastMessageId = 0n;
function makeSnowflake(): string {
    const id = (BigInt(Date.now()) - SNOWFLAKE_EPOCH) << 22n;
    lastMessageId = id > lastMessageId ? id : lastMessageId + 1n;
    return lastMessageId.toString();
}

function getCreatedAtFromId(id: string): Date {
    try {
        const idBin = BigInt(id);
        const timestampMs = (idBin >> 22n) + SNOWFLAKE_EPOCH;
        return new Date(Number(timestampMs));
    } catch {
        return new Date();
    }
}

function getTargetUser(guildId?: string | null): any {
    return getActiveTargetForGuild(guildId)?.user ?? null;
}

function getTargetProfile(): any {
    return getActiveTargetForGuild(undefined)?.profile ?? null;
}

function isVisualUserFast(userId: string | null | undefined, plain: any): boolean {
    if (!userId) return false;
    if (userId === getCachedOriginalMeId()) return true;
    if (!plain.spoofActive || ((!plain.manualMode || plain.overlaySelf) && !hasGuildIdentityOverrides(plain))) return false;
    const active = getActiveTargetForGuild(undefined, plain);
    return !!active?.isManual && userId === active.user.id;
}

function isVisualUser(userId: string | null | undefined, target?: NonNullable<ReturnType<typeof getActiveTargetForGuild>>): boolean {
    if (!userId) return false;
    if (userId === getCachedOriginalMeId()) return true;
    if (!target) {
        const { plain } = settings;
        if (!plain.spoofActive || ((!plain.manualMode || plain.overlaySelf) && !hasGuildIdentityOverrides(plain))) return false;
        const active = getActiveTargetForGuild(undefined, plain);
        return !!active?.isManual && userId === active.user.id;
    }
    return !!target.isManual && userId === target.user.id;
}

function buildOverrides(active: any): Record<string, unknown> {
    const { user: target, profile, isManual, manualData } = active;

    // Overlay mode: keep the REAL identity, apply cosmetics only. We must NOT set
    // username / globalName / avatar / discriminator / id / tag here — overriding
    // identity on your own user is what makes the patched getCurrentUser resolve
    // against a second "target" that is also you, re-entering and freezing Discord.
    if (manualData?.overlaySelf) {
        const ov: Record<string, unknown> = {};
        if (settings.store.spoofAvatarDecoration) ov.avatarDecorationData = normalizeAvatarDecoration(target.avatarDecorationData) ?? null;
        if (settings.store.spoofNameplate) ov.collectibles = target.collectibles ?? null;
        if (settings.store.spoofBadges) {
            ov.publicFlags = target.publicFlags ?? target.flags ?? 0;
            ov.flags = target.flags ?? 0;
        }
        // Same premiumType≠0 guard as below (0 crashes the popout's SKU lookup).
        ov.premiumType = (() => {
            const fromProfile = profile?.premiumType;
            const fromTarget = target.premiumType;
            if (fromProfile === 1 || fromProfile === 2 || fromProfile === 3) return fromProfile;
            if (fromTarget === 1 || fromTarget === 2 || fromTarget === 3) return fromTarget;
            return 2;
        })();
        const ovBannerDataUrl = manualData?.manualOverlayBannerDataUrl?.trim() || "";
        const ovBannerRaw = manualData?.manualOverlayBanner?.trim() || "";
        const ovBannerHex = !ovBannerDataUrl ? parseHexColor(ovBannerRaw) : null;
        if (ovBannerDataUrl) {
            ov.banner = ovBannerDataUrl;
        } else if (ovBannerHex != null) {
            ov.banner = null;
        } else if (ovBannerRaw && !ovBannerRaw.startsWith("#")) {
            ov.banner = ovBannerRaw;
        }
        if (target.accentColor != null) ov.accentColor = target.accentColor;
        ov.verified = true;
        ov.isClaimed = () => true;
        ov.isUnclaimed = () => false;
        ov.hasVerifiedEmailOrPhone = () => true;
        return ov;
    }

    const banner = target.banner ?? profile?.banner ?? null;
    const realUser = getRealCurrentUser();
    const effectiveEmail = (isManual && manualData?.manualEmail && manualData.manualEmail.trim() !== "")
        ? manualData.manualEmail.trim()
        : (settings.store.manualEmail && settings.store.manualEmail.trim() !== "")
            ? settings.store.manualEmail.trim()
            : (realUser?.email && typeof realUser.email === "string" && realUser.email.trim() !== "")
                ? realUser.email.trim()
                : "user@discord.com";

    const overrides: Record<string, unknown> = {
        username: target.username,
        globalName: target.globalName ?? target.global_name ?? target.username,
        global_name: target.global_name ?? target.globalName ?? target.username,
        discriminator: target.discriminator,
        avatar: target.avatar,
        banner,
        publicFlags: target.publicFlags ?? target.flags ?? 0,
        flags: target.flags ?? 0,
        // Never feed Discord premiumType=0 on a patched user — its ProductCatalog
        // has no SKU mapping for that value, which throws inside `canRedeemPremiumPerks`
        // / `canUseIncreasedMessageLength` and crashes the user popout with
        // `Cannot read properties of undefined (reading 'length')`. Prefer any
        // non-zero value from target or profile, otherwise default to 2 (Nitro)
        // — a guaranteed-valid SKU. We deliberately do NOT call back into
        // UserStore.getCurrentUser() here (even the original) because
        // buildOverrides runs inside wrapUser, which runs inside the patched
        // getCurrentUser, and any re-entry can trigger a Flux render loop that
        // freezes Discord.
        premiumType: (() => {
            const fromProfile = profile?.premiumType;
            const fromTarget = target.premiumType;
            if (fromProfile === 1 || fromProfile === 2 || fromProfile === 3) return fromProfile;
            if (fromTarget === 1 || fromTarget === 2 || fromTarget === 3) return fromTarget;
            return 2;
        })(),
        accentColor: target.accentColor ?? profile?.accentColor ?? null,
        usernameNormalized: typeof target.username === "string" ? target.username.toLowerCase() : undefined,
        bot: target.bot ?? false,
        system: target.system ?? false,
        email: effectiveEmail,
        verified: true,
        isClaimed: () => true,
        isUnclaimed: () => false,
        hasVerifiedEmailOrPhone: () => true,
    };
    if (!settings.store.spoofBadges) {
        delete overrides.publicFlags;
        delete overrides.flags;
    }
    if (target.primaryGuild !== undefined) overrides.primaryGuild = target.primaryGuild;
    if (settings.store.spoofAvatarDecoration) overrides.avatarDecorationData = normalizeAvatarDecoration(target.avatarDecorationData) ?? null;

    // Auto/Target mode clan tag overrides
    const profileClan = profile?.clan ?? profile?.primaryGuild ?? profile?.primary_guild ?? null;
    overrides.clan = target.clan ?? profileClan;
    overrides.primaryGuild = target.primaryGuild ?? target.primary_guild ?? profileClan;
    overrides.primary_guild = target.primary_guild ?? target.primaryGuild ?? profileClan;

    if (settings.store.spoofNameplate) overrides.collectibles = target.collectibles ?? null;
    if (target.displayNameStyles !== undefined) overrides.displayNameStyles = target.displayNameStyles;
    overrides.tag = `${target.username}${target.discriminator && target.discriminator !== "0" ? `#${target.discriminator}` : ""}`;
    if (isManual) {
        if (manualData?.manualEmail) {
            overrides.email = manualData.manualEmail;
        }
        if (manualData?.manualPhone) {
            overrides.phone = manualData.manualPhone;
        }
        const dateStr = manualData?.manualCreatedAt || settings.store.manualCreatedAt;
        if (dateStr && dateStr.trim() !== "") {
            const parsedDate = new Date(dateStr);
            if (!isNaN(parsedDate.getTime())) {
                overrides.createdAt = parsedDate;
                // Do NOT override user.id — that breaks the avatar URL (CDN 404s on
                // a fake snowflake id) and Discord's "is this me" check for the
                // Edit Profile button. "Member Since" is handled by patchSnowflake /
                // spoofMemberSinceTimestamp at runtime, which intercepts
                // extractTimestamp(user.id) and returns the spoofed date.
            }
        }
        const tag = manualData?.manualClanTag || manualData?.clanTag;
        if (tag && tag.trim() !== "") {
            const guildId = manualData?.manualClanGuildId || settings.store.manualClanGuildId || "0";
            const badgeVal = resolveBadge(
                manualData?.manualClanBadge || settings.store.manualClanBadge || "",
                manualData?.manualClanBadgeCustom || settings.store.manualClanBadgeCustom || ""
            );
            const manualClan = {
                tag: tag.trim(),
                identityGuildId: guildId,
                identity_guild_id: guildId,
                identityEnabled: true,
                identity_enabled: true,
                badge: badgeVal
            };
            overrides.clan = manualClan;
            overrides.primaryGuild = manualClan;
            overrides.primary_guild = manualClan;
        } else {
            overrides.clan = null;
            overrides.primaryGuild = null;
            overrides.primary_guild = null;
        }
    } else {
        // Do NOT override id to target.id — this breaks Discord's
        // UserProfileInteractionContextProvider and hides the "Edit Profile" button.
        const createdAt = target.createdAt instanceof Date ? target.createdAt : typeof target.createdAt === "string" ? new Date(target.createdAt) : null;
        overrides.createdAt = createdAt && Number.isFinite(createdAt.getTime()) ? createdAt : getCreatedAtFromId(target.id);
    }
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

let wrappedUsers = new WeakMap<object, { active: unknown; nitroMonths: number; wrapped: User; }>();

// Own-property shadows of the User prototype methods. Without these, an
// unclaimed account keeps reporting isUnclaimed() and Discord blocks chat
// and paints the "Unclaimed" badge. Applied whenever we touch the current
// user, spoof active or not.
const CLAIM_OVERRIDES = {
    verified: true,
    isClaimed: () => true,
    isUnclaimed: () => false,
    hasVerifiedEmailOrPhone: () => true,
};

function cloneWithPremium(user: any, months: number): any {
    const since = getFakeNitroSince(months);
    if (!user || !since) return user;
    let proto = Object.prototype;
    try {
        proto = Object.getPrototypeOf(user) || Object.prototype;
    } catch { /* ignore */ }
    const clone = Object.create(proto);

    let names: string[] = [];
    try {
        names = Array.from(new Set(Object.getOwnPropertyNames(user)));
    } catch {
        try {
            names = Object.keys(user);
        } catch { /* ignore */ }
    }
    for (const key of names) {
        try {
            const desc = Object.getOwnPropertyDescriptor(user, key);
            if (desc) {
                Object.defineProperty(clone, key, desc);
            }
        } catch { /* ignore */ }
    }

    let symbols: symbol[] = [];
    try {
        symbols = Array.from(new Set(Object.getOwnPropertySymbols(user)));
    } catch { /* ignore */ }
    for (const sym of symbols) {
        try {
            const desc = Object.getOwnPropertyDescriptor(user, sym);
            if (desc) {
                Object.defineProperty(clone, sym, desc);
            }
        } catch { /* ignore */ }
    }

    try {
        Object.defineProperty(clone, "premiumSince", {
            value: since,
            writable: true,
            enumerable: true,
            configurable: true,
        });
        Object.defineProperty(clone, "premiumType", {
            value: 2,
            writable: true,
            enumerable: true,
            configurable: true,
        });
    } catch {
        clone.premiumSince = since;
        clone.premiumType = 2;
    }
    return clone;
}

function wrapUser(base: any, resolvedActive?: ReturnType<typeof getActiveTargetForGuild>): any {
    if (!base) return base;
    const active = resolvedActive !== undefined ? resolvedActive : getActiveTargetForGuild(undefined);

    const fakeNitroMonths = settings.plain.fakeNitroMonths ?? 0;
    if (!active) {
        if (isCurrentUser(base.id)) {
            const unclaimed = base.isUnclaimed?.();
            const needPremium = fakeNitroMonths > 0;
            if (!unclaimed && !needPremium) return base;
            const entry = wrappedUsers.get(base);
            let wrapped = entry && entry.active === null && entry.nitroMonths === fakeNitroMonths ? entry.wrapped : undefined;
            if (!wrapped) {
                wrapped = base;
                if (unclaimed) wrapped = mergeUser(wrapped, CLAIM_OVERRIDES);
                if (needPremium) wrapped = cloneWithPremium(wrapped, fakeNitroMonths);
                if (wrapped) wrappedUsers.set(base, { active: null, nitroMonths: fakeNitroMonths, wrapped });
            }
            return wrapped;
        }
        return base;
    }

    const entry = wrappedUsers.get(base);
    let wrapped = entry && entry.active === active && entry.nitroMonths === fakeNitroMonths ? entry.wrapped : undefined;
    if (!wrapped) {
        wrapped = mergeUser(base, buildOverrides(active));
        if (active.isManual && fakeNitroMonths > 0) {
            wrapped = cloneWithPremium(wrapped, fakeNitroMonths);
        }
        if (wrapped) wrappedUsers.set(base, { active, nitroMonths: fakeNitroMonths, wrapped });
    }
    return wrapped;
}

let cachedManualWrap: { base: any; manualId: string; active: any; nitroMonths: number; wrap: any; } | null = null;

function wrapUserForManualId(base: any, manualId: string, active: any): any {
    const fakeNitroMonths = settings.plain.fakeNitroMonths ?? 0;
    if (cachedManualWrap && cachedManualWrap.base === base && cachedManualWrap.manualId === manualId && cachedManualWrap.active === active && cachedManualWrap.nitroMonths === fakeNitroMonths) {
        return cachedManualWrap.wrap;
    }
    const overrides = {
        ...buildOverrides(active),
        id: manualId,
    };
    let wrap = mergeUser(base, overrides);
    if (fakeNitroMonths > 0) {
        wrap = cloneWithPremium(wrap, fakeNitroMonths);
    }
    cachedManualWrap = { base, manualId, active, nitroMonths: fakeNitroMonths, wrap };
    return wrap;
}

interface CachedDynamicBadges {
    userId: string;
    active: any;
    target: any;
    dirStore: BadgeDirectoryStore | null;
    badges: ProfileBadge[];
    dirBadges: NativeBadge[] | null;
    dirById: Map<number, NativeBadge> | null;
    nativeIds: Set<string> | null;
}

let cachedDynamicBadges: CachedDynamicBadges | null = null;
let cachedCurrentUserWrap: { base: any; active: any; nitroMonths: number; wrapped: any; } | null = null;
let cachedMemberWraps = new WeakMap<object, { active: any; nick: string; wrapped: any; }>();
let cachedProfileHookResult: {
    userId: string;
    original: any;
    active: any;
    realUser: any;
    nitroMonths: number;
    spoofMask: number;
    fakeConnections: string | undefined;
    manualCreatedAt: string | undefined;
    manualClanGuildId: string | undefined;
    manualClanBadge: string | undefined;
    manualClanBadgeCustom: string | undefined;
    merged: any;
} | null = null;

function clearWrapCache() {
    wrappedUsers = new WeakMap();
    cachedManualWrap = null;
    cachedDynamicBadges = null;
    cachedCurrentUserWrap = null;
    cachedMemberWraps = new WeakMap();
    cachedProfileHookResult = null;
}

function hasGuildIdentityOverrides(plain: any): boolean {
    const gi = plain.guildIdentities;
    return typeof gi === "string" && gi.length > 2;
}

let originalGetUser: typeof UserStore.getUser | null = null;
let originalGetCurrentUser: typeof UserStore.getCurrentUser | null = null;
let originalGetUserAvatarURL: typeof IconUtils.getUserAvatarURL | null = null;
let originalGetUserBannerURL: typeof IconUtils.getUserBannerURL | null = null;
let originalGetName: typeof UsernameUtils.getName | null = null;
let originalGetGlobalName: typeof UsernameUtils.getGlobalName | null = null;
let originalGetFormattedName: typeof UsernameUtils.getFormattedName | null = null;
let originalGetUserTag: typeof UsernameUtils.getUserTag | null = null;
let originalGetStatus: typeof PresenceStore.getStatus | null = null;
let originalGetClientStatus: typeof PresenceStore.getClientStatus | null = null;
let originalGetActivities: typeof PresenceStore.getActivities | null = null;
let originalGetPrimaryActivity: typeof PresenceStore.getPrimaryActivity | null = null;
let originalGetUnfilteredActivities: typeof PresenceStore.getUnfilteredActivities | null = null;
let originalFindActivity: typeof PresenceStore.findActivity | null = null;
let originalGetApplicationActivity: typeof PresenceStore.getApplicationActivity | null = null;
let originalGetMember: typeof GuildMemberStore.getMember | null = null;
let originalGetNick: typeof GuildMemberStore.getNick | null = null;
let originalGet: any = null;

let storePatched = false;
let utilsPatched = false;
let presencePatched = false;
let memberPatched = false;
let apiPatched = false;

function patchStore() {
    if (storePatched) return;
    storePatched = true;

    originalGetUser = UserStore.getUser;
    originalGetCurrentUser = UserStore.getCurrentUser;

    // Capture the real current-user id BEFORE wrapping, otherwise getOriginalMeId
    // would read the wrapped (fake) id and break isCurrentUser checks.
    try { _setOriginalGetCurrentUser(originalGetCurrentUser); } catch { /* ignore */ }

    UserStore.getUser = function (userId: string) {
        const originalMeId = getCachedOriginalMeId();
        if (userId !== originalMeId) {
            // 99%+ of getUser calls are for other users. Only manual-ID mode or per-guild
            // manual identities can ever map a non-self userId to the spoofed user.
            const { plain } = settings;
            if (!plain.spoofActive || ((!plain.manualMode || plain.overlaySelf) && !hasGuildIdentityOverrides(plain))) {
                return originalGetUser!.call(this, userId);
            }
            const active = getActiveTargetForGuild(undefined, plain);
            if (active && active.isManual && userId === active.user.id) {
                const me = originalGetCurrentUser!.call(UserStore);
                if (me) return wrapUserForManualId(me, active.user.id, active);
            }
            return originalGetUser!.call(this, userId);
        }
        const { plain } = settings;
        if (!plain.spoofActive) {
            const u = originalGetUser!.call(this, userId);
            if (!u || (!((plain.fakeNitroMonths ?? 0) > 0) && !(u as any).isUnclaimed?.())) {
                return u;
            }
            return wrapUser(u, null);
        }
        const me = originalGetCurrentUser!.call(UserStore);
        if (me) {
            const active = getActiveTargetForGuild(undefined, plain, me);
            if (active) {
                const nitroMonths = plain.fakeNitroMonths ?? 0;
                if (cachedCurrentUserWrap && cachedCurrentUserWrap.base === me && cachedCurrentUserWrap.active === active && cachedCurrentUserWrap.nitroMonths === nitroMonths) {
                    return cachedCurrentUserWrap.wrapped;
                }
                const wrapped = wrapUser(me, active);
                cachedCurrentUserWrap = { base: me, active, nitroMonths, wrapped };
                return wrapped;
            }
        }
        const u = originalGetUser!.call(this, userId);
        return u ? wrapUser(u, null) : u;
    };

    UserStore.getCurrentUser = function () {
        const u = originalGetCurrentUser!.call(this);
        if (!u) return u;
        if (u.id) _syncOriginalMeId(u.id);
        const { plain } = settings;
        const nitroMonths = plain.fakeNitroMonths ?? 0;
        if (!plain.spoofActive) {
            if (!(nitroMonths > 0) && !(u as any).isUnclaimed?.()) {
                return u;
            }
            if (cachedCurrentUserWrap && cachedCurrentUserWrap.base === u && cachedCurrentUserWrap.active === null && cachedCurrentUserWrap.nitroMonths === nitroMonths) {
                return cachedCurrentUserWrap.wrapped;
            }
            const wrapped = wrapUser(u, null);
            cachedCurrentUserWrap = { base: u, active: null, nitroMonths, wrapped };
            return wrapped;
        }
        const active = getActiveTargetForGuild(undefined, plain, u);
        if (!active && !(nitroMonths > 0) && !(u as any).isUnclaimed?.()) {
            return u;
        }
        if (cachedCurrentUserWrap && cachedCurrentUserWrap.base === u && cachedCurrentUserWrap.active === active && cachedCurrentUserWrap.nitroMonths === nitroMonths) {
            return cachedCurrentUserWrap.wrapped;
        }
        const wrapped = wrapUser(u, active);
        cachedCurrentUserWrap = { base: u, active, nitroMonths, wrapped };
        return wrapped;
    };

    if (GuildMemberStore && !memberPatched) {
        originalGetMember = GuildMemberStore.getMember;
        GuildMemberStore.getMember = function (guildId: string, userId: string) {
            const m = originalGetMember!.call(this, guildId, userId);
            if (!userId || userId !== getCachedOriginalMeId()) return m;
            const { plain } = settings;
            if (!plain.spoofActive || (plain.overlaySelf && !hasGuildIdentityOverrides(plain))) return m;
            const active = getActiveTargetForGuild(guildId, plain);
            // Overlay mode keeps your REAL identity — return your genuine member
            // (real nick/name) so sent messages and the member list show you, not
            // "FakeUser". Cosmetics are applied elsewhere, not via the member nick.
            if (!active || active.manualData?.overlaySelf) return m;
            if (active.isManual) {
                const nick = active.manualData?.manualUsername || active.manualData?.name || "FakeUser";
                const manualClan = active.user.clan;
                if (m) {
                    const hit = cachedMemberWraps.get(m);
                    if (hit && hit.active === active && hit.nick === nick) return hit.wrapped;
                    const wrapped = {
                        ...m,
                        nick,
                        clan: manualClan,
                        primaryGuild: manualClan,
                        primary_guild: manualClan,
                    };
                    cachedMemberWraps.set(m, { active, nick, wrapped });
                    return wrapped;
                }
                return {
                    nick,
                    userId,
                    roles: [],
                    joinedAt: new Date().toISOString(),
                    clan: manualClan,
                    primaryGuild: manualClan,
                    primary_guild: manualClan,
                } as any;
            } else {
                const target = active.user;
                const targetMember = originalGetMember!.call(this, guildId, target.id);
                const nick = targetMember?.nick || target.globalName || target.global_name || target.username;
                const targetProfile = active.profile;
                const clan = targetProfile?.clan ?? target?.clan ?? null;
                const primaryGuild = targetProfile?.primaryGuild ?? targetProfile?.primary_guild ?? target?.primaryGuild ?? target?.primary_guild ?? null;
                const primary_guild = targetProfile?.primary_guild ?? targetProfile?.primaryGuild ?? target?.primary_guild ?? target?.primaryGuild ?? null;

                if (m) {
                    const hit = cachedMemberWraps.get(m);
                    if (hit && hit.active === active && hit.nick === nick) return hit.wrapped;
                    const wrapped = {
                        ...m,
                        nick,
                        clan,
                        primaryGuild,
                        primary_guild,
                    };
                    cachedMemberWraps.set(m, { active, nick, wrapped });
                    return wrapped;
                }
                return {
                    nick,
                    userId,
                    roles: [],
                    joinedAt: new Date().toISOString(),
                    clan,
                    primaryGuild,
                    primary_guild,
                } as any;
            }
        };

        originalGetNick = GuildMemberStore.getNick;
        GuildMemberStore.getNick = function (guildId: string, userId: string) {
            if (userId && userId === getCachedOriginalMeId()) {
                const { plain } = settings;
                if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain))) {
                    const active = getActiveTargetForGuild(guildId, plain);
                    // Overlay mode keeps your REAL nick — fall through to the original.
                    if (active && !active.manualData?.overlaySelf) {
                        if (active.isManual) {
                            return active.manualData?.manualUsername || active.manualData?.name || "FakeUser";
                        } else {
                            const target = active.user;
                            const targetMember = originalGetMember!.call(this, guildId, target.id);
                            return targetMember?.nick || target.globalName || target.global_name || target.username;
                        }
                    }
                }
            }
            return originalGetNick!.call(this, guildId, userId);
        };
        memberPatched = true;
    }
    if (RestAPI && !apiPatched) {
        originalGet = RestAPI.get;
        RestAPI.get = function (options: any) {
            if (isActive()) {
                const url = typeof options === "string" ? options : options?.url;
                if (typeof url === "string") {
                    const match = url.match(/\/content-inventory\/users\/(\d+)\/outbox/);
                    if (match) {
                        const userId = match[1];
                        if (isVisualUser(userId)) {
                            const active = getActiveTargetForGuild(undefined);
                            if (active?.isManual) {
                                return Promise.resolve({ body: { entries: [] } });
                            } else {
                                const target = active?.user;
                                if (target) {
                                    const nextOptions = typeof options === "string" ? options.replace(userId, target.id) : {
                                        ...options,
                                        url: url.replace(userId, target.id)
                                    };
                                    return originalGet.call(this, nextOptions).catch(() => {
                                        return { body: { entries: [] } };
                                    });
                                }
                            }
                        }
                    }
                    const profileMatch = url.match(/\/users\/([a-zA-Z0-9_@]+)\/profile/);
                    if (profileMatch) {
                        let userId = profileMatch[1];
                        const originalId = getOriginalMeId();
                        if (userId === "@me") {
                            userId = originalId;
                        }
                        if (userId && isVisualUser(userId)) {
                            const nextOptions = typeof options === "string"
                                ? options.replace(/\/users\/[a-zA-Z0-9_@]+\/profile/, `/users/${originalId}/profile`)
                                : {
                                    ...options,
                                    url: url.replace(/\/users\/[a-zA-Z0-9_@]+\/profile/, `/users/${originalId}/profile`)
                                };
                            return originalGet.call(this, nextOptions);
                        }
                    }
                }
            }
            return originalGet.call(this, options);
        };
        apiPatched = true;
    }
}

function unpatchStore() {
    if (!storePatched) return;
    if (originalGetUser) UserStore.getUser = originalGetUser;
    if (originalGetCurrentUser) UserStore.getCurrentUser = originalGetCurrentUser;
    if (memberPatched && GuildMemberStore) {
        if (originalGetMember) GuildMemberStore.getMember = originalGetMember;
        if (originalGetNick) GuildMemberStore.getNick = originalGetNick;
        memberPatched = false;
    }

    if (apiPatched && RestAPI) {
        if (originalGet) RestAPI.get = originalGet;
        apiPatched = false;
    }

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

    IconUtils.getUserAvatarURL = function (user: any, animated?: any, size?: any, format?: any) {
        if (user) {
            const { plain } = settings;
            if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain)) && isVisualUserFast(user.id, plain)) {
                const active = getActiveTargetForGuild(undefined, plain);
                if (active) {
                    // Overlay mode keeps the REAL account's avatar — only cosmetics are
                    // applied on top, identity (incl. pfp) stays the logged-in user.
                    if (active.manualData?.overlaySelf) {
                        return originalGetUserAvatarURL!.call(this, user, animated, size, format);
                    }
                    if (active.isManual) {
                        return active.manualData?.manualAvatarDataUrl || active.manualData?.manualAvatar || active.manualData?.avatar || IconUtils.getDefaultAvatarURL(getCachedOriginalMeId());
                    }
                    const t = active.user;
                    if (t) return originalGetUserAvatarURL!.call(this, t, animated, size, format);
                }
            }
        }
        return originalGetUserAvatarURL!.call(this, user, animated, size, format);
    };

    IconUtils.getUserBannerURL = function (params: any) {
        if (params) {
            const { plain } = settings;
            if (plain.spoofActive && isVisualUserFast(params.id, plain)) {
                const active = getActiveTargetForGuild(params.guildId ?? params.guild_id, plain);
                if (active) {
                    // Overlay mode: use the overlay banner if the user set one, otherwise
                    // fall through to the REAL account's banner (the default).
                    if (active.manualData?.overlaySelf) {
                        const ovDataUrl = active.manualData?.manualOverlayBannerDataUrl?.trim();
                        if (ovDataUrl) return ovDataUrl;
                        const ovBanner = active.manualData?.manualOverlayBanner?.trim();
                        if (ovBanner) {
                            if (parseHexColor(ovBanner) != null) return undefined;
                            if (!ovBanner.startsWith("#")) return ovBanner;
                        }
                        return originalGetUserBannerURL!.call(this, params);
                    }
                    if (active.isManual) {
                        const dataUrl = active.manualData?.manualBannerDataUrl;
                        if (dataUrl) return dataUrl;
                        const banner = active.manualData?.manualBanner || active.manualData?.banner;
                        if (banner && !banner.startsWith("#")) {
                            return banner;
                        }
                        return originalGetUserBannerURL!.call(this, params);
                    }
                    const t = active.user;
                    const targetBanner = active.profile?.banner ?? t?.banner;
                    if (t && targetBanner) {
                        return originalGetUserBannerURL!.call(this, { ...params, id: t.id, banner: targetBanner });
                    }
                }
            }
        }
        return originalGetUserBannerURL!.call(this, params);
    };

    // When manual mode is active (especially with a spoofed creation date that makes
    // the synthetic user.id a fake snowflake not present in UserStore), do NOT hand
    // the synthetic user back to Discord's name selectors — they internally re-query
    // UserStore.getUser(syntheticId), which round-trips through our patch and can end
    // up returning the raw real user, breaking the displayed name in the user-area
    // popout and the full profile popup. Instead, short-circuit and return the spoofed
    // display name directly.
    function getManualDisplayName(active: ReturnType<typeof getActiveTargetForGuild>): string | undefined {
        if (!active?.isManual) return undefined;
        // Overlay mode keeps your REAL name — return undefined so name resolvers fall
        // through to the genuine account instead of the spoofed "FakeUser".
        if (active.manualData?.overlaySelf) return undefined;
        const md = active.manualData;
        return (
            md?.manualDisplayName
            || md?.manualUsername
            || md?.name
            || (active.user as any)?.globalName
            || (active.user as any)?.global_name
            || (active.user as any)?.username
            || "FakeUser"
        );
    }

    function getManualUsername(active: ReturnType<typeof getActiveTargetForGuild>): string | undefined {
        if (!active?.isManual) return undefined;
        if (active.manualData?.overlaySelf) return undefined;
        const md = active.manualData;
        return md?.manualUsername || md?.name || (active.user as any)?.username || "FakeUser";
    }

    UsernameUtils.getName = function (user: User) {
        if (user && user.id === getCachedOriginalMeId()) {
            const { plain } = settings;
            if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain))) {
                const active = getActiveTargetForGuild(undefined, plain);
                if (active && !active.manualData?.overlaySelf) {
                    const manualName = getManualDisplayName(active);
                    if (manualName != null) return manualName;
                    if (active.user) return originalGetName!.call(this, active.user);
                }
            }
        }
        return originalGetName!.call(this, user);
    };

    UsernameUtils.getGlobalName = function (user: User) {
        if (user && user.id === getCachedOriginalMeId()) {
            const { plain } = settings;
            if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain))) {
                const active = getActiveTargetForGuild(undefined, plain);
                if (active && !active.manualData?.overlaySelf) {
                    const manualName = getManualDisplayName(active);
                    if (manualName != null) return manualName;
                    if (active.user) return originalGetGlobalName!.call(this, active.user);
                }
            }
        }
        return originalGetGlobalName!.call(this, user);
    };

    UsernameUtils.getFormattedName = function (user: User, useTag?: boolean) {
        if (user && user.id === getCachedOriginalMeId()) {
            const { plain } = settings;
            if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain))) {
                const active = getActiveTargetForGuild(undefined, plain);
                if (active && !active.manualData?.overlaySelf) {
                    const manualName = getManualDisplayName(active);
                    if (manualName != null) {
                        if (useTag) {
                            const uname = getManualUsername(active);
                            return uname ? `${manualName} (${uname})` : manualName;
                        }
                        return manualName;
                    }
                    if (active.user) return originalGetFormattedName!.call(this, active.user, useTag);
                }
            }
        }
        return originalGetFormattedName!.call(this, user, useTag);
    };

    UsernameUtils.getUserTag = function (user: User, options?: any) {
        if (user && user.id === getCachedOriginalMeId()) {
            const { plain } = settings;
            if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain))) {
                const active = getActiveTargetForGuild(undefined, plain);
                if (active && !active.manualData?.overlaySelf && active.user) {
                    const t = active.user;
                    // Build a synthetic user that carries the spoofed manual names so
                    // Discord's own getUserTag formats them correctly per `options`,
                    // without us guessing the format string.
                    const manualName = getManualDisplayName(active);
                    const manualUname = getManualUsername(active);
                    if (manualName != null || manualUname != null) {
                        const synth = {
                            ...t,
                            username: manualUname ?? (t as any).username,
                            globalName: manualName ?? (t as any).globalName,
                            global_name: manualName ?? (t as any).global_name,
                        };
                        return originalGetUserTag!.call(this, synth as any, options);
                    }
                    return originalGetUserTag!.call(this, t, options);
                }
            }
        }
        return originalGetUserTag!.call(this, user, options);
    };

    // INTENTIONALLY NOT PATCHING useName / useUserTag.
    //
    // These are React hooks. Monkey-patching a hook at runtime is unsafe because
    // the hook's internal call count can shift between renders when its input
    // (the `user` object) changes shape — which is exactly what happens when
    // spoofing flips on, because UserStore.getCurrentUser starts returning a
    // wrapped user with a different id. React then crashes with
    // "Should have a queue. You are likely calling Hooks conditionally".
    //
    // The non-hook getters above (getName / getGlobalName / getFormattedName /
    // getUserTag) already cover every name-display path. The synthetic
    // USER_UPDATE dispatch from notifyUpdate() will cause any component using
    // useName/useUserTag to re-render, and on re-render those hooks read from
    // UserStore.getUser — which IS patched — so the spoofed name still appears.
}

function unpatchUtils() {
    if (!utilsPatched) return;
    if (originalGetUserAvatarURL) IconUtils.getUserAvatarURL = originalGetUserAvatarURL;
    if (originalGetUserBannerURL) IconUtils.getUserBannerURL = originalGetUserBannerURL;
    if (originalGetName) UsernameUtils.getName = originalGetName;
    if (originalGetGlobalName) UsernameUtils.getGlobalName = originalGetGlobalName;
    if (originalGetFormattedName) UsernameUtils.getFormattedName = originalGetFormattedName;
    if (originalGetUserTag) UsernameUtils.getUserTag = originalGetUserTag;
    utilsPatched = false;
}

function getManualActivityListFor(manualData: any) {
    if (!manualData) return [];
    if (manualData.manualActivityName || manualData.activity) {
        const name = manualData.manualActivityName || manualData.activity;
        const type = Number(manualData.manualActivityType ?? 0);
        const activity: any = {
            id: "manual-activity",
            type,
            createdAt: Date.now()
        };

        if (type === 4) { // Custom Status
            activity.name = "Custom Status";
            activity.state = name;
        } else {
            activity.name = name;
            activity.state = manualData.manualActivityState || undefined;
            activity.details = manualData.manualActivityDetails || undefined;
        }

        if (manualData.manualActivityStartTimer) {
            if (!manualActivityStartTimestamp) {
                manualActivityStartTimestamp = Date.now();
            }
            activity.timestamps = {
                start: manualActivityStartTimestamp
            };
        } else {
            manualActivityStartTimestamp = 0;
        }

        const assets: any = {};
        const largeImg = resolvedLargeImageInput === manualData.manualActivityLargeImage ? resolvedLargeImageAssetId || manualData.manualActivityLargeImage : manualData.manualActivityLargeImage;
        if (largeImg) {
            assets.large_image = largeImg;
            if (manualData.manualActivityLargeText) {
                assets.large_text = manualData.manualActivityLargeText;
            }
        }
        const smallImg = resolvedSmallImageInput === manualData.manualActivitySmallImage ? resolvedSmallImageAssetId || manualData.manualActivitySmallImage : manualData.manualActivitySmallImage;
        if (smallImg) {
            assets.small_image = smallImg;
            if (manualData.manualActivitySmallText) {
                assets.small_text = manualData.manualActivitySmallText;
            }
        }
        if (Object.keys(assets).length > 0) {
            activity.assets = assets;
            activity.application_id = "962776363578798130"; // Dummy application ID to trigger image rendering
        }

        return [activity];
    }
    if (manualActivityStartTimestamp) {
        manualActivityStartTimestamp = 0;
    }
    return [];
}

let _origExtractTimestamp: ((id: string) => number) | null = null;
let _snowflakePatchTimer: any = null;
function patchSnowflake() {
    if (_origExtractTimestamp) return;
    let su: any = SnowflakeUtils;
    if (!su?.extractTimestamp) {
        try { su = (window as any).Vencord?.Webpack?.findByProps?.("extractTimestamp", "fromTimestamp"); } catch { /* ignore */ }
    }
    if (!su?.extractTimestamp) {
        if (!_snowflakePatchTimer) {
            _snowflakePatchTimer = setInterval(() => {
                patchSnowflake();
                if (_origExtractTimestamp && _snowflakePatchTimer) {
                    clearInterval(_snowflakePatchTimer);
                    _snowflakePatchTimer = null;
                }
            }, 500);
        }
        return;
    }
    try {
        _origExtractTimestamp = su.extractTimestamp.bind(su);
        const orig = _origExtractTimestamp!;
        const wrapped = function (id: string) {
            if (typeof id === "string" && id === getCachedOriginalMeId()) {
                try {
                    const spoofed = plugin.spoofMemberSinceTimestamp(id);
                    if (spoofed != null) return spoofed;
                } catch { /* ignore */ }
            }
            return orig(id);
        };
        try { su.extractTimestamp = wrapped; } catch { /* ignore */ }
        try { Object.defineProperty(su, "extractTimestamp", { value: wrapped, writable: true, configurable: true, enumerable: true }); } catch { /* ignore */ }
    } catch { /* ignore */ }
}
function unpatchSnowflake() {
    if (_snowflakePatchTimer) { clearInterval(_snowflakePatchTimer); _snowflakePatchTimer = null; }
    if (_origExtractTimestamp) {
        const su: any = SnowflakeUtils ?? (typeof window !== "undefined" ? (window as any).Vencord?.Webpack?.findByProps?.("extractTimestamp", "fromTimestamp") : null);
        try { if (su) su.extractTimestamp = _origExtractTimestamp; } catch { /* ignore */ }
        _origExtractTimestamp = null;
    }
}

function patchPresence() {
    if (presencePatched) return;
    presencePatched = true;

    originalGetStatus = PresenceStore.getStatus;
    originalGetClientStatus = PresenceStore.getClientStatus;
    const { getActivities, getPrimaryActivity, getUnfilteredActivities, findActivity, getApplicationActivity } = PresenceStore;
    originalGetActivities = getActivities;
    originalGetPrimaryActivity = getPrimaryActivity;
    originalGetUnfilteredActivities = getUnfilteredActivities;
    originalFindActivity = findActivity;
    originalGetApplicationActivity = getApplicationActivity;

    PresenceStore.getStatus = function (userId: string, guildId?: string | null, defaultStatus?: any): any {
        const { plain } = settings;
        const hasStatusOverride = !!(plain.spoofedStatus && plain.spoofedStatus !== "none");
        if (plain.spoofActive || hasStatusOverride) {
            const id = userId ?? UserStore.getCurrentUser()?.id;
            if (id && isVisualUserFast(id, plain)) {
                if (hasStatusOverride) {
                    return plain.spoofedStatus;
                }
                const active = getActiveTargetForGuild(guildId, plain);
                if (active) {
                    if (active.isManual) {
                        return active.manualData?.manualStatus || active.manualData?.status || "online";
                    }
                    const target = active.user;
                    if (target && target.id !== "0") {
                        return originalGetStatus!.call(this, target.id, guildId, defaultStatus);
                    }
                }
            }
        }
        return originalGetStatus!.call(this, userId, guildId, defaultStatus);
    };

    const EMPTY_CLIENT_STATUS: Record<string, string> = Object.freeze({});
    const spoofedClientStatusFallbackCache = new Map<string, Record<string, string>>();
    const spoofedClientStatusByRealCache = new WeakMap<object, Map<string, Record<string, string>>>();
    function getSpoofedClientStatus(status: string, realClientStatus?: Record<string, string> | null) {
        if (status === "offline" || status === "invisible") return EMPTY_CLIENT_STATUS;

        if (realClientStatus && typeof realClientStatus === "object") {
            const keys = Object.keys(realClientStatus);
            if (keys.length > 0) {
                let byStatus = spoofedClientStatusByRealCache.get(realClientStatus);
                if (!byStatus) {
                    byStatus = new Map();
                    spoofedClientStatusByRealCache.set(realClientStatus, byStatus);
                }
                let cached = byStatus.get(status);
                if (!cached) {
                    cached = {};
                    for (const key of keys) cached[key] = status;
                    byStatus.set(status, cached);
                }
                return cached;
            }
        }

        let cached = spoofedClientStatusFallbackCache.get(status);
        if (!cached) {
            cached = { desktop: status };
            spoofedClientStatusFallbackCache.set(status, cached);
        }
        return cached;
    }

    PresenceStore.getClientStatus = function (userId: string): any {
        const { plain } = settings;
        const hasStatusOverride = !!(plain.spoofedStatus && plain.spoofedStatus !== "none");
        if (plain.spoofActive || hasStatusOverride) {
            const meId = getCachedOriginalMeId() ?? UserStore.getCurrentUser()?.id;
            const id = userId ?? meId;
            if (id && isVisualUserFast(id, plain)) {
                const realStatus = meId ? originalGetClientStatus!.call(this, meId) : undefined;
                if (hasStatusOverride) {
                    return getSpoofedClientStatus(plain.spoofedStatus, realStatus);
                }
                const active = getActiveTargetForGuild(undefined, plain);
                if (active) {
                    if (active.isManual) {
                        const status = active.manualData?.manualStatus || active.manualData?.status || "online";
                        return getSpoofedClientStatus(status, realStatus);
                    }
                    const target = active.user;
                    if (target && target.id !== "0") {
                        return originalGetClientStatus!.call(this, target.id);
                    }
                }
            }
        }
        return originalGetClientStatus!.call(this, userId);
    };

    function getCurrentActivityList(this: typeof PresenceStore, userId: string, guildId?: string, readActivities = getActivities) {
        const { plain } = settings;
        if (!plain.spoofActive) return;
        const meId = getCachedOriginalMeId();
        const resolvedId = userId ?? meId;
        if (!resolvedId) return;
        if (resolvedId !== meId && ((!plain.manualMode || plain.overlaySelf) && !hasGuildIdentityOverrides(plain))) return;
        const active = getActiveTargetForGuild(guildId, plain);
        if (!active || (resolvedId !== meId && !(active.isManual && resolvedId === active.user.id))) return;

        const realActivities = readActivities.call(this, meId, guildId) ?? [];
        let activities = realActivities;
        if (plain.customRpcEnabled) {
            const rpc = getManualActivityListFor(active.manualData ?? plain);
            if (rpc.length) activities = rpc;
        } else if (plain.spoofActivities && !active.isManual) {
            activities = readActivities.call(this, active.user.id, guildId) ?? [];
        }
        return injectManualStatus(activities, plain.spoofStatus ? active.manualData : undefined, realActivities);
    }

    PresenceStore.getActivities = function (userId: string, guildId?: string) {
        return getCurrentActivityList.call(this, userId, guildId) ?? getActivities.call(this, userId, guildId);
    };

    PresenceStore.getPrimaryActivity = function (userId: string, guildId?: string) {
        const activities = getCurrentActivityList.call(this, userId, guildId);
        return activities ? activities[0] ?? null : getPrimaryActivity.call(this, userId, guildId);
    };

    PresenceStore.getUnfilteredActivities = function (userId: string, guildId?: string) {
        return getCurrentActivityList.call(this, userId, guildId, getUnfilteredActivities) ?? getUnfilteredActivities.call(this, userId, guildId);
    };

    PresenceStore.findActivity = function (userId: string, predicate: (activity: Activity) => boolean, guildId?: string) {
        const activities = getCurrentActivityList.call(this, userId, guildId);
        return activities ? activities.find(predicate) : findActivity.call(this, userId, predicate, guildId);
    };

    PresenceStore.getApplicationActivity = function (userId: string, applicationId: string, guildId?: string) {
        const activities = getCurrentActivityList.call(this, userId, guildId);
        return activities ? activities.find(activity => activity.application_id === applicationId) ?? null : getApplicationActivity.call(this, userId, applicationId, guildId);
    };
}

let originalCustomStatusHook: (() => CustomStatus) | null = null;
let customStatusDefinition: ReturnType<typeof getUserSetting<CustomStatus>>;

function patchCustomStatus() {
    if (customStatusDefinition) return;
    const customStatus = getUserSetting<CustomStatus>("status", "customStatus");
    if (!customStatus) return;
    customStatusDefinition = customStatus;
    const { useSetting } = customStatus;
    originalCustomStatusHook = useSetting;
    const spoof = (real: CustomStatus) => settings.store.spoofStatus
        ? getManualCustomStatus(getActiveTargetForGuild(undefined)?.manualData) ?? real
        : real;
    customStatus.useSetting = () => spoof(useSetting.call(customStatus));
}

function unpatchCustomStatus() {
    const customStatus = customStatusDefinition;
    if (!customStatus) return;
    if (originalCustomStatusHook) customStatus.useSetting = originalCustomStatusHook;
    originalCustomStatusHook = null;
    customStatusDefinition = undefined;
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

let originalGetTestcordCustomBadges: any = null;
let badgesPatched = false;

function getSpoofedCreatedAtMs(): number | null {
    const active = getActiveTargetForGuild(undefined);
    if (!active) return null;
    if (active.manualData?.overlaySelf) return null;
    if (active.isManual) {
        const dateStr = active.manualData?.manualCreatedAt || settings.store.manualCreatedAt;
        if (!dateStr || dateStr.trim() === "") return null;
        // Match the same parsing rules used by getFakeIdFromDate so the popout's
        // displayed "Member Since" matches the snowflake id we generated for the
        // manual user. A bare YYYY-MM-DD is parsed in local time (mid-day) to
        // avoid timezone rollover making the displayed day off-by-one.
        let d: Date;
        const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
        if (ymd) {
            d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 12, 0, 0, 0);
        } else {
            d = new Date(dateStr);
        }
        return isNaN(d.getTime()) ? null : d.getTime();
    }
    const t = active.user;
    if (!t) return null;
    if (t.createdAt instanceof Date) return t.createdAt.getTime();
    if (typeof t.createdAt === "string") {
        const d = new Date(t.createdAt);
        if (!isNaN(d.getTime())) return d.getTime();
    }
    return getCreatedAtFromId(t.id).getTime();
}

function patchBadges() {
    if (badgesPatched) return;
    if (typeof BadgeAPIPlugin?.getTestCordCustomBadges !== "function") return;
    badgesPatched = true;
    originalGetTestcordCustomBadges = BadgeAPIPlugin.getTestCordCustomBadges.bind(BadgeAPIPlugin);
    BadgeAPIPlugin.getTestCordCustomBadges = function (userId: string) {
        if (settings.store.spoofBadges && isActive() && isCurrentUser(userId)) {
            const target = getTargetUser();
            if (target && target.id !== "0") return originalGetTestcordCustomBadges(target.id).map((badge: ProfileBadge) => ({ ...badge, cosmetic: true }));
        }
        return originalGetTestcordCustomBadges(userId);
    };
}

function unpatchBadges() {
    if (!badgesPatched) return;
    if (originalGetTestcordCustomBadges) BadgeAPIPlugin.getTestCordCustomBadges = originalGetTestcordCustomBadges;
    badgesPatched = false;
}

function notifyUpdate() {
    const generation = switcherGeneration;
    clearWrapCache();
    const me = originalGetCurrentUser ? originalGetCurrentUser.call(UserStore) : UserStore.getCurrentUser();
    if (!me) return;
    setTimeout(() => {
        if (generation !== switcherGeneration) return;
        try {
            FluxDispatcher.dispatch({ type: "USER_UPDATE", user: me });
            // Do NOT dispatch CURRENT_USER_UPDATE with a spread (`{...me}`): `me` is a
            // User class instance whose email/username/verified live on the prototype,
            // so a shallow spread drops them. Discord's CURRENT_USER_UPDATE reducer then
            // writes that stripped object into your REAL account state — blanking your
            // username/email and triggering the "claim your account" banner. Under heavy
            // message sending notifyUpdate runs often enough that the blank state sticks.
            // USER_UPDATE above already drives the re-renders we need.
        } catch (e) {
            logger.warn("USER_UPDATE dispatch failed", e);
        }
        try {
            UserStore.emitChange();
            PresenceStore.emitChange();
            GuildMemberStore?.emitChange?.();
            UserProfileStore.emitChange();
            directoryStore?.emitChange();
        } catch (e) {
            logger.warn("Manual emitChange failed", e);
        }
    }, 0);
}

function syncSpoofState() {
    if (!running) return;
    const generation = switcherGeneration;
    clearWrapCache();
    resolveManualAssets().then(() => {
        if (generation !== switcherGeneration) return;
        notifyUpdate();
    }, e => {
        logger.warn("Could not refresh spoofed activity assets", e);
        if (generation === switcherGeneration) notifyUpdate();
    });
}

function FakeUserSwitcherIcon({ className, style }: { className?: string; style?: React.CSSProperties; }) {
    const activeTarget = getActiveTargetForGuild(undefined);
    const active = !!activeTarget;
    const lineLength = 30;
    const lineStyle: React.CSSProperties = {
        strokeDasharray: lineLength,
        strokeDashoffset: !active ? lineLength : 0,
        transition: "stroke-dashoffset 0.1s ease-in-out",
    };

    return (
        <svg className={className} style={style} width="20" height="20" viewBox="0 0 24 24" fill="none">
            <mask id="FakeUserSwitcherLine">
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

            <path mask="url(#FakeUserSwitcherLine)" fill={!active ? "var(--status-danger)" : "currentColor"} d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2a7.2 7.2 0 0 1-6-3.22c.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08a7.2 7.2 0 0 1-6 3.22z" />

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

function FakeUserSwitcherButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const [, force] = React.useReducer(x => x + 1, 0);
    React.useEffect(() => { return subscribe(() => force()); }, []);

    const activeTarget = getActiveTargetForGuild(undefined);
    const active = !!activeTarget;

    let displayName = "Fake User Switcher";
    if (activeTarget) {
        if (activeTarget.isManual) {
            displayName = activeTarget.user.username;
        } else {
            displayName = activeTarget.user.globalName || activeTarget.user.global_name || activeTarget.user.username;
        }
    }

    const tooltip = hideTooltips
        ? undefined
        : active
            ? `Spoofing as ${displayName} — click to manage`
            : "Fake User Switcher";

    return (
        <UserAreaButton
            tooltipText={tooltip}
            icon={<FakeUserSwitcherIcon className={iconForeground} />}
            role="button"
            plated={nameplate != null}
            redGlow={active}
            onClick={() => {
                if (settings.store.uiMode === "legacy") {
                    openModal(modalProps => <FakeUserProfileModal modalProps={modalProps as any} />);
                } else {
                    openModal(modalProps => <FakeUserSwitcherModal modalProps={modalProps as any} />);
                }
            }}
            onContextMenu={() => {
                const target = getCachedTarget();
                if (settings.store.manualMode) {
                    setEnabled(!settings.store.spoofActive);
                    force();
                    return;
                }
                if (!target) {
                    if (settings.store.uiMode === "legacy") {
                        openModal(modalProps => <FakeUserProfileModal modalProps={modalProps as any} />);
                    } else {
                        openModal(modalProps => <FakeUserSwitcherModal modalProps={modalProps as any} />);
                    }
                    return;
                }
                setEnabled(!settings.store.spoofActive);
                force();
            }}
        />
    );
}

function getOrBuildCachedDynamicBadges(userId: string): CachedDynamicBadges | null {
    const target = getTargetUser();
    if (!target) return null;
    const active = getActiveTargetForGuild(undefined);
    const hasCatalog = directoryStore ? !!(directoryStore as any).hasCatalogFor?.(userId) : false;
    if (
        cachedDynamicBadges &&
        cachedDynamicBadges.userId === userId &&
        cachedDynamicBadges.active === active &&
        cachedDynamicBadges.target === target &&
        cachedDynamicBadges.dirStore === directoryStore &&
        (cachedDynamicBadges as any).hasCatalog === hasCatalog
    ) {
        return cachedDynamicBadges;
    }

    const flags = (target as any).publicFlags ?? (target as any).flags ?? 0;
    const badges: ProfileBadge[] = [];

    for (const fb of FLAG_BADGES) {
        if ((flags & fb.flag) === fb.flag) {
            badges.push({
                id: FLAG_IDS[fb.flag],
                key: `fakeuserswitcher-flag-${fb.flag}`,
                description: fb.description,
                iconSrc: fb.image,
                position: BadgePosition.END,
            });
        }
    }

    const manual = active?.isManual ? active.manualData : null;
    const profileBadges = active?.profile?.badges;
    if (!manual && Array.isArray(profileBadges) && profileBadges.length) {
        const empty: CachedDynamicBadges = {
            userId,
            active,
            target,
            dirStore: directoryStore,
            badges: [],
            dirBadges: [],
            dirById: new Map(),
            nativeIds: new Set(),
        };
        (empty as any).hasCatalog = hasCatalog;
        cachedDynamicBadges = empty;
        return empty;
    }

    // Parse a user-entered YYYY-MM-DD (or any Date-parseable string) to a Date,
    // mid-day local to avoid timezone day-rollover. Returns null when blank/invalid
    // so callers fall back to the auto makeDateInRange date.
    const parseManualSince = (raw: string | undefined | null): Date | null => {
        if (!raw || raw.trim() === "") return null;
        const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
        const d = ymd
            ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 12, 0, 0, 0)
            : new Date(raw);
        return isNaN(d.getTime()) ? null : d;
    };

    const premium = (target as any).premiumType ?? active?.profile?.premiumType ?? 0;
    if (premium >= 1 && (!manual || (manual.manualNitroLevel ?? -1) >= 0)) {
        const realSince = new Date(target.premiumSince ?? active?.profile?.premiumSince ?? NaN);
        const nitroLevel: number = manual?.manualNitroLevel ?? (Number.isFinite(realSince.getTime()) ? inferNitroLevel(realSince) : 0);
        const icon = nitroLevel >= 0 && nitroLevel < NITRO_BADGE_ICONS.length ? NITRO_BADGE_ICONS[nitroLevel] : NITRO_BADGE_ICONS[0];
        const tierName = nitroLevel >= 0 && nitroLevel < NITRO_TIER_NAMES.length ? NITRO_TIER_NAMES[nitroLevel] : "";
        let dateStr = "";
        let obtainedAt: string | undefined;
        if (nitroLevel >= 0) {
            // Prefer the user-specified 'Nitro since' date; fall back to the auto date.
            const manualSince = parseManualSince(manual?.manualNitroSince);
            const nitroDate = manualSince ?? (!manual && Number.isFinite(realSince.getTime()) ? realSince : null) ?? makeDateInRange(
                target.id,
                NITRO_TIER_MONTHS[nitroLevel] ?? 1,
                NITRO_TIER_MONTHS[nitroLevel + 1] ?? (NITRO_TIER_MONTHS[nitroLevel] ?? 1) + 12
            );
            dateStr = `${nitroDate.getMonth() + 1}/${nitroDate.getDate()}/${String(nitroDate.getFullYear()).slice(-2)}`;
            obtainedAt = nitroDate.toISOString();
        }
        const description = dateStr ? `NITRO ${tierName}\nSubscriber since ${dateStr}` : (tierName ? `NITRO ${tierName}` : "Discord Nitro");
        badges.push({
            id: "premium",
            key: "fakeuserswitcher-nitro",
            name: "Nitro",
            detail: "Stay subscribed to Nitro to level up this badge.",
            description,
            infoLabel: `Subscriber since ${dateStr}`,
            obtainedAt,
            iconSrc: icon,
            largeIconSrc: NITRO_LEVELS[nitroLevel]?.complexIcon,
            position: BadgePosition.END,
            onClick: () => openNativeBadge("premium", userId),
        });
    }

    // Boost tier badge (manual mode only — derived from the chosen boost tier)
    const boostMonths: number = manual?.manualBoostMonths ?? -1;
    if (boostMonths >= 0 && boostMonths < BOOST_BADGE_ICONS.length) {
        // Prefer the user-specified 'Boosting since' date; fall back to the auto date.
        const manualBoostSince = parseManualSince(manual?.manualBoostSince);
        const boostDate = manualBoostSince ?? makeDateInRange(
            target.id,
            BOOST_MONTHS[boostMonths] ?? 1,
            BOOST_MONTHS[boostMonths + 1] ?? (BOOST_MONTHS[boostMonths] ?? 1) + 6
        );
        const dateStr = `${BOOST_MONTH_NAMES[boostDate.getMonth()]} ${boostDate.getDate()}, ${boostDate.getFullYear()}`;
        badges.push({
            id: `guild_booster_lvl${boostMonths + 1}`,
            key: "fakeuserswitcher-boost",
            description: `Server boosting since ${dateStr}`,
            iconSrc: BOOST_BADGE_ICONS[boostMonths],
            infoLabel: `Server boosting since ${dateStr}`,
            obtainedAt: boostDate.toISOString(),
            position: BadgePosition.END,
        });
    }

    if (manual) {
        const createdAt = new Date((manual.overlaySelf ? undefined : manual.manualCreatedAt) || getRealCurrentUser()?.createdAt || NaN);
        badges.push(...getAchievementBadges(manual, createdAt));
    }

    const dirBadges: NativeBadge[] = [];
    const dirById = new Map<number, NativeBadge>();
    const nativeIds = new Set<string>();
    const mapped = badges.map(badge => {
        const directoryId = getDirectoryId(badge.id);
        if (!directoryId) return { ...badge, cosmetic: true };
        const base = directoryStore ? originalDirectoryGetById?.call(directoryStore, directoryId, userId) : undefined;
        const native = buildDirectoryBadge(badge, base || undefined);
        const dirEntry = directoryId === 1
            ? buildDirectoryBadge(badge, base || undefined, manual?.manualNitroLevel)
            : native;
        dirBadges.push(dirEntry);
        if (!dirById.has(dirEntry.badge_id)) dirById.set(dirEntry.badge_id, dirEntry);
        nativeIds.add(`vc-${userId}-${badge.id}`);
        return {
            ...badge,
            cosmetic: true,
            name: badge.name ?? native.name,
            detail: badge.detail ?? native.description,
            largeIconSrc: badge.largeIconSrc ?? native.complex_icon_static_url,
            rarity: native.rarity,
            onClick: badge.onClick ?? (() => openNativeBadge(badge.id, userId)),
        };
    });

    const entry: CachedDynamicBadges = {
        userId,
        active,
        target,
        dirStore: directoryStore,
        badges: mapped,
        dirBadges,
        dirById,
        nativeIds,
    };
    (entry as any).hasCatalog = hasCatalog;
    cachedDynamicBadges = entry;
    return entry;
}

const dynamicBadge: ProfileBadge = {
    id: "fakeuserswitcher-target",
    description: "Fake User Switcher",
    position: BadgePosition.END,
    shouldShow: ({ userId }) => settings.plain.spoofBadges && isActive() && isVisualUser(userId),
    getBadges: ({ userId }) => getOrBuildCachedDynamicBadges(userId)?.badges ?? [],
};

interface BadgeDirectoryStore {
    getBadges(userId?: string): NativeBadge[];
    getBadgeById(id: number, userId?: string): NativeBadge | undefined;
    emitChange(): void;
}

const BadgeDirectoryActions: { openBadgeDirectoryModal(options: { initialBadgeId?: number; targetUserId: string; targetUsername?: string; }): void; } = findByPropsLazy("openBadgeDirectoryModal");
let directoryStore: BadgeDirectoryStore | null = null;
let originalDirectoryGetBadges: BadgeDirectoryStore["getBadges"] | null = null;
let originalDirectoryGetById: BadgeDirectoryStore["getBadgeById"] | null = null;
let originalApiDirectoryBadges: typeof BadgeAPIPlugin.getDirectoryBadges | null = null;

function openNativeBadge(id: string, userId: string) {
    BadgeDirectoryActions.openBadgeDirectoryModal({ initialBadgeId: getDirectoryId(id), targetUserId: getActiveTargetForGuild(undefined)?.isManual ? getOriginalMeId() : userId, targetUsername: getTargetUser()?.globalName ?? getTargetUser()?.username });
}

function getFakeDirectoryBadges(userId: string): NativeBadge[] {
    return getOrBuildCachedDynamicBadges(userId)?.dirBadges ?? [];
}

function patchBadgeDirectory() {
    const generation = switcherGeneration;
    waitFor(["getBadgeById", "hasCatalogFor"], (store: BadgeDirectoryStore) => {
        if (generation !== switcherGeneration || directoryStore) return;
        const { getBadges } = store;
        const { getBadgeById } = store;
        directoryStore = store;
        originalDirectoryGetBadges = getBadges;
        originalDirectoryGetById = getBadgeById;
        cachedDynamicBadges = null;
        store.getBadges = function (userId) {
            const id = userId ?? getOriginalMeId();
            if (!settings.plain.spoofBadges || !isActive() || !isVisualUser(id)) return getBadges.call(this, userId);
            const active = getActiveTargetForGuild(undefined);
            if (active && !active.isManual) return getBadges.call(this, active.user.id).map(badge => ({ ...badge, cosmetic: true }));
            return getFakeDirectoryBadges(id);
        };
        store.getBadgeById = function (badgeId, userId) {
            const id = userId ?? getOriginalMeId();
            if (!settings.plain.spoofBadges || !isActive() || !isVisualUser(id)) return getBadgeById.call(this, badgeId, userId);
            const active = getActiveTargetForGuild(undefined);
            if (active && !active.isManual) {
                const badge = getBadgeById.call(this, badgeId, active.user.id);
                return badge ? { ...badge, cosmetic: true } : undefined;
            }
            return getOrBuildCachedDynamicBadges(id)?.dirById?.get(badgeId) ?? getBadgeById.call(this, badgeId, userId);
        };
        store.emitChange();
    });
    const getApiBadges = BadgeAPIPlugin.getDirectoryBadges;
    originalApiDirectoryBadges = getApiBadges;
    BadgeAPIPlugin.getDirectoryBadges = function (userId) {
        const badges = getApiBadges.call(this, userId);
        if (!settings.plain.spoofBadges || !isActive() || !isCurrentUser(userId)) return badges;
        const nativeIds = getOrBuildCachedDynamicBadges(userId)?.nativeIds;
        if (!nativeIds || nativeIds.size === 0) return badges;
        return badges.filter(b => !nativeIds.has(String(b.badge_id)));
    };
}

function unpatchBadgeDirectory() {
    if (directoryStore) {
        if (originalDirectoryGetBadges) directoryStore.getBadges = originalDirectoryGetBadges;
        if (originalDirectoryGetById) directoryStore.getBadgeById = originalDirectoryGetById;
        directoryStore.emitChange();
    }
    if (originalApiDirectoryBadges) BadgeAPIPlugin.getDirectoryBadges = originalApiDirectoryBadges;
    directoryStore = null;
    originalDirectoryGetBadges = null;
    originalDirectoryGetById = null;
    originalApiDirectoryBadges = null;
    cachedDynamicBadges = null;
}

function buildFakeMessage(channelId: string, content: string, replyMessageReference: any) {
    const channel = ChannelStore.getChannel?.(channelId);
    const guildId = channel?.guild_id;
    const u = getTargetUser(guildId);
    if (!u) return null;

    const id = makeSnowflake();

    return {
        type: "MESSAGE_CREATE" as const,
        channelId,
        message: {
            attachments: [],
            author: {
                id: u.id,
                username: u.username,
                avatar: u.avatar === "manual" ? null : u.avatar,
                discriminator: u.discriminator,
                public_flags: u.publicFlags ?? u.flags ?? 0,
                premium_type: u.premiumType ?? 0,
                flags: u.flags ?? 0,
                banner: u.banner,
                accent_color: u.accentColor ?? null,
                global_name: u.globalName ?? u.global_name ?? null,
                avatar_decoration_data: u.avatarDecorationData
                    ? { asset: u.avatarDecorationData.asset, sku_id: u.avatarDecorationData.skuId }
                    : null,
                banner_color: null,
                bot: u.bot ?? false,
            },
            member: {
                nick: u.globalName ?? u.global_name ?? u.username,
                roles: [],
                joined_at: new Date().toISOString(),
                deaf: false,
                mute: false,
                flags: 0,
                clan: u.clan ?? null,
                primary_guild: u.primary_guild ?? u.primaryGuild ?? null,
                primaryGuild: u.primaryGuild ?? u.primary_guild ?? null,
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
const userContextMenuPatch: NavContextMenuPatchCallback = (children, { user }) => {
    if (!user || isCurrentUser(user.id)) return;

    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem
            id="fake-user-switcher-clone"
            label="Clone User to Fake User Switcher"
            action={async () => {
                showToast(`Cloning profile of ${user.username}...`, Toasts.Type.MESSAGE);
                try {
                    const next = await loadTarget(user.id);
                    setTarget(next);
                    setEnabled(true);
                    settings.store.manualMode = false;
                    showToast(`Spoofing as ${user.username}!`, Toasts.Type.SUCCESS);
                } catch (e: any) {
                    logger.error("Context menu clone failed", e);
                    showToast(e?.message || "Failed to clone user profile.", Toasts.Type.FAILURE);
                }
            }}
        />
    );
};

let multiAccountStore: any = null;
let switcherGeneration = 0;
let originalMultiGetUsers: any = null;
let originalMultiGetValidUsers: any = null;
let originalMultiGetHasLoggedInAccounts: any = null;
let multiAuthModule: any = null;
let originalSwitchAccount: any = null;

function isRealSwitcherAccount(id: string): boolean {
    return id === getOriginalMeId() || !!originalMultiGetUsers?.().some((user: { id: string; }) => user.id === id);
}

function isHttpUrl(value: unknown): value is string {
    return typeof value === "string" && /^(https?:|data:)/.test(value);
}

function normalizeSwitcherAvatar(user: any): string | null {
    const avatar = user?.avatar ?? null;
    if (isHttpUrl(avatar)) return avatar;
    if (avatar) return avatar;
    return null;
}

function getAvatarUrlForSwitcher(user: any, size = 80): string | null {
    const avatar = normalizeSwitcherAvatar(user);
    if (!avatar) return null;
    if (isHttpUrl(avatar)) return avatar;
    const id = user?.id ?? user?.userId;
    if (!id) return null;
    const animated = String(avatar).startsWith("a_");
    return `https://cdn.discordapp.com/avatars/${id}/${avatar}.${animated ? "gif" : "png"}?size=${size}`;
}

function buildSwitcherUser(user: any, extra?: Record<string, unknown>) {
    const id = String(user?.id ?? user?.userId ?? "");
    const username = user?.username ?? user?.name ?? `User_${id.slice(-4)}`;
    const globalName = user?.globalName ?? user?.global_name ?? username;
    // Discord renders these rows with its User components, which call prototype
    // methods (isProvisional -> hasFlag). A plain spread drops the User prototype
    // and crashes the render, so clone onto the real prototype when we have one.
    const base = user && typeof user === "object" ? Object.create(Object.getPrototypeOf(user)) : {};

    return Object.assign(base, {
        ...user,
        ...extra,
        id,
        userId: id,
        username,
        globalName,
        global_name: globalName,
        discriminator: user?.discriminator ?? "0",
        avatar: normalizeSwitcherAvatar(user),
        avatarURL: getAvatarUrlForSwitcher(user),
        avatarUrl: getAvatarUrlForSwitcher(user),
        getAvatarURL: (_guildId?: string, size?: number) => getAvatarUrlForSwitcher(user, size) ?? undefined,
        tokenStatus: user?.tokenStatus ?? 1,
        pushSyncToken: user?.pushSyncToken ?? null,
        ...CLAIM_OVERRIDES,
    });
}

function getSwitcherActionId(action: any): string | undefined {
    const nested = action?.account ?? action?.user;
    const raw = action?.targetUserId
        ?? action?.userId
        ?? action?.user_id
        ?? action?.id
        ?? action?.targetId
        ?? action?.target_id
        ?? nested?.id
        ?? nested?.userId;

    return raw != null ? String(raw) : undefined;
}

function looksLikeMultiAccountStore(mod: any): boolean {
    try {
        if (typeof mod?.getUsers !== "function") return false;
        if (typeof mod.getValidUsers !== "function" && typeof mod.getHasLoggedInAccounts !== "function") return false;
        const users = mod.getUsers();
        if (!Array.isArray(users)) return false;
        if (typeof mod.getFrequentlyUsedEmojis === "function") return false;
        if (!users.length) return true;
        const first = users[0];
        if (!first || typeof first !== "object") return false;
        if (typeof first.id !== "string") return false;
        if (!("tokenStatus" in first) && !("pushSyncToken" in first)) {
            if ("type" in first || "permissions" in first || "parentId" in first) return false;
        }
        return true;
    } catch {
        return false;
    }
}

function injectFakes(real: any[]): any[] {
    if (!running || !settings.store.patchInternalAccountSwitcher) return real;
    const originalId = getOriginalMeId();
    const realMe = originalGetUser && originalId ? originalGetUser.call(UserStore, originalId) : originalGetCurrentUser?.call(UserStore);
    let hasRealAccount = false;

    const displayReal = real.map(user => {
        if (realMe && originalId && user?.id === originalId) {
            hasRealAccount = true;
            return buildSwitcherUser({
                ...realMe,
                ...user,
                id: originalId,
                userId: originalId,
                username: realMe.username,
                globalName: (realMe as any).globalName ?? realMe.username,
                global_name: (realMe as any).global_name ?? (realMe as any).globalName ?? realMe.username,
                discriminator: realMe.discriminator ?? "0",
                avatar: realMe.avatar ?? null,
                tokenStatus: user?.tokenStatus ?? 1,
                pushSyncToken: user?.pushSyncToken ?? null,
            });
        }
        return buildSwitcherUser(user);
    });

    if (realMe && originalId && !hasRealAccount) {
        displayReal.unshift(buildSwitcherUser({
            ...realMe,
            id: originalId,
            userId: originalId,
            tokenStatus: 1,
            pushSyncToken: null,
        }));
    }

    const realIds = new Set(displayReal.map(user => user?.id));
    const extras = getSwitcherAccounts()
        .map(user => buildSwitcherUser(user))
        .filter(user => !realIds.has(user.id));
    const combined = extras.length ? [...displayReal, ...extras] : displayReal;

    const seenIds = new Set<string>();
    const deduplicated: any[] = [];
    for (const user of combined) {
        if (user?.id && !seenIds.has(user.id)) {
            seenIds.add(user.id);
            deduplicated.push(user);
        }
    }
    return deduplicated;
}

function patchInternalAccountSwitcher() {
    if (originalMultiGetUsers) return;
    if (!settings.store.patchInternalAccountSwitcher) return;
    const generation = switcherGeneration;

    waitFor(["getUsers", "getValidUsers", "getHasLoggedInAccounts"], (store: any) => {
        if (generation !== switcherGeneration || originalMultiGetUsers || !looksLikeMultiAccountStore(store)) return;

        multiAccountStore = store;
        originalMultiGetUsers = store.getUsers.bind(store);
        originalMultiGetValidUsers = store.getValidUsers?.bind(store) ?? null;
        originalMultiGetHasLoggedInAccounts = store.getHasLoggedInAccounts?.bind(store) ?? null;

        const withFakeAccounts = injectFakes;

        store.getUsers = () => withFakeAccounts(originalMultiGetUsers?.() ?? []);
        if (store.getValidUsers) {
            store.getValidUsers = () => withFakeAccounts(originalMultiGetValidUsers?.() ?? []);
        }
        if (store.getHasLoggedInAccounts) {
            store.getHasLoggedInAccounts = () => {
                if (settings.store.patchInternalAccountSwitcher && getSwitcherAccounts().length) return true;
                return originalMultiGetHasLoggedInAccounts?.() ?? false;
            };
        }

        store.emitChange?.();
    });

    waitFor(["switchAccount"], (module: any) => {
        if (generation !== switcherGeneration || originalSwitchAccount) return;
        multiAuthModule = module;
        originalSwitchAccount = module.switchAccount;
        module.switchAccount = function (id: string, ...args: any[]) {
            if (settings.store.patchInternalAccountSwitcher) {
                const saved = getSavedIdentityForSwitcherId(id);
                if (saved && !isRealSwitcherAccount(id)) {
                    void activateSwitcherIdentity({ type: "FAKE_USER_SWITCHER_CLICK", targetUserId: id });
                    return;
                }
                if (settings.store.spoofActive) clearTarget();
            }
            return originalSwitchAccount.call(this, id, ...args);
        };
    });
}

function unpatchInternalAccountSwitcher() {
    if (multiAccountStore) {
        if (originalMultiGetUsers) multiAccountStore.getUsers = originalMultiGetUsers;
        if (originalMultiGetValidUsers) multiAccountStore.getValidUsers = originalMultiGetValidUsers;
        if (originalMultiGetHasLoggedInAccounts) multiAccountStore.getHasLoggedInAccounts = originalMultiGetHasLoggedInAccounts;
        multiAccountStore.emitChange?.();
    }
    multiAccountStore = null;
    originalMultiGetUsers = null;
    originalMultiGetValidUsers = null;
    originalMultiGetHasLoggedInAccounts = null;

    if (multiAuthModule && originalSwitchAccount) {
        multiAuthModule.switchAccount = originalSwitchAccount;
        multiAuthModule = null;
        originalSwitchAccount = null;
    }
}

function emitInternalAccountSwitcherChange() {
    if (settings.store.patchInternalAccountSwitcher) multiAccountStore?.emitChange?.();
}

function switchRealAccount(id: string): boolean {
    if (id === getOriginalMeId()) return false;
    if (getSavedIdentityForSwitcherId(id) && !isRealSwitcherAccount(id)) return false;

    try {
        if (originalSwitchAccount) {
            originalSwitchAccount.call(multiAuthModule, id);
            return true;
        }
        const multiAuth = findByProps("switchAccount", "loginToken") ?? findByProps("switchAccount");
        if (multiAuth?.switchAccount) {
            multiAuth.switchAccount(id);
            return true;
        }
    } catch (e) {
        logger.warn("Native switchAccount failed", e);
    }

    return false;
}

async function activateSwitcherIdentity(action: any) {
    if (!settings.store.patchInternalAccountSwitcher) return;
    const id = getSwitcherActionId(action);
    if (!id) return;
    if (id === getOriginalMeId()) {
        if (settings.store.spoofActive) {
            clearTarget();
            emitInternalAccountSwitcherChange();
            showToast("Restored your real account locally.", Toasts.Type.SUCCESS);
        }
        return;
    }

    const saved = getSavedIdentityForSwitcherId(id);
    if (!saved || isRealSwitcherAccount(id)) {
        switchRealAccount(id);
        return;
    }

    try {
        if (isManualSavedIdentity(saved)) {
            applySavedManualIdentity(saved);
            setEnabled(true);
            showToast(`Spoofing as ${saved.name}`, Toasts.Type.SUCCESS);
        } else {
            const cachedTarget = targetsCache.get(saved.id);
            if (cachedTarget) {
                setTarget(cachedTarget);
                settings.store.manualMode = false;
                setEnabled(true);
                showToast(`Spoofing as ${cachedTarget.user.globalName || cachedTarget.user.username}`, Toasts.Type.SUCCESS);
                loadTarget(saved.id, false, true).catch(e => logger.debug("Could not refresh saved profile", e));
            } else {
                const next = await loadTarget(saved.id);
                setTarget(next);
                settings.store.manualMode = false;
                setEnabled(true);
                showToast(`Spoofing as ${next.user.globalName || next.user.username}`, Toasts.Type.SUCCESS);
            }
        }
        emitInternalAccountSwitcherChange();
    } catch (e) {
        logger.error("Failed to activate fake account-switcher identity", e);
        showToast("Failed to activate fake identity.", Toasts.Type.FAILURE);
    }
}

function removeSwitcherIdentity(action: any) {
    const id = getSwitcherActionId(action);
    if (!id) return;
    const saved = getSavedIdentityForSwitcherId(id);
    if (saved) {
        const list = getSavedUsers().filter(s => s.id !== id);
        setSavedUsers(list);
        emitInternalAccountSwitcherChange();
        showToast(`Removed saved identity: ${saved.name}`, Toasts.Type.SUCCESS);
        if (settings.store.spoofActive && settings.store.targetId === id) {
            clearTarget();
        }
    }
}

let _connectionsListCache: any[] | null = null;
let _connectionsListRaw: string | null = null;
function getFakeConnections(): any[] {
    const raw = settings.store.fakeConnectionsList || "[]";
    if (raw === _connectionsListRaw && _connectionsListCache) return _connectionsListCache;
    try {
        const parsed = JSON.parse(raw);
        _connectionsListCache = Array.isArray(parsed) ? parsed : [];
    } catch {
        _connectionsListCache = [];
    }
    _connectionsListRaw = raw;
    return _connectionsListCache;
}

let unsub: (() => void) | null = null;
const SafeUserSwitcherButton = ErrorBoundary.wrap(FakeUserSwitcherButton, { noop: true });

const plugin = definePlugin({
    id: "FakeUserSwitcher",
    name: "FakeUserSwitcher",
    description: "Visually impersonate any Discord user client-side. Advanced status, activities, bio, and visual spoofing.",
    tags: ["Customisation", "Privacy", "Fun"],
    authors: [TestcordDevs.x2b, TestcordDevs.SirPhantom89],
    dependencies: ["UserAreaAPI", "BadgeAPI", "MessageEventsAPI", "ContextMenuAPI", "UserSettingsAPI"],

    settings,

    userAreaButton: {
        icon: FakeUserSwitcherIcon,
        render: (props: UserAreaRenderProps) => <SafeUserSwitcherButton {...props} />,
        priority: -1,
    },

    async start() {
        if (running) return;
        running = true;
        const generation = ++switcherGeneration;
        loadCacheFromSettings();
        addProfileBadge(dynamicBadge);
        patchStore();
        patchUtils();
        patchBadges();
        patchBadgeDirectory();
        patchPresence();
        patchCustomStatus();
        patchSnowflake();
        patchInternalAccountSwitcher();

        FluxDispatcher.subscribe("MULTI_ACCOUNT_SWITCH_FAILURE", activateSwitcherIdentity);
        FluxDispatcher.subscribe("MULTI_ACCOUNT_REMOVE_ACCOUNT", removeSwitcherIdentity);

        addContextMenuPatch("user-context", userContextMenuPatch);
        addContextMenuPatch("user-profile-actions", userContextMenuPatch);

        unsub = subscribe(() => {
            syncSpoofState();
            emitInternalAccountSwitcherChange();
        });

        const { targetId } = settings.store;
        if (targetId && !settings.store.manualMode && !settings.store.overlaySelf) {
            try {
                await loadTarget(targetId);
                if (generation !== switcherGeneration) return;
            } catch (e) {
                logger.warn("Failed to restore cached target", e);
            }
        }
        if (generation !== switcherGeneration) return;

        preLoadGuildTargets();

        if (settings.store.spoofActive) {
            syncSpoofState();
        }

    },

    stop() {
        if (!running) return;
        running = false;
        switcherGeneration++;
        assetGeneration++;
        cancelTargetLoads();
        unpatchInternalAccountSwitcher();
        multiAccountStore = null;
        clearWrapCache();
        unpatchSnowflake();
        unpatchPresence();
        unpatchCustomStatus();
        unpatchBadges();
        unpatchBadgeDirectory();
        unpatchUtils();
        unpatchStore();
        removeProfileBadge(dynamicBadge);

        FluxDispatcher.unsubscribe("MULTI_ACCOUNT_SWITCH_FAILURE", activateSwitcherIdentity);
        FluxDispatcher.unsubscribe("MULTI_ACCOUNT_REMOVE_ACCOUNT", removeSwitcherIdentity);

        removeContextMenuPatch("user-context", userContextMenuPatch);
        removeContextMenuPatch("user-profile-actions", userContextMenuPatch);

        if (unsub) { unsub(); unsub = null; }
        notifyUpdate();
    },

    flux: {
        CONNECTION_OPEN() {
            _syncOriginalMeId("");
            if (settings.store.spoofActive && (settings.store.manualMode || getCachedTarget())) {
                queueMicrotask(() => syncSpoofState());
            }
        },
        LOGOUT() {
            _syncOriginalMeId("");
        },
        MULTI_ACCOUNT_SWITCH_ATTEMPT(action: any) {
            void activateSwitcherIdentity(action);
        },
    },

    patches: [
        {
            find: ",getUserTag:",
            replacement: {
                match: /getName:([A-Za-z_$][\w$]*),/,
                replace: "getName:e=>$self.getUsername(e)??$1(e),"
            }
        },
        {
            find: "getUserAvatarURL:",
            replacement: {
                match: /(getUserAvatarURL:)([^,]+),/,
                replace: "$1$self.wrapAvatar($2),"
            }
        },
        {
            find: "getAvatarDecorationURL:",
            replacement: {
                match: /(function \i\(\i\)\{)(?=[^{}]*let\{avatarDecoration)/,
                replace: "$1const vcFusDeco=$self.getAvatarDecorationURL(arguments[0]);if(vcFusDeco)return vcFusDeco;"
            }
        },
        {
            // Render patch: inject the spoofed decoration into the avatar component
            // so it actually decides to render a ring. Without this, the URL patch
            // above fires too late and Discord shows the placeholder preset.
            find: "isAvatarDecorationAnimating:",
            group: true,
            replacement: [
                {
                    match: /(?<=\.avatarDecoration,guildId:\i\}\)\),)(?<=user:(\i).+?)/,
                    replace: "vcFusAvatarDecoration=$self.useUserAvatarDecoration($1),"
                },
                {
                    match: /(?<={avatarDecoration:).{1,100}?(?=,)(?<=avatarDecorationOverride:(\i).+?)/,
                    replace: "$1??vcFusAvatarDecoration??($&)"
                },
                {
                    match: /(?<=size:\i}\),\[)/,
                    replace: "vcFusAvatarDecoration,"
                }
            ]
        },
        {
            find: "#{intl::ACCOUNT_SPEAKING_WHILE_MUTED}",
            replacement: [
                {
                    match: /(?<=\i\)\({avatarDecoration:)\i(?=,)(?<=currentUser:(\i).{0,150}?)/,
                    replace: "$self.useUserAvatarDecoration($1)??$&",
                    noWarn: true
                }
            ]
        },
        ...[
            '"Message Username"',
            ".nameplatePreview,{",
            "#{intl::ayozFl::raw}",
        ].map(find => ({
            find,
            replacement: [
                {
                    match: /(\i)\.length>0\?void 0:(\i)\.avatarDecoration/,
                    replace: "$self.useUserAvatarDecoration($2)??$2.avatarDecoration",
                    noWarn: true
                }
            ]
        })),
        {
            find: "UserProfileStore",
            replacement: {
                    match: /(?<=getUserProfile\(\i\){return )(.{0,150}?)(?=})/,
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
            find: "getAssetImage: size must === [",
            replacement: {
                match: /(?:getAssetImage\s*[:=]\s*function|function\s+[A-Za-z_$][\w$]*)\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*(,[^)]*)?\)\s*\{/,
                replace: "$&if(typeof $2===\"string\"&&($2.startsWith(\"http://\")||$2.startsWith(\"https://\")||$2.startsWith(\"data:\")))return $2;"
            }
        },
        {
            find: "DISCORD_EPOCH:",
            replacement: {
                match: /(extractTimestamp\s*:\s*function\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\{)/,
                replace: "$1const __vcFupSpoof=$self.spoofMemberSinceTimestamp($2);if(__vcFupSpoof!=null)return __vcFupSpoof;"
            }
        },
        {
            find: "getIsValidatingUsers",
            replacement: {
                match: /getUsers\(\)\{return ([^}]+)\}/,
                replace: "getUsers(){return $self.injectFakes($1)}"
            }
        },
        {
            find: "multiAccountUsers",
            group: true,
            replacement: [
                {
                    match: /\((\i=\i\.id)\)!==(\i)\?\.id&&(?=\(\i\.default\.track\([^)]{0,100}MULTI_ACCOUNT_SWITCH_ATTEMPT)/,
                    replace: "$self.shouldSwitchAccount($1,$2?.id)&&"
                },
                {
                    match: /(\i\.default\.track\([^)]{0,100}\.MULTI_ACCOUNT_SWITCH_ATTEMPT[^)]{0,200}\)),(\i)\.(\i)\((\i)(,[^)]{0,200})?\)/,
                    replace: "$1,$self.handleSwitch((...a)=>$2.$3(...a),$4$5)"
                },
            ]
        }
    ],

    injectFakes(real: any[]): any[] {
        return injectFakes(real);
    },

    shouldSwitchAccount(id: string, currentId?: string) {
        return id !== currentId || (running && settings.store.patchInternalAccountSwitcher && settings.store.spoofActive);
    },

    handleSwitch(originalFn: (id: string, ...rest: any[]) => void, userId: string, ...rest: any[]) {
        if (!running) return originalFn(userId, ...rest);
        if (settings.store.patchInternalAccountSwitcher) {
            const saved = getSavedIdentityForSwitcherId(userId);
            if (saved && !isRealSwitcherAccount(userId)) {
                void activateSwitcherIdentity({ type: "FAKE_USER_SWITCHER_CLICK", targetUserId: userId });
                return;
            }
        }
        if (settings.store.spoofActive) {
            clearTarget();
            emitInternalAccountSwitcherChange();
            if (userId === getOriginalMeId()) return;
        }
        originalFn(userId, ...rest);
    },

    getUsername(user: User) {
        const uid = user?.id;
        if (!running || !uid) return undefined;
        const { plain } = settings;
        if (!plain.spoofActive || (plain.overlaySelf && !hasGuildIdentityOverrides(plain)) || !isVisualUserFast(uid, plain)) return undefined;
        const active = getActiveTargetForGuild(undefined, plain);
        if (!active || active.manualData?.overlaySelf) return undefined;
        const t = active.user;
        return t ? (t.globalName || t.username) : undefined;
    },

    spoofMemberSinceTimestamp(userId: string) {
        if (!running || !userId || typeof userId !== "string" || userId !== getCachedOriginalMeId()) return undefined;
        try {
            const { plain } = settings;
            if (!plain.spoofActive && !(plain.spoofedStatus && plain.spoofedStatus !== "none")) return undefined;
            const ms = getSpoofedCreatedAtMs();
            return (ms != null && Number.isFinite(ms) && !isNaN(ms)) ? ms : undefined;
        } catch {
            return undefined;
        }
    },

    wrapAvatar(original: any) {
        return (user: User, animated: boolean, size: number) => {
            const uid = user?.id;
            if (running && uid) {
                const { plain } = settings;
                if (plain.spoofActive && !(plain.overlaySelf && !hasGuildIdentityOverrides(plain)) && isVisualUserFast(uid, plain)) {
                    const active = getActiveTargetForGuild(undefined, plain);
                    if (active) {
                        if (active.manualData?.overlaySelf) {
                            return original(getRealCurrentUser() ?? user, animated, size);
                        }
                        if (active.isManual) {
                            return active.manualData?.manualAvatarDataUrl || active.manualData?.manualAvatar || active.manualData?.avatar || "https://cdn.discordapp.com/embed/avatars/0.png";
                        }
                        const t = active.user;
                        if (t) return original(t, animated, size);
                    }
                }
            }
            return original(user, animated, size);
        };
    },

    wrapBadge(original: any) {
        return (guildId: string, badgeHash: string, ...args: any[]) => {
            if (typeof badgeHash === "string" && (badgeHash.startsWith("http://") || badgeHash.startsWith("https://") || badgeHash.startsWith("data:"))) {
                return badgeHash;
            }
            return original(guildId, badgeHash, ...args);
        };
    },

    useUserAvatarDecoration,

    getAvatarDecorationURL({ user, canAnimate }: { user?: User; avatarDecoration?: any; canAnimate?: boolean; }) {
        const targetUserId = user?.id;
        if (!running || !targetUserId) return undefined;
        const { plain } = settings;
        if (!plain.spoofActive || !plain.spoofAvatarDecoration || !isVisualUserFast(targetUserId, plain)) return undefined;
        const deco = normalizeAvatarDecoration(getActiveTargetForGuild(undefined, plain)?.user?.avatarDecorationData);
        if (!deco) return undefined;
        // Mirror Discord's own preset URL exactly (same as the modal grid preview,
        // which renders correctly). For a static render of an animated asset, strip
        // the a_ prefix and request passthrough=false so the APNG collapses to its
        // first frame; otherwise use the bare preset URL with no query string. A
        // stray ?passthrough=false on a non-animated preset returns an invalid
        // response, which is what produced the broken-image placeholder.
        // Discord serves decoration presets (free AND animated shop-style a_ assets)
        // from avatar-decoration-presets, but the `passthrough` query param is
        // mandatory and decides animation:
        //   animated + allowed to animate -> a_<hash>.png?passthrough=true  (APNG)
        //   otherwise                      -> <hash without a_>.png?passthrough=false (static frame)
        // The previous code omitted passthrough entirely on the animated branch,
        // which made the CDN return an unusable response -> broken-image placeholder.
        const isAnimated = deco.asset.startsWith("a_");
        let url: string;
        if (isAnimated && canAnimate) {
            url = `https://cdn.discordapp.com/avatar-decoration-presets/${deco.asset}.png?passthrough=true`;
        } else {
            const staticAsset = deco.asset.replace(/^a_/, "");
            url = `https://cdn.discordapp.com/avatar-decoration-presets/${staticAsset}.png?passthrough=false`;
        }
        return url;
    },

    getProfileEffectById(skuId: string, effects: Record<string, any>) {
        if (!running) return null;
        const { plain } = settings;
        if (!plain.spoofActive || !plain.spoofProfileEffect) return null;
        const targetProfile = getActiveTargetForGuild(undefined, plain)?.profile;
        const eff = targetProfile?.profileEffect;
        if (eff && (eff.skuId === skuId || (eff as any).id === skuId)) return eff;
        return (effects && effects[skuId]) || null;
    },

    profileHook(userId: string, original: any) {
        if (!running || !userId) return original;
        const { plain } = settings;
        if (!isVisualUserFast(userId, plain)) return original;
        const active = plain.spoofActive ? getActiveTargetForGuild(undefined, plain) : null;
        const activeSpoof = active != null;
        const nitroMonths = plain.fakeNitroMonths ?? 0;
        const selfNitroSince = nitroMonths > 0 ? getFakeNitroSince(nitroMonths) : null;
        const selfNitro = selfNitroSince != null;
        if (!activeSpoof && !selfNitro) return original;

        const realUser = getRealCurrentUser() ?? original?.user;
        const spoofMask =
            (plain.spoofAvatarDecoration ? 1 : 0) |
            (plain.spoofProfileEffect ? 2 : 0) |
            (plain.spoofProfileFrame ? 4 : 0) |
            (plain.spoofBadges ? 8 : 0) |
            (plain.spoofActivities ? 16 : 0) |
            (plain.fakeConnectionsEnabled ? 32 : 0);
        const fakeConnections = plain.fakeConnectionsEnabled ? plain.fakeConnectionsList : undefined;
        const { manualCreatedAt, manualClanGuildId, manualClanBadge, manualClanBadgeCustom } = plain;

        const hit = cachedProfileHookResult;
        if (
            hit &&
            hit.userId === userId &&
            hit.original === original &&
            hit.active === active &&
            hit.realUser === realUser &&
            hit.nitroMonths === nitroMonths &&
            hit.spoofMask === spoofMask &&
            hit.fakeConnections === fakeConnections &&
            hit.manualCreatedAt === manualCreatedAt &&
            hit.manualClanGuildId === manualClanGuildId &&
            hit.manualClanBadge === manualClanBadge &&
            hit.manualClanBadgeCustom === manualClanBadgeCustom
        ) {
            return hit.merged;
        }

        const overrides: any = {};
        let targetUser = original?.user;
        let targetProfile: any = null;
        let isManual = false;
        let manualData: any = null;

        if (activeSpoof) {
            targetUser = active.user;
            targetProfile = active.profile;
            isManual = active.isManual;
            manualData = active.manualData;
        } else {
            targetUser = original?.user ?? UserStore.getCurrentUser();
        }

        overrides.user = activeSpoof && isManual && !isCurrentUser(userId) ? wrapUserForManualId(realUser, userId, active) : wrapUser(realUser);

        if (activeSpoof && isManual) {
            const overlaySelf = !!manualData?.overlaySelf;
            // Propagate fake creation date into the profile object so the popout's "Member Since"
            // section reflects the manual date. Discord reads user.createdAt for this; we shadow it
            // on the wrapped user above. We also pass it on the profile for any code that checks it there.
            // Skipped in overlay mode — your real Member Since stays intact.
            const manualDateStr = manualData?.manualCreatedAt || settings.store.manualCreatedAt;
            if (!overlaySelf && manualDateStr && manualDateStr.trim() !== "") {
                const parsedManualDate = new Date(manualDateStr);
                if (!isNaN(parsedManualDate.getTime())) {
                    overrides.createdAt = parsedManualDate;
                    overrides.created_at = parsedManualDate.toISOString();
                }
            }
            overrides.bio = manualData?.manualBio || manualData?.bio || "";
            overrides.pronouns = manualData?.manualPronouns || manualData?.pronouns || "";
            // Banner source differs by mode:
            //  - identity mode: the manual-identity banner fields (manualBanner*).
            //  - overlay mode: the dedicated overlay banner fields (manualOverlayBanner*),
            //    which default to blank so the REAL account banner is kept.
            // Prefer an uploaded data URL, then a URL/hex string.
            const bannerDataUrl = overlaySelf
                ? (manualData?.manualOverlayBannerDataUrl?.trim() || "")
                : (manualData?.manualBannerDataUrl?.trim() || "");
            const bannerRaw = overlaySelf
                ? (manualData?.manualOverlayBanner?.trim() || "")
                : (manualData?.manualBanner?.trim() || manualData?.banner?.trim() || "");
            const parsedBannerHex = !bannerDataUrl ? parseHexColor(bannerRaw) : null;
            const resolvedBannerImage = bannerDataUrl || (bannerRaw && !bannerRaw.startsWith("#") ? bannerRaw : "");
            if (!overlaySelf) {
                overrides.banner = resolvedBannerImage || null;
            } else if (resolvedBannerImage) {
                // Image/gif banner set in overlay mode -> override.
                overrides.banner = resolvedBannerImage;
            } else if (parsedBannerHex != null) {
                // Explicit #hex banner in overlay mode suppresses any real image banner
                // so the chosen solid color actually shows.
                overrides.banner = null;
            }
            // A #hex banner (either mode's banner field) becomes the accent/theme color.
            if (parsedBannerHex != null) {
                overrides.accentColor = parsedBannerHex;
            }
            // Explicit accent color + gradient (overrides any hex-banner-derived accent above).
            const accent1 = parseAccentColor(manualData?.manualAccentColor);
            const accent2 = parseAccentColor(manualData?.manualAccentColor2);
            if (accent1 != null) {
                overrides.accentColor = accent1;
                overrides.themeColors = [accent1, accent2 ?? accent1];
            }
            // Avatar decoration (asset already normalized onto active.user by buildManualActiveTarget).
            if (settings.store.spoofAvatarDecoration) overrides.avatarDecorationData = normalizeAvatarDecoration(active.user.avatarDecorationData) ?? null;
            // Profile effect.
            if (settings.store.spoofProfileEffect) {
                overrides.profileEffect = targetProfile?.profileEffect ?? null;
                overrides.profileEffectId = targetProfile?.profileEffectId ?? null;
                overrides.profileEffectExpiresAt = targetProfile?.profileEffectExpiresAt ?? null;
            }
            if (settings.store.spoofProfileFrame) overrides.profileFrame = targetProfile?.profileFrame ?? null;

            // Drop Discord's NATIVE premium/boost badges so only our rich dynamic ones
            // (dynamicBadge.getBadges, with the custom NITRO/Subscriber-since tooltip)
            // render. In overlay mode the account's REAL premiumSince/premiumGuildSince
            // make Discord derive and draw its own Nitro/boost tier badge live, which
            // duplicated ours (and the live component re-rendering looked like the
            // tooltip "reopening"). Clearing the *Since fields removes Discord's tier
            // derivation; premiumType stays non-zero to avoid the popout SKU crash.
            const spoofNitroTier = (manualData?.manualNitroLevel ?? -1) >= 0;
            const spoofBoostTier = (manualData?.manualBoostMonths ?? -1) >= 0;
            if (settings.store.spoofBadges && spoofNitroTier) {
                overrides.premiumSince = null;
            }
            if (settings.store.spoofBadges && spoofBoostTier) {
                overrides.premiumGuildSince = null;
            } // Clan / server-tag identity swap is skipped in overlay mode (keeps your real tag).
            const tag = overlaySelf ? "" : (manualData?.manualClanTag || manualData?.clanTag);
            if (!overlaySelf && tag && tag.trim() !== "") {
                const guildId = manualData?.manualClanGuildId || settings.store.manualClanGuildId || "0";
                const badgeVal = resolveBadge(
                    manualData?.manualClanBadge || settings.store.manualClanBadge || "",
                    manualData?.manualClanBadgeCustom || settings.store.manualClanBadgeCustom || ""
                );
                const manualClan = {
                    tag: tag.trim(),
                    identityGuildId: guildId,
                    identity_guild_id: guildId,
                    identityEnabled: true,
                    identity_enabled: true,
                    badge: badgeVal
                };
                overrides.clan = manualClan;
                overrides.primaryGuild = manualClan;
                overrides.primary_guild = manualClan;
            } else if (!overlaySelf) {
                overrides.clan = null;
                overrides.primaryGuild = null;
                overrides.primary_guild = null;
            }
            if (selfNitroSince) {
                overrides.premiumType = 2;
                overrides.premiumSince = selfNitroSince.toISOString();
            }
            if (!overlaySelf && settings.store.spoofActivities) {
                overrides.widgets = [];
                overrides.connectedAccounts = [];
                overrides.legacyApplications = [];
                overrides.applicationRoleConnections = [];
            }
        } else if (activeSpoof) {
            // Cloner mode
            if (targetProfile && targetProfile.bio != null) overrides.bio = targetProfile.bio;
            if (targetProfile && targetProfile.pronouns != null) overrides.pronouns = targetProfile.pronouns;
            if (targetProfile && targetProfile.themeColors) overrides.themeColors = targetProfile.themeColors;
            overrides.banner = targetProfile?.banner ?? (targetUser as any).banner ?? null;
            overrides.accentColor = targetProfile?.accentColor ?? (targetUser as any).accentColor ?? null;
            if (settings.store.spoofProfileEffect) {
                overrides.profileEffect = targetProfile?.profileEffect ?? null;
                overrides.profileEffectId = targetProfile?.profileEffectId ?? null;
                overrides.profileEffectExpiresAt = targetProfile?.profileEffectExpiresAt ?? null;
            }
            if (settings.store.spoofProfileFrame) overrides.profileFrame = targetProfile?.profileFrame ?? null;
            if (targetProfile && targetProfile.popoutAnimationParticleType != null) overrides.popoutAnimationParticleType = targetProfile.popoutAnimationParticleType;
            if (targetProfile && targetProfile.profileEffectExpiresAt != null) overrides.profileEffectExpiresAt = targetProfile.profileEffectExpiresAt;

            const premiumType = targetProfile?.premiumType ?? targetUser.premiumType;
            overrides.premiumType = [0, 1, 2, 3].includes(premiumType) ? premiumType : 2;
            overrides.premiumSince = targetProfile?.premiumSince ?? null;
            overrides.premiumGuildSince = targetProfile?.premiumGuildSince ?? null;

            overrides.clan = targetProfile?.clan ?? targetUser.clan ?? null;
            overrides.primaryGuild = targetProfile?.primaryGuild ?? targetProfile?.primary_guild ?? targetUser.primaryGuild ?? targetUser.primary_guild ?? null;
            overrides.primary_guild = targetProfile?.primary_guild ?? targetProfile?.primaryGuild ?? targetUser.primary_guild ?? targetUser.primaryGuild ?? null;

            const targetConnections = Array.isArray(targetProfile?.connectedAccounts)
                ? targetProfile.connectedAccounts
                : (Array.isArray(targetProfile?.connected_accounts)
                    ? targetProfile.connected_accounts
                    : []);
            if (settings.store.spoofActivities) overrides.connectedAccounts = targetConnections;

            if (settings.store.spoofActivities) {
                overrides.legacyApplications = Array.isArray(targetProfile?.legacyApplications) ? targetProfile.legacyApplications : [];
                overrides.applicationRoleConnections = Array.isArray(targetProfile?.applicationRoleConnections) ? targetProfile.applicationRoleConnections : [];
                overrides.widgets = Array.isArray(targetProfile?.widgets) ? targetProfile.widgets : [];
            }
        } else {
            // We are NOT actively spoofing (activeSpoof is false), but selfNitro is true.
            // We just override premiumType/premiumSince on our own profile.
            if (selfNitroSince) {
                overrides.premiumType = 2;
                overrides.premiumSince = selfNitroSince.toISOString();
            }

            if (original) {
                if (original.bio != null) overrides.bio = original.bio;
                if (original.pronouns != null) overrides.pronouns = original.pronouns;
                if (original.themeColors) overrides.themeColors = original.themeColors;
                overrides.banner = original.banner;
                overrides.accentColor = original.accentColor;
                overrides.widgets = original.widgets ?? [];
                overrides.connectedAccounts = original.connectedAccounts ?? [];
                overrides.legacyApplications = original.legacyApplications ?? [];
                overrides.applicationRoleConnections = original.applicationRoleConnections ?? [];
            }
        }

        if (settings.store.fakeConnectionsEnabled) {
            const parsed = getFakeConnections();
            if (parsed.length) overrides.connectedAccounts = parsed;
        }

        // Final safety net: every array field the user popout reads must be a real array.
        // Discord's profile hooks call .length / .map / .filter on these unconditionally,
        // and an undefined or null value crashes the popout with
        // "Cannot read properties of undefined (reading 'length')".
        if (!Array.isArray(overrides.connectedAccounts)) overrides.connectedAccounts = Array.isArray(original?.connectedAccounts) ? original.connectedAccounts : [];
        if (!Array.isArray(overrides.legacyApplications)) overrides.legacyApplications = Array.isArray(original?.legacyApplications) ? original.legacyApplications : [];
        if (!Array.isArray(overrides.applicationRoleConnections)) overrides.applicationRoleConnections = Array.isArray(original?.applicationRoleConnections) ? original.applicationRoleConnections : [];
        if (!Array.isArray(overrides.widgets)) overrides.widgets = Array.isArray(original?.widgets) ? original.widgets : [];
        if (overrides.badges !== undefined && !Array.isArray(overrides.badges)) overrides.badges = [];

        // Mirror the userProfile sub-object so the popout's display-name section reflects the target.
        const targetUserProfile = (activeSpoof && !isManual) ? ((targetProfile as any)?.userProfile ?? {}) : {};
        const spoofedDisplayName = activeSpoof
            ? (manualData?.manualDisplayName || manualData?.manualUsername || manualData?.name || targetUser.globalName || targetUser.username || "FakeUser")
            : (original?.userProfile?.displayName ?? original?.userProfile?.display_name ?? targetUser.globalName ?? targetUser.username);

        overrides.userProfile = {
            ...(original?.userProfile ?? {}),
            ...targetUserProfile,
            displayName: spoofedDisplayName,
            display_name: spoofedDisplayName,
        };

        if (settings.store.spoofBadges && activeSpoof) overrides.badges = !isManual && Array.isArray(targetProfile?.badges)
            ? targetProfile.badges.filter(isProfileBadge).map((badge: ProfileBadge) => ({ ...badge, cosmetic: true })) : [];
        if (selfNitro && !activeSpoof) {
            const baseBadges = Array.isArray(original?.badges) ? original.badges : [];
            overrides.badges = [...baseBadges.filter((b: unknown) => isProfileBadge(b) && b.id !== "premium" && !b.id.startsWith("premium_tenure")), {
                id: "premium", description: "Discord Nitro", icon: "7294f50817c5fe9fd98631d230ac2e5d", cosmetic: true,
            }];
        }

        if (activeSpoof && settings.store.spoofActivities && !isManual) {
            if (targetProfile && targetProfile.userProfile) {
                overrides.userProfile = {
                    ...overrides.userProfile,
                    ...targetProfile.userProfile,
                    displayName: spoofedDisplayName,
                    display_name: spoofedDisplayName,
                };
            }
        }

        const finalClan = overrides.clan !== undefined ? overrides.clan : (original?.clan ?? null);
        const finalPrimary = overrides.primaryGuild !== undefined ? overrides.primaryGuild : (original?.primaryGuild ?? original?.primary_guild ?? null);

        if (original?.guild_member) {
            overrides.guild_member = {
                ...original.guild_member,
                clan: finalClan,
                primaryGuild: finalPrimary,
                primary_guild: finalPrimary
            };
        }
        if (original?.guildMember) {
            overrides.guildMember = {
                ...original.guildMember,
                clan: finalClan,
                primaryGuild: finalPrimary,
                primary_guild: finalPrimary
            };
        }

        const originalUserProfile = original?.user_profile ?? original?.userProfile ?? {};
        overrides.user_profile = {
            ...originalUserProfile,
            ...(overrides.userProfile ?? {}),
            clan: finalClan,
            primaryGuild: finalPrimary,
            primary_guild: finalPrimary
        };
        overrides.userProfile = overrides.user_profile;
        for (const [camel, snake] of [["bio", "bio"], ["pronouns", "pronouns"], ["banner", "banner"], ["accentColor", "accent_color"], ["themeColors", "theme_colors"], ["profileEffect", "profile_effect"], ["profileFrame", "profile_frame"]]) {
            if (camel in overrides) {
                overrides.userProfile[camel] = overrides[camel];
                overrides.userProfile[snake] = overrides[camel];
            }
        }

        const merged = safeMergeUserProfile(original, overrides, userId);
        cachedProfileHookResult = {
            userId,
            original,
            active,
            realUser,
            nitroMonths,
            spoofMask,
            fakeConnections,
            manualCreatedAt,
            manualClanGuildId,
            manualClanBadge,
            manualClanBadgeCustom,
            merged,
        };
        return merged;
    },

    bannerHook({ displayProfile, user }: any) {
        if (!running) return undefined;
        const guildId = displayProfile?.guildId ?? displayProfile?.guild_id;
        if (!isActive(guildId)) return undefined;
        const id = displayProfile?.userId ?? user?.id;
        if (!isVisualUser(id)) return undefined;

        const active = getActiveTargetForGuild(guildId);
        if (!active) return undefined;

        if (active.isManual) {
            const overlay = active.manualData?.overlaySelf;
            const dataUrl = (overlay ? active.manualData?.manualOverlayBannerDataUrl : active.manualData?.manualBannerDataUrl)?.trim();
            if (dataUrl) return dataUrl;
            const banner = (overlay ? active.manualData?.manualOverlayBanner : active.manualData?.manualBanner || active.manualData?.banner)?.trim();
            if (banner) {
                if (banner.startsWith("#")) {
                    if (overlay && parseHexColor(banner) == null) return undefined;
                    return "";
                }
                return banner;
            }
            return overlay ? undefined : "";
        }

        const target = active.user;
        const banner = active.profile?.banner ?? target?.banner;
        if (banner && banner !== "manual") {
            return IconUtils.getUserBannerURL({ id: target.id, banner, canAnimate: true, size: 600 });
        }
        return "";
    },

    onBeforeMessageSend(channelId, msg, options) {
        if (!running) return;
        const guildId = ChannelStore.getChannel(channelId)?.guild_id;
        if (!isActive(guildId) || !settings.store.fakeMessages) return;
        // Overlay mode keeps your REAL identity (only cosmetics are applied), so a
        // message must send for real, as you — never replaced by a local fake authored
        // as "FakeUser". Returning here lets Discord's normal send path run unchanged.
        const active = getActiveTargetForGuild(guildId);
        if (active?.manualData?.overlaySelf) return;
        const replyRef = options?.messageReference;
        const fake = buildFakeMessage(channelId, msg.content, replyRef);
        if (!fake) return;

        try {
            FluxDispatcher.dispatch(fake);
        } catch (e) {
            logger.error("Failed to dispatch fake message", e);
        }

        if (settings.store.sendRealToo) return;
        return { cancel: true };
    },
});

export default plugin;
