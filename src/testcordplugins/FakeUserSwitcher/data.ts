/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { parseFlexibleColorInt } from "@plugins/_api/cosmetics/cosmeticsModel";
import { fetchUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { isObject } from "@utils/misc";
import { OptionType } from "@utils/types";
import type { User } from "@vencord/discord-types";
import { SelectedGuildStore, UserProfileStore, UserStore, UserUtils } from "@webpack/common";

import { normalizeCosmeticConfig } from "./cosmetics";

export const logger = new Logger("FakeUserSwitcher");

export interface CachedTarget {
    id: string;
    user: User;
    profile: any;
    fetchedAt: number;
}

let cached: CachedTarget | null = null;
let targetGeneration = 0;
let notifying = false;
const subscribers = new Set<() => void>();
const loadingGuildTargets = new Set<string>();
const failedGuildTargets = new Set<string>();

let _guildIdentitiesCache: Record<string, string> | null = null;
let _guildIdentitiesRaw: string | null = null;
let _guildIdentitiesHasEntries = false;
function getGuildIdentities(): Record<string, string> {
    const raw = settings.plain.guildIdentities || "{}";
    if (raw === _guildIdentitiesRaw && _guildIdentitiesCache) return _guildIdentitiesCache;
    try {
        const parsed = JSON.parse(raw);
        _guildIdentitiesCache = (parsed && typeof parsed === "object") ? parsed : {};
    } catch {
        _guildIdentitiesCache = {};
    }
    _guildIdentitiesRaw = raw;
    _guildIdentitiesHasEntries = Object.keys(_guildIdentitiesCache!).length > 0;
    return _guildIdentitiesCache!;
}

let _savedUsersCache: SavedUser[] | null = null;
let _savedUsersById: Map<string, SavedUser> | null = null;
let _savedUsersRaw: string | null = null;

// Bumped on every notify() so the manual/overlay target cache in
// getActiveTargetForGuild invalidates whenever any manual setting changes
// (every manual-field mutation in the modal calls notify()).
let manualTargetEpoch = 0;
let _manualTargetCache: { user: any; profile: any; isManual: boolean; manualData?: any; } | null = null;
let _manualCacheMode: 0 | 1 | 2 = 0;
let _manualCacheEpoch = -1;
let _manualCacheMeId = "";
let _manualCacheAvatar = "";
let _manualCacheBanner = "";
let savedManualTargets = new WeakMap<SavedUser, ReturnType<typeof buildManualActiveTarget>>();
const cachedActiveTargets = new WeakMap<CachedTarget, { isManual: false; user: any; profile: any; }>();

function getWrappedCachedTarget(target: CachedTarget) {
    let wrapped = cachedActiveTargets.get(target);
    if (!wrapped) {
        wrapped = { isManual: false, user: target.user, profile: target.profile };
        cachedActiveTargets.set(target, wrapped);
    }
    return wrapped;
}

function isTargetSelf(meId: string | null | undefined, t: { user: any; isManual: boolean; } | null): boolean {
    if (!t || !meId) return false;
    const uid = t.user?.id;
    return !!uid && uid !== "0" && String(uid) === String(meId);
}

export function notify() {
    if (notifying) return;
    notifying = true;
    manualTargetEpoch++;
    _manualTargetCache = null;
    _manualCacheMode = 0;
    savedManualTargets = new WeakMap();
    try {
        for (const fn of subscribers) {
            try { fn(); } catch (e) { logger.error("Subscriber failed", e); }
        }
    } finally {
        notifying = false;
    }
}

let notifyScheduled = false;
export function scheduleNotify() {
    if (notifyScheduled) return;
    notifyScheduled = true;
    queueMicrotask(() => {
        notifyScheduled = false;
        notify();
    });
}

export function subscribe(fn: () => void) {
    subscribers.add(fn);
    return () => { subscribers.delete(fn); };
}

export function getCachedTarget() {
    return cached;
}

export function clearTarget() {
    targetGeneration++;
    cached = null;
    settings.store.targetId = "";
    settings.store.spoofActive = false;
    failedGuildTargets.clear();
    notify();
}

export function setTarget(target: CachedTarget) {
    targetGeneration++;
    cached = target;
    settings.store.manualMode = false;
    settings.store.overlaySelf = false;
    settings.store.targetId = target.id;
    settings.store.spoofActive = true;
    notify();
}

const ID_RE = /^\d{17,20}$/;

export function resolveTargetUserId(input: string): string | null {
    const trimmed = input.trim().replace(/^@/, "");
    if (!trimmed) return null;
    if (ID_RE.test(trimmed)) return trimmed;

    const fromTag = UserStore.findByTag(trimmed) ?? UserStore.findByTag(trimmed, null);
    if (fromTag) return fromTag.id;

    const lower = trimmed.toLowerCase();
    let matchId: string | null = null;
    UserStore.forEach(u => {
        if (
            u.username.toLowerCase() === lower
            || u.globalName?.toLowerCase() === lower
            || u.tag.toLowerCase() === lower
        ) {
            matchId = u.id;
            return false;
        }
    });
    return matchId;
}

export const targetsCache = new Map<string, CachedTarget>();

export function saveCache() {
    try {
        const serialized = Array.from(targetsCache.entries()).map(([id, target]) => {
            return [id, {
                id: target.id,
                user: target.user,
                profile: target.profile,
                fetchedAt: target.fetchedAt
            }];
        });
        settings.store.cachedProfiles = JSON.stringify(serialized);
    } catch (e) {
        logger.error("Failed to save targetsCache to settings", e);
    }
}

export function loadCacheFromSettings() {
    try {
        const data = settings.store.cachedProfiles;
        if (!data || data === "{}") return;
        const parsed: unknown = JSON.parse(data);
        if (Array.isArray(parsed)) {
            for (const entry of parsed) {
                if (!Array.isArray(entry) || typeof entry[0] !== "string" || !ID_RE.test(entry[0]) || !isObject(entry[1])) continue;
                const [id, value] = entry;
                const target = value as Record<string, unknown>;
                if (target.id !== id || !isObject(target.user)) continue;
                const user = target.user as Record<string, unknown>;
                if (user.id !== id || typeof user.username !== "string") continue;
                targetsCache.set(id, {
                    id,
                    user: { ...user, avatar: typeof user.avatar === "string" ? user.avatar : null, globalName: typeof user.globalName === "string" ? user.globalName : null } as User,
                    profile: isObject(target.profile) ? target.profile : null,
                    fetchedAt: typeof target.fetchedAt === "number" && Number.isFinite(target.fetchedAt) ? target.fetchedAt : 0,
                });
            }
        }
    } catch (e) {
        logger.error("Failed to load targetsCache from settings", e);
    }
}

export async function loadTarget(input: string, saveToSettings = true, silent = false): Promise<CachedTarget> {
    const generation = saveToSettings ? ++targetGeneration : targetGeneration;
    const targetId = resolveTargetUserId(input);
    if (!targetId) {
        throw new Error("Could not find a cached user with that username. Please use their user ID.");
    }
    if (targetId === getOriginalMeId()) throw new Error("Use the cosmetics overlay to customize your own account.");
    failedGuildTargets.delete(targetId);
    let user = UserStore.getUser(targetId);
    if (!user) {
        try {
            user = await UserUtils.getUser(targetId);
        } catch (e) {
            logger.error("Failed to fetch user", e);
            throw new Error("Could not load that user. Check the ID.");
        }
    }
    if (!user) throw new Error("Could not load that user. Check the ID.");

    let profile: any = null;
    try {
        profile = await fetchUserProfile(targetId, undefined, false);
    } catch (e) {
        logger.warn("Failed to fetch profile, falling back to user only", e);
        profile = UserProfileStore.getUserProfile(targetId);
    }

    user = UserStore.getUser(targetId) ?? user;

    const result = {
        id: targetId,
        user,
        profile,
        fetchedAt: Date.now(),
    };
    targetsCache.set(targetId, result);
    saveCache();
    if (saveToSettings && generation !== targetGeneration) throw new Error("The selected identity changed while this profile was loading.");
    if (saveToSettings && generation === targetGeneration) {
        cached = result;
        settings.store.targetId = targetId;
    }
    if (!silent) notify();
    return result;
}

let originalMeId = "";
let originalGetCurrentUserRef: (() => any) | null = null;
export function _setOriginalGetCurrentUser(fn: (() => any) | null) {
    originalGetCurrentUserRef = fn;
    if (fn) {
        try {
            const me = fn.call(UserStore);
            if (me?.id) originalMeId = me.id;
        } catch { /* ignore */ }
    }
}
export function _syncOriginalMeId(id: string) {
    originalMeId = id;
}
export function getCachedOriginalMeId(): string {
    return originalMeId || getOriginalMeId();
}
export function getOriginalMeId(): string {
    try {
        const me = originalGetCurrentUserRef ? originalGetCurrentUserRef.call(UserStore) : UserStore.getCurrentUser();
        if (me?.id) originalMeId = me.id;
    } catch { /* ignore */ }
    return originalMeId;
}

/**
 * Return the REAL (un-spoofed) current user object. While a spoof is active,
 * UserStore.getCurrentUser is patched to return the wrapped fake user, so this
 * routes through the captured original getter to recover the genuine account.
 */
export function getRealCurrentUser(): any | null {
    try {
        if (originalGetCurrentUserRef) return originalGetCurrentUserRef.call(UserStore);
        return UserStore.getCurrentUser();
    } catch {
        return null;
    }
}

const COLLECTIBLES_CDN = "https://cdn.discordapp.com/media/v1/collectibles-shop";

export function buildProfileEffectConfig(effectId: string, effectAsset?: string): any {
    if (!effectId) return undefined;
    const asset = effectAsset || effectId;
    const src = `${COLLECTIBLES_CDN}/${asset}/static`;
    return {
        skuId: effectId,
        type: 1,
        effects: [{
            src,
            loop: true,
            alt: null,
            height: 1280,
            width: 1280,
            duration: 0,
            start: 0,
            loopDelay: 0,
            position: { x: 0, y: 0 },
            zIndex: 1,
            randomizedSources: false,
        }],
    };
}

export function makeDateInRange(userId: string, minMonths: number, maxMonths: number): Date {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
        hash = ((hash << 5) - hash + userId.charCodeAt(i)) | 0;
    }
    const seed = Math.abs(hash);
    const monthDiff = maxMonths - minMonths;
    const randomMonths = monthDiff > 0 ? (seed % (monthDiff * 30)) / 30 : 0;
    const totalMonths = minMonths + randomMonths;
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() - Math.floor(totalMonths), 1);
    const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(((seed % maxDay) + 1));
    return target;
}

