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

export interface NitroBadgeLevel {
    key: string;
    name: string;
    label: string;
    milestone: string;
    months: number;
    rarity: number;
    icon: string;
    menuIcon: string;
    complexIcon: string;
    animatedIcon?: string;
}

// Discord's current Nitro catalog art. The popout and customizer deliberately use
// different assets; using the old badge-icons tenure set makes both look wrong.
export const NITRO_LEVELS: NitroBadgeLevel[] = [
    { key: "starter", name: "Starter", label: "Nitro", milestone: "", months: 0, rarity: 1, icon: "https://cdn.discordapp.com/badge-icons/7294f50817c5fe9fd98631d230ac2e5d.png", menuIcon: `${CONTENT_CDN}/f61ddf640d11d9bdfaf9de265eb862edf28986b659e545f293b54adf229433af.svg`, complexIcon: `${CONTENT_CDN}/a6c7aa95118d579d8a26d16b79cf5761a6fa95d3f4ec24c12907e32223e26a20.svg` },
    { key: "bronze", name: "Bronze", label: "Bronze (1 mo)", milestone: "1 month", months: 1, rarity: 2, icon: `${CONTENT_CDN}/05bee0b1bb4a1f9bfd4209f5d3a790b8cc02cecde73256eba3ecea751f1767f9.png`, menuIcon: `${CONTENT_CDN}/9226534d23ce85818ab0a768771c3083eaaa640c1ae5224b933945f0deefc310.svg`, complexIcon: `${CONTENT_CDN}/448f4eadeff74512c378c180dcbb686af9c9cd94dc6694d5180d34c7ed05ecc1.svg`, animatedIcon: `${CONTENT_CDN}/a0837200c383ca7b9e9b2e91358f6871ce8c7f3dd5ba98bbbb86305a205ac6ac.png` },
    { key: "silver", name: "Silver", label: "Silver (3 mo)", milestone: "3 months", months: 3, rarity: 2, icon: `${CONTENT_CDN}/ce00ed106a8f38879901531c00788820327ae1c33fa5a5838d61628f02583765.png`, menuIcon: `${CONTENT_CDN}/8b4b79fdb42105846a2f238bf24e64bc7ff7f1c8f5b1f23f33354eaf2be152b8.svg`, complexIcon: `${CONTENT_CDN}/b9a8bbb8b1efc9565d11061402662cc77dda584247d873d2302021a3253e4d0a.svg`, animatedIcon: `${CONTENT_CDN}/e97f6077a973b27a4abe03c0c3b0a52cb597beb6a048e84963e66ccd7c5b3f09.png` },
    { key: "gold", name: "Gold", label: "Gold (6 mo)", milestone: "6 months", months: 6, rarity: 2, icon: `${CONTENT_CDN}/6ecb8ab48a8abb284c3392dd956f8809fefca5f78c00e672454c16292051d576.png`, menuIcon: `${CONTENT_CDN}/8adb5e57de66f9e2bf9b764fb973a47fb3552466f0c32ed73b0f503c286abd98.svg`, complexIcon: `${CONTENT_CDN}/6fdeb3399fcded8ab71eb6e4940e8de94e653edf21edb74edd9899354919625d.svg`, animatedIcon: `${CONTENT_CDN}/1518ef16d0790bcc0d2a409db2e71a25d7b8726703150612a9b06b45219f4066.png` },
    { key: "platinum", name: "Platinum", label: "Platinum (12 mo)", milestone: "1 year", months: 12, rarity: 2, icon: `${CONTENT_CDN}/8506db9c753ce9205cccbfcc17c1a60d2ad517eec52dc6d4ae3bb5eec5233db6.png`, menuIcon: `${CONTENT_CDN}/79b503085598b92dba50758bca96744efd6255155eadf85a53f3b96e80cf1884.svg`, complexIcon: `${CONTENT_CDN}/c26c5facef36a5cb3be583f1fc127e9c02e91f4c765ae6070e91259a8c245bb3.svg`, animatedIcon: `${CONTENT_CDN}/cc06a548690262c78f8389f6efec9c70bad9f9ab42062b796da90639e98a0f92.png` },
    { key: "diamond", name: "Diamond", label: "Diamond (24 mo)", milestone: "2 years", months: 24, rarity: 3, icon: `${CONTENT_CDN}/4f8a09a0cb53da23542326685cd8786e989e654362edf844bfeb970f3da1aa00.png`, menuIcon: `${CONTENT_CDN}/75f77bbb354870ee41d9dd0973994e4f143fe429e418695c05e1530902b61dd5.svg`, complexIcon: `${CONTENT_CDN}/4532350c490989a448d09aab87c54924c6e7096acd5402feaf23984f75f3b6ee.svg`, animatedIcon: `${CONTENT_CDN}/5c8d9feecf9b0160e9eeb1081c10be271ad7a7df3c47e1b0b8b99af02288f9bc.png` },
    { key: "emerald", name: "Emerald", label: "Emerald (36 mo)", milestone: "3 years", months: 36, rarity: 3, icon: `${CONTENT_CDN}/397d0f42ea7745d64690105c939008f0b53c02d4d8b4bee1447c525d459db93f.png`, menuIcon: `${CONTENT_CDN}/1619408cf7b7dba0a006701e4bc6e407e6b39de092c5b77f6f9f78e94de78bf4.svg`, complexIcon: `${CONTENT_CDN}/9dda0fda371344b6d84248839a6acadd86a4749586f64056a58825b9dde24375.svg`, animatedIcon: `${CONTENT_CDN}/46e8d5a4a45dad7f45c494188397d3f59efc3a382f276cc5aee2eb404dbe10f1.png` },
    { key: "ruby", name: "Ruby", label: "Ruby (60 mo)", milestone: "5 years", months: 60, rarity: 5, icon: `${CONTENT_CDN}/615b989f8ef87e4f13521e9a78a23d2687ac9bba8a3a496d6c645002df94869b.png`, menuIcon: `${CONTENT_CDN}/21a7703be2d8407380960daa610d47299f4aeab889a1d1a615886771f669fa8a.svg`, complexIcon: `${CONTENT_CDN}/52b82fb00416531c5cf9840843f67c4ec2e1fd3318b03e61cc272167cab9a156.svg`, animatedIcon: `${CONTENT_CDN}/68f1ae1d703c96eb430767dfffe4357aeace5c503fe89fa03ea73e1c313f8cab.png` },
    { key: "opal", name: "Opal", label: "Opal (72+ mo)", milestone: "6+ years", months: 72, rarity: 5, icon: `${CONTENT_CDN}/0ea657f714e23f68c889d023035f9ea16ddf59acef5800ab95f041505aa7158d.png`, menuIcon: `${CONTENT_CDN}/6aa7b974e34694c46a1cdfff1778d4f033a6eb4ea1a000bc22d11860d3ed3215.svg`, complexIcon: `${CONTENT_CDN}/83549e3a5ac2555d3b2d0f9d2015bd11f144549464c3af0943c617617ee1bbff.svg`, animatedIcon: `${CONTENT_CDN}/c58e6f71e0d8336956b188961d65e7431eb3a2c2edc4709273ef9804a85343a5.png` },
];

