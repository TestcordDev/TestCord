/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import { fetchUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { OptionType } from "@utils/types";
import type { User } from "@vencord/discord-types";
import { SnowflakeUtils, UserProfileStore, UserStore, UserUtils } from "@webpack/common";

export const logger = new Logger("FakeUserProfile");

const DS_KEY = "fakeUserProfile_data";
const DS_ENABLED = "fakeUserProfile_enabled";
const LS_KEY_DATA = "FakeUP_data";
const LS_KEY_ENABLED = "FakeUP_enabled";

const CONTENT_CDN = "https://cdn.discordapp.com/assets/content";

export interface TieredBadge {
    name: string;
    threshold: number;
    icon: string;
}

export const STREAMING_TIERS: TieredBadge[] = [
    { name: "Newcomer", threshold: 1, icon: `${CONTENT_CDN}/c56b451e3bf04181182c2529e9bd3659e569ea80f582858090007f0752401b38.svg` },
    { name: "Fledgling", threshold: 5, icon: `${CONTENT_CDN}/2e25ba794f6f371ea0f52eb2d3c8fb2b04094a56f388515e13a9bd6d7949a018.svg` },
    { name: "Breakout", threshold: 20, icon: `${CONTENT_CDN}/4e847b4dca20fbf1c56d3a47cac3c9204f02113c9d5a270ebebdf12909c75848.svg` },
    { name: "Standout", threshold: 75, icon: `${CONTENT_CDN}/27d0e6939f13dcf113243fc9eac642b15e9764ad891e06c5ed78d45a17678582.svg` },
    { name: "Trendsetter", threshold: 150, icon: `${CONTENT_CDN}/af681483be2035f14b0f2bfe2e25a8944c97149172938888ca1008edbe037aad.svg` },
    { name: "Headliner", threshold: 300, icon: `${CONTENT_CDN}/e69a0c86a476c9782ea1d3e7b5ba308eec3d9d6a3eae6ab8af3180f67d16b468.svg` },
    { name: "Star", threshold: 500, icon: `${CONTENT_CDN}/06b6206db966635cf626651bdb94eacce5a23ab05dc7f600f7d31aa482b2058c.svg` },
    { name: "Sensation", threshold: 1000, icon: `${CONTENT_CDN}/1a3b9120ecd64c342083c37980b225d29ebf4544da6ab546c9268f87904c9dfe.svg` },
    { name: "Visionary", threshold: 2000, icon: `${CONTENT_CDN}/85f714b90ed3ceb1e00e1f2069bf3ebd564962fa940c92540061537a045e54ab.svg` },
    { name: "Phenomenon", threshold: 5000, icon: `${CONTENT_CDN}/61331d04b7a9542b38bfa59583360c0b9b93c6496a04f99c0ab37fa1d83ec58a.svg` }
];

export const GAME_TIME_TIERS: TieredBadge[] = [
    { name: "Casual", threshold: 1, icon: `${CONTENT_CDN}/b75fcc4dd1c65dfd4169a203e21023453fd6fe853c9b5c1fd839781fda98e80d.svg` },
    { name: "Recreational", threshold: 5, icon: `${CONTENT_CDN}/f0f32cb2a0003475e443b76a7a2baf454356953ecb84195c7a08c3ce2fd95b70.svg` },
    { name: "Dedicated", threshold: 20, icon: `${CONTENT_CDN}/e0c82f41bcad94a2a52713800fbef7687d0d2c6a6066b09d5e5876156d086e1a.svg` },
    { name: "Committed", threshold: 75, icon: `${CONTENT_CDN}/16f2aeb7465c99efce4d67d9333e3ddcf7435d6e60d2f5f93dc0c07bc7c5a69b.svg` },
    { name: "Serious", threshold: 150, icon: `${CONTENT_CDN}/ba26e83fa68189b41837184e38706f41c288dd29ffba266035d1a5ad9adbae22.svg` },
    { name: "Devoted", threshold: 300, icon: `${CONTENT_CDN}/851b194288f1913ece6c8d99976519e48210580d6f42d994f21e37801611ad54.svg` },
    { name: "Seasoned", threshold: 500, icon: `${CONTENT_CDN}/8b10f5c0c30abbd521be5afc2e0dd4ec6da18bfbc689f06d93a51d06577cd84a.svg` },
    { name: "Ironclad", threshold: 1000, icon: `${CONTENT_CDN}/d705628490898f2cc22d669cf8b415bc03fed1ddaf98a2a8cbd97442a509293c.svg` },
    { name: "Unshakeable", threshold: 2000, icon: `${CONTENT_CDN}/2bddcbc9f9959dab805eb7196c8112ce9dc68b09766c8193ab499b1870e44ac7.svg` },
    { name: "Eternal", threshold: 5000, icon: `${CONTENT_CDN}/457ce4e657f0ced23197891cc3d75b7de29cafa065cdb8cbb81060ac0e63b07f.svg` }
];

export const GAME_VARIETY_TIERS: TieredBadge[] = [
    { name: "Sampler", threshold: 2, icon: `${CONTENT_CDN}/ed18d5976c01a4ea19f5a13af08f0547582405cbe48b098b0822e352b8e0a822.svg` },
    { name: "Dabbler", threshold: 5, icon: `${CONTENT_CDN}/e450d5279537db06ee47a104af520b884adaa7ffc3ef2627157526bf1c58e840.svg` },
    { name: "Enthusiast", threshold: 10, icon: `${CONTENT_CDN}/158a9d91b8ca9e96d4afeee38cd640fc51483a8196edb9af0c26e44727acafae.svg` },
    { name: "Ranger", threshold: 15, icon: `${CONTENT_CDN}/9e491942070007f64011ae4fc478926b96433698c07621fc43bafdd5efe83912.svg` },
    { name: "Explorer", threshold: 20, icon: `${CONTENT_CDN}/e25fc55814262150e154ddb1a2b55fc5ed8ed5ba2ff1a22a33d4a41e651e370a.svg` },
    { name: "Adventurer", threshold: 30, icon: `${CONTENT_CDN}/542d5277e0001ea738d5eb57b247dcab9ce6e0c29493d5892203f6258fde55b9.svg` },
    { name: "Voyager", threshold: 40, icon: `${CONTENT_CDN}/082e693cb9ce98b81af618978d449409efc6522b061bc0eac6e88a949fd888c6.svg` },
    { name: "Maverick", threshold: 60, icon: `${CONTENT_CDN}/6fc242e9e8259c471a5e4599cd09af5476e622a572ff235883173913bf506103.svg` },
    { name: "Polymath", threshold: 80, icon: `${CONTENT_CDN}/be9a4d119b8e0d7fc1df7e5a12081332637cb9c978a90377cb9c930500b2fbe6.svg` },
    { name: "Universalist", threshold: 100, icon: `${CONTENT_CDN}/fcc34d343451505c642f3397cec2669a2de3a4a410fb968f794b3a1a0dcd1728.svg` }
];

const COLLECTIBLES_CDN = "https://cdn.discordapp.com/media/v1/collectibles-shop";

function buildProfileEffectConfig(profile: ManualProfileData): any {
    const id = profile.profileEffectId;
    if (!id) return undefined;
    const asset = profile.profileEffectAsset || id;
    const src = `${COLLECTIBLES_CDN}/${asset}/static`;
    return {
        skuId: id,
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

export const manualBadgeFlags = {
    DiscordStaff: 1 << 0,
    PartneredServerOwner: 1 << 1,
    HypeSquadEvents: 1 << 2,
    DiscordBugHunter: 1 << 3,
    HypeSquadBravery: 1 << 6,
    HypeSquadBrilliance: 1 << 7,
    HypeSquadBalance: 1 << 8,
    EarlySupporter: 1 << 9,
    GoldenDiscordBugHunter: 1 << 14,
    EarlyVerifiedBotDeveloper: 1 << 17,
    ModeratorProgramsAlumni: 1 << 18,
    ActiveDeveloper: 1 << 22,
} as const;

export type FlairType = "none" | "app" | "verifiedApp" | "official";

export const VERIFIED_BOT_FLAG = 1 << 16;

export interface ManualProfileData {
    id: string;
    username: string;
    globalName: string;
    discriminator: string;
    bio: string;
    pronouns: string;
    accentColor: string;
    accentColor2: string;
    avatarDataUrl: string;
    bannerDataUrl: string;
    avatarHash: string;
    bannerHash: string;
    publicFlags: number;
    premiumType: number;
    bot: boolean;
    nitro: boolean;
    nitroLevel: number;
    boostMonths: number;
    flair: FlairType;
    showAccountAgeBadge: boolean;
    gameTimeHours: number;
    streamHours: number;
    gameVarietyCount: number;
    giftingBadgeIds: string[];
    avatarDecoration: string;
    decorationAsset: string;
    nameplateAsset: string;
    nameplateSkuId: string;
    nameplatePalette: string;
    nameplateLabel: string;
    profileEffectId: string;
    profileEffectAsset: string;
    createdAt: string;
    email: string;
    phone: string;
    statusText: string;
    statusEmojiId: string;
    statusEmojiName: string;
    statusEmojiAnimated: boolean;
    customBadgeIds: string[];
    oldName: string;
    copiedUserId: string;
}

export interface CachedTarget {
    id: string;
    user: User;
    profile: any;
    fetchedAt: number;
    manual?: boolean;
    manualProfile?: ManualProfileData;
}

let cached: CachedTarget | null = null;
const subscribers = new Set<() => void>();

let storedManualProfile: ManualProfileData = getDefaultManualProfile();
let storedEnabled = false;

function notify() {
    for (const fn of subscribers) {
        try { fn(); } catch (e) { logger.error("subscriber failed", e); }
    }
}

export function subscribe(fn: () => void) {
    subscribers.add(fn);
    return () => { subscribers.delete(fn); };
}

export function getCachedTarget() {
    return cached;
}

export function clearTarget() {
    cached = null;
    settings.store.targetId = "";
    settings.store.spoofActive = false;
    storedManualProfile = getDefaultManualProfile();
    storedEnabled = false;
    saveDataSync(getDefaultManualProfile(), false);
    DataStore.set(DS_KEY, getDefaultManualProfile()).catch(() => { });
    DataStore.set(DS_ENABLED, false).catch(() => { });
    notify();
}

export function makeDateForUser(userId: string, totalMonths: number): Date {
    const validMonths = Number.isFinite(totalMonths) ? totalMonths : 1;
    let hash = 0;
    const strId = String(userId || "");
    for (let i = 0; i < strId.length; i++) {
        hash = ((hash << 5) - hash + strId.charCodeAt(i)) | 0;
    }
    const seed = Math.abs(hash);
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() - validMonths, 1);
    const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(((seed % maxDay) + 1));
    return target;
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

function getDefaultManualProfile(): ManualProfileData {
    return {
        id: "",
        username: "",
        globalName: "",
        discriminator: "0",
        bio: "",
        pronouns: "",
        accentColor: "",
        accentColor2: "",
        avatarDataUrl: "",
        bannerDataUrl: "",
        avatarHash: "manual-avatar",
        bannerHash: "manual-banner",
        publicFlags: 0,
        premiumType: 0,
        bot: false,
        nitro: false,
        nitroLevel: -1,
        boostMonths: -1,
        flair: "none",
        showAccountAgeBadge: true,
        gameTimeHours: -1,
        streamHours: -1,
        gameVarietyCount: -1,
        giftingBadgeIds: [],
        avatarDecoration: "",
        decorationAsset: "",
        nameplateAsset: "",
        nameplateSkuId: "",
        nameplatePalette: "",
        nameplateLabel: "",
        profileEffectId: "",
        profileEffectAsset: "",
        createdAt: "",
        email: "",
        phone: "",
        statusText: "",
        statusEmojiId: "",
        statusEmojiName: "",
        statusEmojiAnimated: false,
        customBadgeIds: [],
        oldName: "",
        copiedUserId: "",
    };
}

function saveDataSync(data: ManualProfileData, enabled: boolean) {
    try {
        localStorage.setItem(LS_KEY_DATA, JSON.stringify(data));
        localStorage.setItem(LS_KEY_ENABLED, enabled ? "1" : "0");
    } catch { }
}

function loadDataSync() {
    try {
        const raw = localStorage.getItem(LS_KEY_DATA);
        const en = localStorage.getItem(LS_KEY_ENABLED);
        if (raw) {
            try { storedManualProfile = JSON.parse(raw); } catch { storedManualProfile = getDefaultManualProfile(); }
        } else {
            storedManualProfile = getDefaultManualProfile();
        }
        storedEnabled = en === "1";
    } catch {
        storedManualProfile = getDefaultManualProfile();
        storedEnabled = false;
    }
}

export async function loadData() {
    try {
        const d = await DataStore.get(DS_KEY) as ManualProfileData | null;
        const e = await DataStore.get(DS_ENABLED) as boolean | null;
        if (d !== null && typeof d === "object" && Object.keys(d).length > 0) {
            storedManualProfile = d;
            saveDataSync(d, true);
        } else {
            loadDataSync();
            if (storedManualProfile && Object.keys(storedManualProfile).length > 0 && storedManualProfile.username) {
                DataStore.set(DS_KEY, storedManualProfile).catch(() => { });
                DataStore.set(DS_ENABLED, true).catch(() => { });
            }
        }
        if (e !== null) {
            storedEnabled = e === true;
            settings.store.spoofActive = e === true;
        }
        saveDataSync(storedManualProfile, storedEnabled);
    } catch {
        loadDataSync();
    }
}

export function getManualProfile(): ManualProfileData {
    return {
        ...getDefaultManualProfile(),
        ...storedManualProfile,
    };
}

function parseAccentColor(value: unknown): number | null {
    if (value == null || value === "") return null;
    const n = typeof value === "number" ? value : Number(value as string);
    return Number.isFinite(n) && n >= 0 && n <= 0xffffff ? n : null;
}

function applyFlair(profile: ManualProfileData, target: Record<string, any>) {
    switch (profile.flair) {
        case "app":
            target.bot = true;
            break;
        case "verifiedApp":
            target.bot = true;
            target.flags = (target.flags ?? 0) | VERIFIED_BOT_FLAG;
            target.publicFlags = (target.publicFlags ?? 0) | VERIFIED_BOT_FLAG;
            break;
        case "official":
            target.system = true;
            target.bot = true;
            break;
    }
}

function createManualUser(profile: ManualProfileData): User {
    const me = UserStore.getCurrentUser();
    const id = profile.id || me?.id || "";
    const base = me && id === me.id ? me : (UserStore.getUser(id) || me);

    const user = {
        id,
        username: profile.username || (base as any)?.username || "unknown",
        globalName: profile.globalName || (base as any)?.globalName || null,
        discriminator: profile.discriminator || (base as any)?.discriminator || "0",
        avatar: profile.avatarDataUrl ? profile.avatarHash : ((base as any)?.avatar ?? null),
        banner: profile.bannerDataUrl ? profile.bannerHash : ((base as any)?.banner ?? null),
        publicFlags: profile.publicFlags || (base as any)?.publicFlags || 0,
        flags: profile.publicFlags || (base as any)?.flags || 0,
        premiumType: profile.premiumType || (base as any)?.premiumType || 0,
        accentColor: parseAccentColor(profile.accentColor) ?? ((base as any)?.accentColor ?? null),
        usernameNormalized: (profile.username || (base as any)?.username || "").toLowerCase(),
        bot: profile.bot || (base as any)?.bot || false,
        avatarDecorationData: (profile.avatarDecoration || profile.decorationAsset)
            ? { asset: profile.avatarDecoration || profile.decorationAsset, skuId: profile.avatarDecoration || profile.decorationAsset, animated: (profile.avatarDecoration || profile.decorationAsset).startsWith("a_") }
            : ((base as any)?.avatarDecorationData ?? undefined),
        collectibles: profile.nameplateAsset
            ? {
                nameplate: {
                    asset: profile.nameplateAsset,
                    skuId: profile.nameplateSkuId || profile.nameplateAsset,
                    palette: profile.nameplatePalette || undefined,
                    label: profile.nameplateLabel || undefined,
                    type: 2,
                    expires_at: null,
                },
            }
            : ((base as any)?.collectibles ?? null),
        createdAt: (() => {
            if (profile.createdAt) {
                const dateStr = profile.createdAt.includes("T") ? profile.createdAt : profile.createdAt + "T12:00:00Z";
                const d = new Date(dateStr);
                if (!isNaN(d.getTime())) return d;
            }
            return (base as any)?.createdAt ?? new Date(SnowflakeUtils.extractTimestamp(id));
        })(),
        premiumSince: profile.premiumType > 0
            ? makeDateForUser(id, [1, 3, 6, 12, 24, 36, 60, 72][profile.nitroLevel] ?? 1)
            : ((base as any)?.premiumSince ?? undefined),
        premiumGuildSince: profile.boostMonths >= 0
            ? makeDateForUser(id, [1, 2, 3, 6, 9, 12, 15, 18, 24][profile.boostMonths] ?? 1)
            : ((base as any)?.premiumGuildSince ?? undefined),
    } as unknown as User;

    applyFlair(profile, user as unknown as Record<string, any>);

    return user;
}

function createManualTarget(profile: ManualProfileData): CachedTarget {
    const user = createManualUser(profile);
    const me = UserStore.getCurrentUser();
    const id = profile.id || me?.id || "";
    const realProfile = (UserProfileStore.getUserProfile(id) ?? {}) as any;

    const accentColor = parseAccentColor(profile.accentColor) ?? (realProfile.accentColor ?? null);
    const accentColor2 = parseAccentColor(profile.accentColor2);
    const themeColors = accentColor != null ? [accentColor, accentColor2 ?? accentColor] : undefined;

    const hasNitro = profile.premiumType > 0 || (realProfile.premiumType ?? 0) > 0;
    const { nitroLevel } = profile;
    const NITRO_M = [1, 3, 6, 12, 24, 36, 60, 72];
    const premiumSince = hasNitro
        ? (profile.premiumType > 0 ? makeDateForUser(id, NITRO_M[nitroLevel] ?? 1) : (realProfile.premiumSince ?? null))
        : null;

    const BOOST_M = [1, 2, 3, 6, 9, 12, 15, 18, 24];
    const premiumGuildSince = profile.boostMonths >= 0
        ? makeDateForUser(id, BOOST_M[profile.boostMonths] ?? 1)
        : (realProfile.premiumGuildSince ?? null);

    return {
        id,
        user,
        profile: {
            userId: id,
            bio: profile.bio || realProfile.bio || null,
            pronouns: profile.pronouns || realProfile.pronouns || null,
            accentColor,
            themeColors,
            banner: profile.bannerDataUrl ? profile.bannerHash : (realProfile.banner ?? (user as any).banner ?? null),
            premiumType: profile.premiumType || realProfile.premiumType || 0,
            premiumSince,
            premiumGuildSince,
            publicFlags: profile.publicFlags || (user as any).publicFlags || 0,
            badges: realProfile.badges ?? [],
            userProfile: {
                displayName: profile.globalName || (user as any).globalName || (user as any).username,
                bio: profile.bio || realProfile.bio || null,
                pronouns: profile.pronouns || realProfile.pronouns || null,
            },
            avatarDecorationData: (profile.avatarDecoration || profile.decorationAsset)
                ? { asset: profile.avatarDecoration || profile.decorationAsset, skuId: profile.avatarDecoration || profile.decorationAsset, animated: (profile.avatarDecoration || profile.decorationAsset).startsWith("a_") }
                : undefined,
            profileEffect: buildProfileEffectConfig(profile),
            profileEffectId: profile.profileEffectId || undefined,
            profileEffectExpiresAt: profile.profileEffectId ? null : undefined,
            connectedAccounts: realProfile.connectedAccounts ?? undefined,
            legacyApplications: realProfile.legacyApplications ?? undefined,
            applicationRoleConnections: realProfile.applicationRoleConnections ?? undefined,
        },
        fetchedAt: Date.now(),
        manual: true,
        manualProfile: profile,
    };
}

export function saveManualProfile(profile: ManualProfileData): CachedTarget {
    storedManualProfile = profile;
    saveDataSync(profile, true);
    DataStore.set(DS_KEY, profile).catch(() => { });
    DataStore.set(DS_ENABLED, true).catch(() => { });
    settings.store.targetMode = "manual";
    cached = createManualTarget(profile);
    settings.store.targetId = profile.id;
    notify();
    return cached;
}

export async function loadTarget(targetId: string): Promise<CachedTarget> {
    let user = UserStore.getUser(targetId);
    if (!user) {
        try {
            user = await UserUtils.getUser(targetId);
        } catch (e) {
            logger.warn("Failed to fetch user", e);
            throw new Error("Could not load that user. Check the ID.");
        }
    }
    if (!user) throw new Error("Could not load that user. Check the ID.");

    let profile: any = null;
    try {
        profile = await fetchUserProfile(targetId, undefined, false);
    } catch (e) {
        logger.debug("Failed to fetch profile, falling back to user only", e);
        profile = UserProfileStore.getUserProfile(targetId);
    }

    user = UserStore.getUser(targetId) ?? user;
    const fetchedUser = profile?.user ?? null;
    if (fetchedUser?.collectibles != null && (user as any).collectibles == null) {
        try {
            Object.defineProperty(user, "collectibles", {
                value: fetchedUser.collectibles,
                writable: true,
                enumerable: true,
                configurable: true,
            });
        } catch { /* ignore */ }
    }

    cached = {
        id: targetId,
        user,
        profile,
        fetchedAt: Date.now(),
    };
    settings.store.targetId = targetId;
    notify();
    return cached;
}

export function restoreStoredTarget(): CachedTarget | null {
    if (settings.store.targetMode === "manual") {
        const profile = getManualProfile();
        if (!profile.id || !profile.username) return null;
        cached = createManualTarget(profile);
        return cached;
    }

    if (settings.store.targetMode === "lookup" && settings.store.targetId) {
        if (cached && cached.id === settings.store.targetId) return cached;
        return null;
    }

    return null;
}

export function isCurrentUser(userId: string | undefined): boolean {
    if (!userId) return false;
    const me = UserStore.getCurrentUser();
    return !!me && me.id === userId;
}

export function restoreManualProfileIfNeeded(): boolean {
    if (cached) return true;
    if (settings.store.targetMode !== "manual") return false;
    const profile = getManualProfile();
    if (!profile.id || !profile.username) return false;
    cached = createManualTarget(profile);
    notify();
    return true;
}

export function isActive(): boolean {
    return !!settings.store.spoofActive && !!cached;
}

export function setEnabled(value: boolean) {
    settings.store.spoofActive = value;
    storedEnabled = value;
    saveDataSync(storedManualProfile, value);
    DataStore.set(DS_ENABLED, value).catch(() => { });
    notify();
}

export const settings = definePluginSettings({
    spoofActive: {
        type: OptionType.BOOLEAN,
        description: "Whether the spoof is currently active.",
        default: false,
    },
    targetId: {
        type: OptionType.STRING,
        description: "User ID to impersonate visually.",
        default: "",
    },
    targetMode: {
        type: OptionType.SELECT,
        description: "Whether to spoof a fetched Discord user or a fully manual profile.",
        options: [
            { label: "Lookup user", value: "lookup", default: true },
            { label: "Manual profile", value: "manual" },
        ],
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
    },
    spoofActivities: {
        type: OptionType.BOOLEAN,
        description: "Mirror the target's connected accounts and game collection.",
        default: true,
    },
    spoofStatus: {
        type: OptionType.BOOLEAN,
        description: "Show the manual profile's custom status (text + emoji) locally.",
        default: true,
    },
    spoofNameplate: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen nameplate onto your client-side profile.",
        default: true,
    },
    spoofProfileEffect: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen profile effect onto your client-side profile.",
        default: true,
    },
});