export function getFakeNitroSince(months: unknown): Date | null {
    if (typeof months !== "number" || !Number.isFinite(months) || months <= 0) return null;
    const since = new Date();
    since.setMonth(since.getMonth() - months);
    return Number.isFinite(since.getTime()) ? since : null;
}

export function getFakeIdFromDate(dateStr: string | null | undefined): string {
    if (!dateStr || dateStr.trim() === "") return "0";
    try {
        let parsedDate: Date;
        const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
        if (ymd) {
            parsedDate = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 12, 0, 0, 0);
        } else {
            parsedDate = new Date(dateStr);
        }
        if (!isNaN(parsedDate.getTime())) {
            const timestampMs = BigInt(parsedDate.getTime());
            return ((timestampMs - 1420070400000n) << 22n).toString();
        }
    } catch { /* ignore */ }
    return "0";
}

export function isCurrentUser(userId: string | null | undefined): boolean {
    if (!userId) return false;
    const originalId = getCachedOriginalMeId();
    return originalId ? userId === originalId : false;
}

export function isManualSavedIdentity(saved: SavedUser): boolean {
    return !!saved?.isManual || String(saved?.id).startsWith("manual_");
}

export function getSavedIdentityForSwitcherId(id: string): SavedUser | undefined {
    return getSavedUsers().find(saved => saved.id === id);
}

export function getSwitcherAccounts(): any[] {
    return getSavedUsers()
        .map(saved => {
            const { id } = saved;
            if (!id) return null;

            const isManual = isManualSavedIdentity(saved);
            const username = saved.manualUsername || saved.username || saved.name || (isManual ? "FakeUser" : `User_${String(id).slice(-4)}`);
            const globalName = saved.manualDisplayName || saved.name || username;

            return {
                id,
                userId: id,
                username,
                globalName,
                global_name: globalName,
                discriminator: "0",
                avatar: saved.manualAvatarDataUrl || saved.manualAvatar || saved.avatar || null,
                avatarURL: saved.manualAvatarDataUrl || saved.manualAvatar || saved.avatar || null,
                avatarUrl: saved.manualAvatarDataUrl || saved.manualAvatar || saved.avatar || null,
                getAvatarURL: () => saved.manualAvatarDataUrl || saved.manualAvatar || saved.avatar || null,
                tokenStatus: 1,
                pushSyncToken: null,
                __fakeUserSwitcher: true,
            };
        })
        .filter(Boolean);
}