export function replaceNitroDirectoryBadges(badges: any[], fakeNitro: any): any[] {
    const rest = badges.filter(b => b.badge_id !== 1);
    return fakeNitro ? [fakeNitro, ...rest] : rest;
}

export function buildNitroDirectoryBadge(base: any, levelIndex: number, since: Date): any {
    const index = Math.max(0, Math.min(NITRO_LEVELS.length - 1, levelIndex));
    const level = NITRO_LEVELS[index];
    const nativeTier = base?.tiers?.find((t: any) => t.key === level.key);
    const tier = {
        key: level.key,
        name: level.name,
        rarity: level.rarity,
        simple_icon_url: level.menuIcon,
        simple_icon_raster_url: level.icon,
        complex_icon_static_url: level.complexIcon,
        complex_icon_animated_url: level.animatedIcon,
        requirements: [{ progress_type: 1, threshold: level.months, unit: "months" }],
        milestone_text: level.milestone || undefined,
        ...nativeTier,
        owned: true,
    };
    const obtainedAt = since.toISOString();
    const tiers = base?.tiers?.length
        ? base.tiers.map((t: any, i: number) => ({ ...t, owned: i <= index }))
        : [tier];

    return {
        ...base,
        badge_id: 1,
        name: "Nitro",
        description: "Stay subscribed to Nitro to level up this badge.",
        leveling_instructions: "Unlock more levels the longer you have Nitro.",
        info_label: `Subscriber since ${since.getMonth() + 1}/${since.getDate()}/${String(since.getFullYear()).slice(-2)}`,
        rarity: tier.rarity,
        simple_icon_url: tier.simple_icon_url,
        simple_icon_raster_url: tier.simple_icon_raster_url,
        complex_icon_static_url: tier.complex_icon_static_url,
        complex_icon_animated_url: tier.complex_icon_animated_url,
        is_earnable: true,
        owned: true,
        hidden: false,
        obtained_at: obtainedAt,
        current_tier: level.key,
        next_tier: NITRO_LEVELS[index + 1]?.key,
        tier_obtained_at: { ...base?.tier_obtained_at, [level.key]: obtainedAt },
        tiers,
    };
}