export function resolveBadge(badge: string, custom: string): string | null {
    if (badge === "custom") {
        return custom && custom.trim() !== "" ? custom.trim() : null;
    }
    if (badge && badge !== "") {
        const presets: Record<string, string> = {
            sword: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/sword.svg",
            leaf: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/leaf.svg",
            flame: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/flame.svg",
            heart: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/heart.svg",
            compass: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/compass.svg",
            trophy: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/trophy.svg",
            shield: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/shield.svg",
            crown: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/crown.svg",
            star: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/star.svg",
            moon: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/moon.svg",
            zap: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/zap.svg",
            skull: "https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/skull.svg"
        };
        return presets[badge] || null;
    }
    return null;
}

/**
 * Build the active `{ isManual, manualData, user, profile }` payload from a
 * normalized manual-data object (either a SavedUser or the global settings
 * mirror). Centralizes decoration / nameplate / profile-effect / accent /
 * flags / premium / bot so the per-guild and global branches stay identical.
 */
export function buildManualActiveTarget(md: any): { user: any; profile: any; isManual: boolean; manualData: any; } {
    md = { ...md, ...readManualFields(md) };
    const username = md.manualUsername || md.name || "FakeUser";
    const displayName = md.manualDisplayName || username;

    const badgeVal = resolveBadge(md.manualClanBadge || "", md.manualClanBadgeCustom || "");
    const manualClan = md.manualClanTag && md.manualClanTag.trim() !== "" ? {
        tag: md.manualClanTag.trim(),
        identityGuildId: md.manualClanGuildId || "0",
        identity_guild_id: md.manualClanGuildId || "0",
        identityEnabled: true,
        identity_enabled: true,
        badge: badgeVal
    } : null;

    const manualId = getFakeIdFromDate(md.manualCreatedAt);

    const decoAsset = md.manualAvatarDecoration || md.manualDecorationAsset || "";
    const avatarDecorationData = settings.store.spoofAvatarDecoration && decoAsset ? {
        asset: decoAsset,
        skuId: md.manualAvatarDecorationSkuId || decoAsset,
        animated: decoAsset.startsWith("a_"),
    } : undefined;

    const collectibles = settings.store.spoofNameplate && md.manualNameplateAsset ? {
        nameplate: {
            asset: md.manualNameplateAsset,
            skuId: md.manualNameplateSkuId || md.manualNameplateAsset,
            palette: md.manualNameplatePalette || undefined,
            label: md.manualNameplateLabel || undefined,
            type: 2,
            expires_at: null,
        },
    } : undefined;

    const publicFlags = (md.manualPublicFlags || 0) | (md.manualFlair === "verifiedApp" ? 1 << 16 : 0);
    const premiumType = md.manualPremiumType || 0;

    const accentColor = parseAccentColor(md.manualAccentColor);
    const accentColor2 = parseAccentColor(md.manualAccentColor2);
    const themeColors = accentColor != null ? [accentColor, accentColor2 ?? accentColor] : undefined;

    const avatarVal = md.manualAvatarDataUrl || md.manualAvatar || "manual";
    const bannerVal = md.manualBannerDataUrl || md.manualBanner || null;

    const profileEffect = settings.store.spoofProfileEffect
        ? md.manualProfileEffectConfig || buildProfileEffectConfig(md.manualProfileEffectId || "", md.manualProfileEffectAsset)
        : undefined;

    return {
        isManual: true,
        manualData: md,
        user: {
            id: manualId,
            username,
            globalName: displayName,
            global_name: displayName,
            discriminator: md.manualDiscriminator || "0",
            avatar: avatarVal,
            publicFlags,
            flags: publicFlags,
            premiumType,
            bot: !!md.manualBot || ["app", "verifiedApp", "official"].includes(md.manualFlair),
            system: md.manualFlair === "official",
            accentColor,
            avatarDecorationData,
            collectibles,
            clan: manualClan,
            primaryGuild: manualClan,
            primary_guild: manualClan,
        },
        profile: {
            bio: md.manualBio || "",
            pronouns: md.manualPronouns || "",
            banner: bannerVal,
            accentColor,
            themeColors,
            publicFlags,
            premiumType,
            badges: [],
            avatarDecorationData,
            profileEffect,
            profileFrame: settings.store.spoofProfileFrame ? md.manualProfileFrameConfig : undefined,
            profileEffectId: (settings.store.spoofProfileEffect && md.manualProfileEffectId) ? md.manualProfileEffectId : undefined,
            profileEffectExpiresAt: (settings.store.spoofProfileEffect && md.manualProfileEffectId) ? null : undefined,
            clan: manualClan,
            primaryGuild: manualClan,
            primary_guild: manualClan,
        }
    };
}

export function getActiveTargetForGuild(
    guildId: string | null | undefined,
    plainOverride?: any,
    realMeOverride?: any
): { user: any; profile: any; isManual: boolean; manualData?: any; } | null {
    const plain = plainOverride ?? settings.plain;
    if (!plain.spoofActive) return null;

    // Self-spoof guard: if the resolved target is our own account, return null so
    // the real user is never wrapped into itself. Wrapping self re-enters the
    // patched getCurrentUser -> buildOverrides -> getActiveTargetForGuild chain and
    // triggers a Flux render loop that freezes Discord. Overlay mode (below) is the
    // only sanctioned way to apply cosmetics onto the real account.
    const rawGi = plain.guildIdentities || "{}";
    if (rawGi !== _guildIdentitiesRaw || !_guildIdentitiesCache) {
        getGuildIdentities();
    }
    let meId: string | undefined = realMeOverride?.id;
    if (_guildIdentitiesHasEntries) {
        const map = _guildIdentitiesCache!;
        const gId = guildId ?? SelectedGuildStore?.getGuildId?.();
        if (gId) {
            try {
                const savedId = map[gId];
                if (savedId) {
                    const found = getSavedUserById(savedId);
                    if (found) {
                        if (meId === undefined) meId = getCachedOriginalMeId();
                        if (isManualSavedIdentity(found)) {
                            let t = savedManualTargets.get(found);
                            if (!t) {
                                t = buildManualActiveTarget(found);
                                savedManualTargets.set(found, t);
                            }
                            return isTargetSelf(meId, t) ? null : t;
                        } else {
                            const cachedTarget = targetsCache.get(found.id) ?? (cached && cached.id === found.id ? cached : null);
                            if (cachedTarget) {
                                const t = getWrappedCachedTarget(cachedTarget);
                                return isTargetSelf(meId, t) ? null : t;
                            } else {
                                // Start fetching target profile in the background
                                if (!loadingGuildTargets.has(found.id) && !failedGuildTargets.has(found.id)) {
                                    loadingGuildTargets.add(found.id);
                                    loadTarget(found.id, false, /* silent */ true).then(() => {
                                        loadingGuildTargets.delete(found.id);
                                        failedGuildTargets.delete(found.id);
                                        scheduleNotify();
                                    }).catch(e => {
                                        loadingGuildTargets.delete(found.id);
                                        failedGuildTargets.add(found.id);
                                        logger.error("Failed to lazy load guild target profile", found.id, e);
                                    });
                                }
                            }
                        }
                    }
                }
            } catch { /* ignore */ }
        }
    }
    // Overlay mode: apply manual cosmetics onto the REAL account, no identity swap.
    // Takes priority over manualMode. Identity stays the real user (so the patched
    // getCurrentUser returns a same-id user and never re-enters into a second target,
    // which is what crashes when you try to "spoof as yourself").
    if (plain.overlaySelf) {
        const me = realMeOverride ?? getRealCurrentUser();
        if (!me || !me.id) return null;
        // Keyed on epoch + real identity: manual-field edits bump the epoch, and
        // an account switch changes the stamped-in id/avatar/banner fields below.
        const meAvatar = me.avatar ?? "";
        const meBanner = (me as any).banner ?? "";
        if (
            _manualCacheMode === 1 &&
            _manualCacheEpoch === manualTargetEpoch &&
            _manualCacheMeId === me.id &&
            _manualCacheAvatar === meAvatar &&
            _manualCacheBanner === meBanner
        ) {
            return _manualTargetCache;
        }
        const payload = buildManualActiveTarget(getManualSettings());
        // Flag overlay so buildOverrides / profileHook skip identity overrides.
        payload.manualData.overlaySelf = true;
        // Keep the REAL identity — do NOT swap name / avatar / id / discriminator.
        payload.user.id = me.id;
        payload.user.username = me.username;
        payload.user.globalName = (me as any).globalName ?? me.username;
        payload.user.global_name = (me as any).global_name ?? (me as any).globalName ?? me.username;
        payload.user.discriminator = me.discriminator ?? "0";
        payload.user.avatar = me.avatar ?? null;
        const ovBannerDataUrl = payload.manualData?.manualOverlayBannerDataUrl?.trim() || "";
        const ovBannerRaw = payload.manualData?.manualOverlayBanner?.trim() || "";
        const ovBannerHex = !ovBannerDataUrl ? parseHexColor(ovBannerRaw) : null;
        if (ovBannerDataUrl) {
            payload.user.banner = ovBannerDataUrl;
            payload.profile.banner = ovBannerDataUrl;
        } else if (ovBannerHex != null) {
            payload.user.banner = null;
            payload.profile.banner = null;
            if (payload.user.accentColor == null) {
                payload.user.accentColor = ovBannerHex;
                payload.profile.accentColor = ovBannerHex;
            }
        } else if (ovBannerRaw && !ovBannerRaw.startsWith("#")) {
            payload.user.banner = ovBannerRaw;
            payload.profile.banner = ovBannerRaw;
        } else {
            payload.user.banner = (me as any).banner ?? null;
            payload.profile.banner = undefined;
        }
        payload.user.bot = (me as any).bot ?? false;
        // No identity clan swap in overlay mode.
        payload.user.clan = null;
        payload.user.primaryGuild = null;
        payload.user.primary_guild = null;
        payload.profile.clan = null;
        payload.profile.primaryGuild = null;
        payload.profile.primary_guild = null;
        _manualCacheMode = 1;
        _manualCacheEpoch = manualTargetEpoch;
        _manualCacheMeId = me.id;
        _manualCacheAvatar = meAvatar;
        _manualCacheBanner = meBanner;
        _manualTargetCache = payload;
        return payload;
    }
    // Fallback to global
    if (meId === undefined) meId = getCachedOriginalMeId();
    if (plain.manualMode) {
        const keyMeId = meId ?? "";
        if (_manualCacheMode === 2 && _manualCacheEpoch === manualTargetEpoch && _manualCacheMeId === keyMeId) {
            return _manualTargetCache;
        }
        const globalManual = buildManualActiveTarget(getManualSettings());
        const manualResult = isTargetSelf(meId, globalManual) ? null : globalManual;
        _manualCacheMode = 2;
        _manualCacheEpoch = manualTargetEpoch;
        _manualCacheMeId = keyMeId;
        _manualTargetCache = manualResult;
        return manualResult;
    }
    if (cached) {
        const t = getWrappedCachedTarget(cached);
        return isTargetSelf(meId, t) ? null : t;
    }
    return null;
}

export function isActive(guildId?: string | null): boolean {
    const { plain } = settings;
    if (plain.spoofedStatus && plain.spoofedStatus !== "none") return true;
    if (!plain.spoofActive) return false;
    return !!getActiveTargetForGuild(guildId);
}

export function setEnabled(value: boolean) {
    targetGeneration++;
    settings.store.spoofActive = value;
    if (!value) {
        failedGuildTargets.clear();
    }
    notify();
}