export function buildNativeDirectoryBadge(
    base: any,
    directoryId: number,
    tierIndex = 0,
    overrides: { infoLabel?: string; obtainedAt?: string; } = {},
): any {
    if (!base) return undefined;
    const tiers = base.tiers ?? [];
    const index = Math.max(0, Math.min(Math.max(0, tiers.length - 1), tierIndex));
    const tier = tiers[index];
    return {
        ...base,
        badge_id: directoryId,
        owned: true,
        hidden: false,
        info_label: overrides.infoLabel ?? base.info_label,
        obtained_at: overrides.obtainedAt === "" ? null : overrides.obtainedAt ?? base.obtained_at,
        current_tier: tier?.key ?? base.current_tier,
        next_tier: tiers[index + 1]?.key ?? base.next_tier,
        simple_icon_url: tier?.simple_icon_url ?? base.simple_icon_url,
        simple_icon_raster_url: tier?.simple_icon_raster_url ?? base.simple_icon_raster_url,
        complex_icon_static_url: tier?.complex_icon_static_url ?? base.complex_icon_static_url,
        complex_icon_animated_url: tier?.complex_icon_animated_url ?? base.complex_icon_animated_url,
        tiers: tiers.length ? tiers.map((t: any, i: number) => ({ ...t, owned: i <= index })) : base.tiers,
    };
}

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
    if (profile.profileEffectConfig) return profile.profileEffectConfig;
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
    avatarDecorationSkuId?: string;
    nameplateAsset: string;
    nameplateSkuId: string;
    nameplatePalette: string;
    nameplateLabel: string;
    profileEffectId: string;
    profileEffectAsset: string;
    profileEffectConfig?: any;
    profileFrameConfig?: any;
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
        avatarDecorationSkuId: "",
        nameplateAsset: "",
        nameplateSkuId: "",
        nameplatePalette: "",
        nameplateLabel: "",
        profileEffectId: "",
        profileEffectAsset: "",
        profileEffectConfig: undefined,
        profileFrameConfig: undefined,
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
    const collectibles = [
        ...(profile.nameplateAsset ? [{ skuId: profile.nameplateSkuId || profile.nameplateAsset, type: 2 }] : []),
        ...(profile.profileEffectConfig ? [{ skuId: profile.profileEffectConfig.skuId ?? profile.profileEffectId, type: 1 }] : []),
        ...(profile.profileFrameConfig ? [{ skuId: profile.profileFrameConfig.skuId, type: 3 }] : []),
    ];

    const user = {
        id,
        username: profile.username || (base as any)?.username || "unknown",
        globalName: profile.globalName || (base as any)?.globalName || null,
        discriminator: profile.discriminator || (base as any)?.discriminator || "0",
        avatar: profile.avatarDataUrl ? profile.avatarHash : ((base as any)?.avatar ?? null),
        banner: profile.bannerDataUrl ? profile.bannerHash : ((base as any)?.banner ?? null),
        publicFlags: profile.publicFlags || (base as any)?.publicFlags || 0,
        flags: profile.publicFlags || (base as any)?.flags || 0,
        premiumType: profile.premiumType,
        accentColor: parseAccentColor(profile.accentColor) ?? ((base as any)?.accentColor ?? null),
        usernameNormalized: (profile.username || (base as any)?.username || "").toLowerCase(),
        bot: profile.bot || (base as any)?.bot || false,
        avatarDecorationData: (profile.avatarDecoration || profile.decorationAsset)
            ? { asset: profile.avatarDecoration || profile.decorationAsset, skuId: profile.avatarDecorationSkuId || profile.avatarDecoration || profile.decorationAsset, animated: (profile.avatarDecoration || profile.decorationAsset).startsWith("a_") }
            : ((base as any)?.avatarDecorationData ?? undefined),
        collectibles: collectibles.length ? collectibles : ((base as any)?.collectibles ?? null),
        createdAt: (() => {
            if (profile.createdAt) {
                const dateStr = profile.createdAt.includes("T") ? profile.createdAt : profile.createdAt + "T12:00:00Z";
                const d = new Date(dateStr);
                if (!isNaN(d.getTime())) return d;
            }
            return (base as any)?.createdAt ?? new Date(SnowflakeUtils.extractTimestamp(id));
        })(),
        premiumSince: profile.premiumType > 0
            ? makeDateForUser(id, NITRO_LEVELS[profile.nitroLevel]?.months ?? 0)
            : null,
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

    const hasNitro = profile.premiumType > 0;
    const premiumSince = hasNitro
        ? makeDateForUser(id, NITRO_LEVELS[profile.nitroLevel]?.months ?? 0)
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
            premiumType: profile.premiumType,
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
                ? { asset: profile.avatarDecoration || profile.decorationAsset, skuId: profile.avatarDecorationSkuId || profile.avatarDecoration || profile.decorationAsset, animated: (profile.avatarDecoration || profile.decorationAsset).startsWith("a_") }
                : undefined,
            profileEffect: buildProfileEffectConfig(profile),
            profileEffectId: profile.profileEffectId || undefined,
            profileEffectExpiresAt: profile.profileEffectId ? null : undefined,
            profileFrame: profile.profileFrameConfig,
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
    spoofAvatarDecoration: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen avatar decoration onto your client-side profile.",
        default: true,
        onChange: notify,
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
    spoofProfileFrame: {
        type: OptionType.BOOLEAN,
        description: "Mirror the chosen profile frame onto your client-side profile.",
        default: true,
        onChange: notify,
    },
});