export interface SavedUser {
    id: string;
    name: string;
    username?: string;
    avatar: string | null;
    isManual?: boolean;
    manualUsername?: string;
    manualDisplayName?: string;
    manualClanTag?: string;
    manualAvatar?: string;
    manualBio?: string;
    manualPronouns?: string;
    manualBanner?: string;
    manualEmail?: string;
    manualPhone?: string;
    manualStatus?: string;
    manualActivityName?: string;
    manualActivityType?: number;
    manualActivityState?: string;
    manualActivityDetails?: string;
    manualActivityStartTimer?: boolean;
    manualActivityLargeImage?: string;
    manualActivityLargeText?: string;
    manualActivitySmallImage?: string;
    manualActivitySmallText?: string;
    manualCreatedAt?: string;
    manualClanGuildId?: string;
    manualClanBadge?: string;
    manualClanBadgeCustom?: string;
    // ── Ported from fakeUserProfile ──
    manualAvatarDataUrl?: string;
    manualBannerDataUrl?: string;
    manualAccentColor?: string;
    manualAccentColor2?: string;
    manualPublicFlags?: number;
    manualPremiumType?: number;
    manualNitroLevel?: number;
    manualBoostMonths?: number;
    manualNitroSince?: string;
    manualBoostSince?: string;
    manualOverlayBanner?: string;
    manualOverlayBannerDataUrl?: string;
    manualBot?: boolean;
    manualDiscriminator?: string;
    manualAvatarDecoration?: string;
    manualDecorationAsset?: string;
    manualNameplateAsset?: string;
    manualNameplateSkuId?: string;
    manualNameplatePalette?: string;
    manualNameplateLabel?: string;
    manualProfileEffectId?: string;
    manualProfileEffectAsset?: string;
    manualCustomBadgeIds?: string[];
    manualOldName?: string;
    manualFlair?: string;
    manualShowAccountAgeBadge?: boolean;
    manualAccountAgeYear?: string;
    manualAccountAgeDate?: string;
    manualGameTimeHours?: number;
    manualStreamHours?: number;
    manualGameVarietyCount?: number;
    manualGiftingBadgeIds?: string[];
    manualStatusText?: string;
    manualStatusEmojiId?: string;
    manualStatusEmojiName?: string;
    manualStatusEmojiAnimated?: boolean;
    manualAvatarDecorationSkuId?: string;
    manualProfileEffectConfig?: Record<string, unknown>;
    manualProfileFrameConfig?: Record<string, unknown>;
}

const MANUAL_STATE_KEYS = new Set(["manualMode", "manualExpanded", "manualActivityStartTimestamp"]);

export function parseStringArray(raw: string): string[] {
    try {
        const value: unknown = JSON.parse(raw);
        if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
    } catch (e) {
        logger.warn("Invalid saved badge selection", e);
    }
    return [];
}

export function parseCosmeticConfig(raw: string, type: "effect" | "frame" = "frame"): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(raw);
        return normalizeCosmeticConfig(value, type);
    } catch (e) {
        logger.warn("Invalid saved cosmetic", e);
    }
    return undefined;
}

export function parseAccentColor(value: unknown): number | null {
    return parseFlexibleColorInt(value) ?? null;
}

export function parseHexColor(value: unknown): number | null {
    if (typeof value !== "string") return null;
    const match = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.exec(value.trim());
    if (!match) return null;
    const hex = match[1].length === 3
        ? match[1].replace(/./g, c => c + c)
        : match[1];
    return parseAccentColor(parseInt(hex, 16));
}

export function parseAccountAgeYear(value: unknown): number | null {
    const year = typeof value === "string" && /^\d{4}$/.test(value) ? Number(value) : NaN;
    return Number.isInteger(year) && year >= 2015 && year <= new Date().getFullYear() ? year : null;
}

export function parseAccountAgeDate(value: unknown): Date | null {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.toISOString().slice(0, 10) === value && value <= new Date().toISOString().slice(0, 10) ? date : null;
}

function readManualFields(value: unknown): Partial<SavedUser> {
    const source = isObject(value) ? value as Record<string, unknown> : {};
    const fields: Partial<SavedUser> = {};
    for (const key of Object.keys(settings.def) as Array<keyof typeof settings.def>) {
        if (!key.startsWith("manual") || MANUAL_STATE_KEYS.has(key)) continue;
        if (key === "manualCustomBadgeIds" || key === "manualGiftingBadgeIds" || key === "manualProfileEffectConfig" || key === "manualProfileFrameConfig") continue;
        const def = settings.def[key];
        const fallback = "default" in def ? def.default : "";
        let field = source[key];
        if (typeof field !== typeof fallback || typeof field === "number" && !Number.isFinite(field)) field = fallback;
        if ("options" in def && !def.options.some(option => option.value === field)) field = fallback;
        Reflect.set(fields, key, field);
    }
    if (typeof source.manualUsername !== "string" && typeof source.name === "string") fields.manualUsername = source.name;
    if (typeof source.manualAvatar !== "string" && typeof source.avatar === "string") fields.manualAvatar = source.avatar;
    for (const key of ["manualCustomBadgeIds", "manualGiftingBadgeIds"] as const) {
        const selected = source[key];
        fields[key] = typeof selected === "string" ? parseStringArray(selected) : Array.isArray(selected) ? selected.filter((id): id is string => typeof id === "string") : [];
    }
    fields.manualPremiumType = [0, 1, 2, 3].includes(Number(fields.manualPremiumType)) ? fields.manualPremiumType : 0;
    if (fields.manualAccountAgeYear && parseAccountAgeYear(fields.manualAccountAgeYear) == null) fields.manualAccountAgeYear = "";
    if (fields.manualAccountAgeDate && parseAccountAgeDate(fields.manualAccountAgeDate) == null) fields.manualAccountAgeDate = "";
    for (const key of ["manualNitroLevel", "manualBoostMonths"] as const) {
        const level = fields[key];
        if (typeof level !== "number" || !Number.isInteger(level) || level < -1 || level > 8) fields[key] = -1;
    }
    fields.manualProfileEffectConfig = typeof source.manualProfileEffectConfig === "string"
        ? parseCosmeticConfig(source.manualProfileEffectConfig, "effect") : normalizeCosmeticConfig(source.manualProfileEffectConfig, "effect");
    fields.manualProfileFrameConfig = typeof source.manualProfileFrameConfig === "string"
        ? parseCosmeticConfig(source.manualProfileFrameConfig, "frame") : normalizeCosmeticConfig(source.manualProfileFrameConfig, "frame");
    return fields;
}

export function normalizeSavedUser(value: unknown): SavedUser | null {
    if (!isObject(value)) return null;
    const saved = value as Record<string, unknown>;
    if (typeof saved.id !== "string" || !saved.id || typeof saved.name !== "string" || !saved.name) return null;
    const isManual = saved.isManual === true || saved.id.startsWith("manual_");
    return {
        ...(isManual ? readManualFields(saved) : {}),
        id: saved.id,
        name: saved.name,
        username: typeof saved.username === "string" ? saved.username : undefined,
        avatar: typeof saved.avatar === "string" ? saved.avatar : null,
        isManual,
    };
}

export function getManualSettings(): Partial<SavedUser> {
    return readManualFields(settings.plain);
}

export function applySavedManualIdentity(saved: SavedUser, activate = true) {
    saved = { ...saved, ...readManualFields(saved) };
    targetGeneration++;
    for (const key of Object.keys(settings.def) as Array<keyof typeof settings.def>) {
        if (!key.startsWith("manual") || MANUAL_STATE_KEYS.has(key)) continue;
        const value = saved[key as keyof SavedUser];
        const def = settings.def[key];
        if (key === "manualCustomBadgeIds" || key === "manualGiftingBadgeIds" || key === "manualProfileEffectConfig" || key === "manualProfileFrameConfig") continue;
        const fallback = "default" in def ? def.default : "";
        Reflect.set(settings.store, key, typeof value === typeof fallback ? value : fallback);
    }
    settings.store.manualUsername = saved.manualUsername ?? saved.name;
    settings.store.manualAvatar = saved.manualAvatar ?? saved.avatar ?? "";
    settings.store.manualCustomBadgeIds = JSON.stringify(saved.manualCustomBadgeIds ?? []);
    settings.store.manualGiftingBadgeIds = JSON.stringify(saved.manualGiftingBadgeIds ?? []);
    settings.store.manualProfileEffectConfig = JSON.stringify(saved.manualProfileEffectConfig ?? null);
    settings.store.manualProfileFrameConfig = JSON.stringify(saved.manualProfileFrameConfig ?? null);
    settings.store.manualActivityStartTimestamp = 0;
    settings.store.customRpcEnabled = !!saved.manualActivityName;
    if (activate) {
        settings.store.overlaySelf = false;
        settings.store.manualMode = true;
        settings.store.targetId = saved.id;
    }
    notify();
}

export function cancelTargetLoads() {
    targetGeneration++;
}

export function getSavedUsers(): SavedUser[] {
    const raw = settings.plain.savedUsers || "[]";
    if (raw === _savedUsersRaw && _savedUsersCache) return _savedUsersCache;
    try {
        const parsed: unknown = JSON.parse(raw);
        _savedUsersCache = Array.isArray(parsed) ? parsed.flatMap(value => {
            const saved = normalizeSavedUser(value);
            return saved ? [saved] : [];
        }) : [];
    } catch {
        _savedUsersCache = [];
    }
    _savedUsersById = new Map(_savedUsersCache.map(s => [s.id, s]));
    _savedUsersRaw = raw;
    return _savedUsersCache!;
}

function getSavedUserById(id: string): SavedUser | undefined {
    getSavedUsers();
    return _savedUsersById?.get(id);
}

export function setSavedUsers(list: SavedUser[]) {
    settings.store.savedUsers = JSON.stringify(list);
    _savedUsersCache = null;
    _savedUsersById = null;
    _savedUsersRaw = null;
    notify();
}

export function preLoadGuildTargets() {
    try {
        const map = getGuildIdentities();
        const saved = new Map<string, SavedUser>();
        for (const user of getSavedUsers()) {
            if (!saved.has(user.id)) saved.set(user.id, user);
        }
        for (const savedId of new Set(Object.values(map) as string[])) {
            if (savedId) {
                const found = saved.get(savedId);
                if (found && !isManualSavedIdentity(found)) {
                    loadTarget(found.id, false).catch(e => {
                        logger.warn("Failed to pre-load guild target profile", found.id, e);
                    });
                }
            }
        }
    } catch (e) {
        logger.warn("Failed to parse guildIdentities during pre-load", e);
    }
}

export const settings = definePluginSettings({
    spoofActive: {
        type: OptionType.BOOLEAN,
        description: "Whether the spoof is currently active.",
        default: false,
        onChange: notify,
    },
    targetId: {
        type: OptionType.STRING,
        description: "User ID to impersonate visually.",
        default: "",
    },
    fakeMessages: {
        type: OptionType.BOOLEAN,
        description: "When sending a message, post a local fake one as the target user instead of really sending it.",
        default: true,
    },
    sendRealToo: {
        type: OptionType.BOOLEAN,
        description: "Also send the real message to the channel (in addition to the fake one). Off means client-side only.",
        default: false,
    },
    spoofBadges: {
        type: OptionType.BOOLEAN,
        description: "Mirror the target's badges onto your client-side profile.",
        default: true,
        onChange: notify,
    },
    spoofActivities: {
        type: OptionType.BOOLEAN,
        description: "Mirror the target's connected accounts and game collection.",
        default: true,
        onChange: notify,
    },
    patchInternalAccountSwitcher: {
        type: OptionType.BOOLEAN,
        description: "Inject fake identities into Discord's native account switcher and let them be activated from there.",
        default: false,
        restartNeeded: true,
    },
    savedUsers: {
        type: OptionType.STRING,
        description: "Saved user IDs (JSON)",
        default: "[]",
        hidden: true,
    },
    manualMode: {
        type: OptionType.BOOLEAN,
        description: "Use a custom username and avatar instead of cloning a user ID.",
        default: false,
        hidden: true,
    },
    manualUsername: {
        type: OptionType.STRING,
        description: "Custom username for manual mode.",
        default: "FakeUser",
        hidden: true,
    },
    manualDisplayName: {
        type: OptionType.STRING,
        description: "Custom display name for manual mode (separate from username).",
        default: "",
        hidden: true,
    },
    manualClanTag: {
        type: OptionType.STRING,
        description: "Custom server tag for manual mode.",
        default: "",
        hidden: true,
    },
    manualAvatar: {
        type: OptionType.STRING,
        description: "Custom avatar URL for manual mode.",
        default: "",
        hidden: true,
    },
    manualBio: {
        type: OptionType.STRING,
        description: "Custom bio / About Me in manual mode.",
        default: "",
        hidden: true,
    },
    manualPronouns: {
        type: OptionType.STRING,
        description: "Custom pronouns in manual mode.",
        default: "",
        hidden: true,
    },
    manualBanner: {
        type: OptionType.STRING,
        description: "Custom banner image URL or solid color hex in manual mode.",
        default: "",
        hidden: true,
    },
    manualEmail: {
        type: OptionType.STRING,
        description: "Custom email for manual mode.",
        default: "",
        hidden: true,
    },
    manualPhone: {
        type: OptionType.STRING,
        description: "Custom phone number for manual mode.",
        default: "",
        hidden: true,
    },
    manualStatus: {
        type: OptionType.SELECT,
        description: "Spoofed status in manual mode.",
        default: "online",
        options: [
            { label: "Online", value: "online", default: true },
            { label: "Idle", value: "idle" },
            { label: "Do Not Disturb", value: "dnd" },
            { label: "Offline", value: "offline" }
        ],
        hidden: true,
    },
    manualActivityName: {
        type: OptionType.STRING,
        description: "Spoofed activity name in manual mode.",
        default: "",
        hidden: true,
    },
    manualActivityType: {
        type: OptionType.SELECT,
        description: "Spoofed activity type in manual mode.",
        default: 0,
        options: [
            { label: "Playing", value: 0, default: true },
            { label: "Streaming", value: 1 },
            { label: "Listening to", value: 2 },
            { label: "Watching", value: 3 },
            { label: "Custom Status", value: 4 },
            { label: "Competing in", value: 5 }
        ],
        hidden: true,
    },
    manualActivityState: {
        type: OptionType.STRING,
        description: "Spoofed activity state (e.g. In Match, Chilling).",
        default: "",
        hidden: true,
    },
    manualActivityDetails: {
        type: OptionType.STRING,
        description: "Spoofed activity details (e.g. Playing Solo, Level 42).",
        default: "",
        hidden: true,
    },
    manualActivityStartTimer: {
        type: OptionType.BOOLEAN,
        description: "Show a timer (time elapsed) in custom manual activity.",
        default: false,
        hidden: true,
    },
    manualActivityStartTimestamp: {
        type: OptionType.NUMBER,
        description: "Internal start timestamp for manual activity.",
        default: 0,
        hidden: true,
    },
    manualActivityLargeImage: {
        type: OptionType.STRING,
        description: "Custom activity Large Image URL or key.",
        default: "",
        hidden: true,
    },
    manualActivityLargeText: {
        type: OptionType.STRING,
        description: "Custom activity Large Image hover text.",
        default: "",
        hidden: true,
    },
    manualActivitySmallImage: {
        type: OptionType.STRING,
        description: "Custom activity Small Image URL or key.",
        default: "",
        hidden: true,
    },
    manualActivitySmallText: {
        type: OptionType.STRING,
        description: "Custom activity Small Image hover text.",
        default: "",
        hidden: true,
    },
    uiMode: {
        type: OptionType.SELECT,
        description: "Which user profile spoofing UI mode to use.",
        default: "modern",
        options: [
            { label: "legacy", value: "legacy" },
            { label: "modern", value: "modern", default: true }
        ],
    },
    disableAnimations: {
        type: OptionType.BOOLEAN,
        description: "Disable all transitions and animations in the visual settings switcher.",
        default: false,
    },
    configExpanded: {
        type: OptionType.BOOLEAN,
        description: "Whether the configuration accordion is expanded.",
        default: true,
        hidden: true,
    },
    manualExpanded: {
        type: OptionType.BOOLEAN,
        description: "Whether the manual spoofing accordion is expanded.",
        default: false,
        hidden: true,
    },
    guildIdentities: {
        type: OptionType.STRING,
        description: "Guild specific identities mapped (JSON)",
        default: "{}",
        hidden: true,
    },
    cachedProfiles: {
        type: OptionType.STRING,
        description: "Persistent cache of target profiles (JSON)",
        default: "[]",
        hidden: true,
    },
    customRpcEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable custom Rich Presence activity spoofing.",
        default: false,
        onChange: notify,
    },
    fakeConnectionsEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable custom fake connections on your profile.",
        default: false,
        onChange: notify,
    },
    fakeConnectionsList: {
        type: OptionType.STRING,
        description: "List of fake connections (JSON)",
        default: "[]",
        hidden: true,
    },
    customRpcExpanded: {
        type: OptionType.BOOLEAN,
        description: "Whether the custom RPC accordion is expanded.",
        default: false,
        hidden: true,
    },
    connectionsExpanded: {
        type: OptionType.BOOLEAN,
        description: "Whether the fake connections accordion is expanded.",
        default: false,
        hidden: true,
    },
    spoofedStatus: {
        type: OptionType.STRING,
        description: "Override your client-side presence status globally.",
        default: "none",
        onChange: notify,
    },
    manualCreatedAt: {
        type: OptionType.STRING,
        description: "Custom creation date in manual mode.",
        default: "",
        hidden: true,
    },
    manualClanGuildId: {
        type: OptionType.STRING,
        description: "Guild/server ID whose icon is used for the server tag in manual mode.",
        default: "",
        hidden: true,
    },
    manualClanBadge: {
        type: OptionType.STRING,
        description: "Predefined badge type for the server tag.",
        default: "",
        hidden: true,
    },
    manualClanBadgeCustom: {
        type: OptionType.STRING,
        description: "Custom badge hash or direct image URL.",
        default: "",
        hidden: true,
    },
    // ── Ported from fakeUserProfile (global manual-mode mirrors) ──
    manualAvatarDataUrl: {
        type: OptionType.STRING,
        description: "Uploaded avatar as a data URL in manual mode.",
        default: "",
        hidden: true,
    },
    manualBannerDataUrl: {
        type: OptionType.STRING,
        description: "Uploaded banner as a data URL in manual mode.",
        default: "",
        hidden: true,
    },
    manualAccentColor: {
        type: OptionType.STRING,
        description: "Accent color (decimal) in manual mode.",
        default: "",
        hidden: true,
    },
    manualAccentColor2: {
        type: OptionType.STRING,
        description: "Secondary accent color for the profile gradient in manual mode.",
        default: "",
        hidden: true,
    },
    manualPublicFlags: {
        type: OptionType.NUMBER,
        description: "Badge-flag bitfield in manual mode.",
        default: 0,
        hidden: true,
    },
    manualPremiumType: {
        type: OptionType.NUMBER,
        description: "Nitro premium type (0-3) in manual mode.",
        default: 0,
        hidden: true,
    },
    manualNitroLevel: {
        type: OptionType.NUMBER,
        description: "Nitro tier badge level in manual mode (-1 = none).",
        default: -1,
        hidden: true,
    },
    manualBoostMonths: {
        type: OptionType.NUMBER,
        description: "Boost tier badge level in manual mode (-1 = none).",
        default: -1,
        hidden: true,
    },
    manualOverlayBanner: {
        type: OptionType.STRING,
        description: "Overlay-mode custom banner: image/gif URL or #hex color. Blank = use your real account banner.",
        default: "",
        hidden: true,
    },
    manualOverlayBannerDataUrl: {
        type: OptionType.STRING,
        description: "Overlay-mode uploaded banner as a data URL. Takes priority over manualOverlayBanner.",
        default: "",
        hidden: true,
    },
    manualNitroSince: {
        type: OptionType.STRING,
        description: "Custom 'Subscriber since' date (YYYY-MM-DD) for the spoofed Nitro badge. Blank = auto date from tier.",
        default: "",
        hidden: true,
    },
    manualBoostSince: {
        type: OptionType.STRING,
        description: "Custom 'Server boosting since' date (YYYY-MM-DD) for the spoofed boost badge. Blank = auto date from tier.",
        default: "",
        hidden: true,
    },
    manualBot: {
        type: OptionType.BOOLEAN,
        description: "Show the profile as a bot user in manual mode.",
        default: false,
        hidden: true,
    },
    manualDiscriminator: {
        type: OptionType.STRING,
        description: "Discriminator in manual mode.",
        default: "0",
        hidden: true,
    },
    manualAvatarDecoration: {
        type: OptionType.STRING,
        description: "Avatar decoration asset in manual mode.",
        default: "",
        hidden: true,
    },
    manualDecorationAsset: {
        type: OptionType.STRING,
        description: "Custom avatar decoration asset ID in manual mode.",
        default: "",
        hidden: true,
    },
    manualNameplateAsset: {
        type: OptionType.STRING,
        description: "Nameplate asset in manual mode.",
        default: "",
        hidden: true,
    },
    manualNameplateSkuId: {
        type: OptionType.STRING,
        description: "Nameplate SKU ID in manual mode.",
        default: "",
        hidden: true,
    },
    manualNameplatePalette: {
        type: OptionType.STRING,
        description: "Nameplate palette in manual mode.",
        default: "",
        hidden: true,
    },
    manualNameplateLabel: {
        type: OptionType.STRING,
        description: "Nameplate label in manual mode.",
        default: "",
        hidden: true,
    },
    manualProfileEffectId: {
        type: OptionType.STRING,
        description: "Profile effect SKU ID in manual mode.",
        default: "",
        hidden: true,
    },
    manualProfileEffectAsset: {
        type: OptionType.STRING,
        description: "Profile effect asset in manual mode.",
        default: "",
        hidden: true,
    },
    manualCustomBadgeIds: {
        type: OptionType.STRING,
        description: "Custom badge IDs (JSON array) in manual mode.",
        default: "[]",
        hidden: true,
    },
    manualOldName: {
        type: OptionType.STRING,
        description: "Old username for the old-username custom badge in manual mode.",
        default: "",
        hidden: true,
    },
    manualFlair: {
        type: OptionType.STRING,
        description: "Local name tag flair.",
        default: "none",
        hidden: true,
    },
    manualShowAccountAgeBadge: {
        type: OptionType.BOOLEAN,
        description: "Show the locally configured Account Age badge.",
        default: false,
        hidden: true,
    },
    manualAccountAgeYear: {
        type: OptionType.STRING,
        description: "Creation year used only for the Account Age badge. Blank uses the profile creation date.",
        default: "",
        hidden: true,
    },
    manualAccountAgeDate: {
        type: OptionType.STRING,
        description: "Creation date used only for the Account Age badge. Blank uses the profile creation date.",
        default: "",
        hidden: true,
    },
    manualGameTimeHours: {
        type: OptionType.NUMBER,
        description: "Local Game Time badge hours. Use -1 to hide it.",
        default: -1,
        hidden: true,
    },
    manualStreamHours: {
        type: OptionType.NUMBER,
        description: "Local Streaming badge hours. Use -1 to hide it.",
        default: -1,
        hidden: true,
    },
    manualGameVarietyCount: {
        type: OptionType.NUMBER,
        description: "Local Game Variety badge count. Use -1 to hide it.",
        default: -1,
        hidden: true,
    },
    manualGiftingBadgeIds: {
        type: OptionType.STRING,
        description: "Selected local Gifting badge tiers.",
        default: "[]",
        hidden: true,
    },
    manualStatusText: {
        type: OptionType.STRING,
        description: "Local custom status text.",
        default: "",
        hidden: true,
    },
    manualStatusEmojiId: {
        type: OptionType.STRING,
        description: "Custom status emoji ID.",
        default: "",
        hidden: true,
    },
    manualStatusEmojiName: {
        type: OptionType.STRING,
        description: "Custom status Unicode emoji or custom emoji name.",
        default: "",
        hidden: true,
    },
    manualStatusEmojiAnimated: {
        type: OptionType.BOOLEAN,
        description: "Animate the custom status emoji.",
        default: false,
        hidden: true,
    },
    manualAvatarDecorationSkuId: {
        type: OptionType.STRING,
        description: "Avatar decoration SKU ID.",
        default: "",
        hidden: true,
    },
    manualProfileEffectConfig: {
        type: OptionType.STRING,
        description: "Selected native profile effect configuration.",
        default: "null",
        hidden: true,
    },
    manualProfileFrameConfig: {
        type: OptionType.STRING,
        description: "Selected native profile frame configuration.",
        default: "null",
        hidden: true,
    },
    spoofStatus: {
        type: OptionType.BOOLEAN,
        description: "Show the manual custom status text and emoji locally.",
        default: true,
        onChange: notify,
    },
    spoofAvatarDecoration: {
        type: OptionType.BOOLEAN,
        description: "Show the chosen avatar decoration locally.",
        default: true,
        onChange: notify,
    },
    spoofProfileFrame: {
        type: OptionType.BOOLEAN,
        description: "Show the chosen profile frame locally.",
        default: true,
        onChange: notify,
    },
    overlaySelf: {
        type: OptionType.BOOLEAN,
        description: "Apply the manual cosmetic overrides onto your own real account instead of replacing your identity.",
        default: false,
        hidden: true,
    },
    spoofNameplate: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen nameplate onto your client-side profile.",
        default: true,
        onChange: notify,
    },
    spoofProfileEffect: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen profile effect onto your client-side profile.",
        default: true,
        onChange: notify,
    },
    fakeNitroMonths: {
        type: OptionType.NUMBER,
        description: "Spoof client-side Nitro age in months (0 to disable).",
        default: 0,
        onChange() {
            notify();
        }
    },
    nitroExpanded: {
        type: OptionType.BOOLEAN,
        description: "Whether the fake Nitro accordion is expanded.",
        default: false,
        hidden: true,
    },
});
