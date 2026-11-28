/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { User } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import { GuildMemberStore, IconUtils, UserProfileStore, UserStore } from "@webpack/common";

import { enqueueEncryptedBadgeLookup } from "../badges/encryptedBadges";
import type { PersonalProfileCosmetics, SharedNameStyle } from "./cosmeticsModel";
import {
    getCosmeticsOwnerId,
    getVisibleSharedCosmetics,
    getVisibleSharedNameStyle,
    startPersonalCosmetics,
    stopPersonalCosmetics,
} from "./personalCosmetics";

const GOOGLE_FONTS_URL = "https://fonts.googleapis.com/css2?family=Cherry+Bomb+One&family=Chicle&family=MedievalSharp&family=MuseoModerno:wght@400;600;700&family=Nosifer&family=Pixelify+Sans:wght@400;600;700&family=Zilla+Slab:wght@400;600;700&display=swap";
const SHARED_FONT_LINK_ID = "testcord-shared-name-style-fonts";

const DisplayNameFonts: any = findByPropsLazy("DEFAULT", "CHERRY_BOMB", "CHICLE", "MUSEO_MODERNO");
const DisplayNameEffects: any = findByPropsLazy("SOLID", "GRADIENT", "NEON", "TOON", "POP", "GLOW", "PRISM", "GUMMY");

const profileCache = new WeakMap<object, { cosmetics: PersonalProfileCosmetics; merged: any; }>();
const userCache = new WeakMap<object, { cosmetics?: PersonalProfileCosmetics; nameStyle?: SharedNameStyle; merged: any; }>();
const memberCache = new WeakMap<object, { nameStyle: SharedNameStyle; merged: any; }>();

let running = false;
let inProfileWrap = false;
let inUserWrap = false;
let inMemberWrap = false;

let originalGetUserProfile: typeof UserProfileStore.getUserProfile | null = null;
let originalGetUser: typeof UserStore.getUser | null = null;
let originalGetMember: typeof GuildMemberStore.getMember | null = null;
let originalGetUserBannerURL: typeof IconUtils.getUserBannerURL | null = null;

function ensureSharedFontsLoaded() {
    if (typeof document === "undefined") return;
    if (document.getElementById(SHARED_FONT_LINK_ID) || document.getElementById("testcord-name-style-fonts")) return;
    const link = document.createElement("link");
    link.id = SHARED_FONT_LINK_ID;
    link.rel = "stylesheet";
    link.href = GOOGLE_FONTS_URL;
    document.head.appendChild(link);
}

function unloadSharedFonts() {
    if (typeof document === "undefined") return;
    document.getElementById(SHARED_FONT_LINK_ID)?.remove();
}

export function resolveSharedFontId(fontKey?: string): number {
    try {
        if (DisplayNameFonts) {
            switch (fontKey) {
                case "tempo": return DisplayNameFonts.ZILLA_SLAB ?? 1;
                case "sakura": return DisplayNameFonts.CHERRY_BOMB ?? 2;
                case "jellybean": return DisplayNameFonts.CHICLE ?? DisplayNameFonts.MONKEY_BARS ?? 3;
                case "modern": return DisplayNameFonts.MUSEO_MODERNO ?? 4;
                case "medieval": return DisplayNameFonts.NEO_CASTEL ?? 5;
                case "8bit": return DisplayNameFonts.MAINFRAME ?? 6;
                case "vampyre": return DisplayNameFonts.HEADBANG ?? DisplayNameFonts.SINISTRE ?? 7;
                case "gg-sans":
                default: return DisplayNameFonts.DEFAULT ?? 0;
            }
        }
    } catch { }
    switch (fontKey) {
        case "tempo": return 1;
        case "sakura": return 2;
        case "jellybean": return 3;
        case "modern": return 4;
        case "medieval": return 5;
        case "8bit": return 6;
        case "vampyre": return 7;
        default: return 0;
    }
}

export function resolveSharedEffectId(effectKey?: string): number {
    try {
        if (DisplayNameEffects) {
            switch (effectKey) {
                case "gradient": return DisplayNameEffects.GRADIENT ?? 1;
                case "neon": return DisplayNameEffects.NEON ?? 2;
                case "toon": return DisplayNameEffects.TOON ?? 3;
                case "pop": return DisplayNameEffects.POP ?? 4;
                case "glow": return DisplayNameEffects.GLOW ?? 5;
                case "prism": return DisplayNameEffects.PRISM ?? 6;
                case "gummy": return DisplayNameEffects.GUMMY ?? 7;
                case "solid":
                default: return DisplayNameEffects.SOLID ?? 0;
            }
        }
    } catch { }
    switch (effectKey) {
        case "gradient": return 1;
        case "neon": return 2;
        case "toon": return 3;
        case "pop": return 4;
        case "glow": return 5;
        case "prism": return 6;
        case "gummy": return 7;
        default: return 0;
    }
}

export function buildDiscordDisplayNameStyles(style: SharedNameStyle): { fontId: number; effectId: number; colors: number[]; } | null {
    const font = style.font ?? "gg-sans";
    const effect = style.effect ?? "solid";
    let colors = Array.isArray(style.colors) ? style.colors.slice(0, 2) : [];

    if (font === "gg-sans" && effect === "solid" && colors.length === 0) {
        return null;
    }

    // Discord requires non-empty colors for non-solid effects to render properly.
    if (colors.length === 0 && effect !== "solid") {
        colors = [0xff007f, 0x00f0ff];
    }

    if (font !== "gg-sans") {
        ensureSharedFontsLoaded();
    }

    return {
        fontId: resolveSharedFontId(font),
        effectId: resolveSharedEffectId(effect),
        colors,
    };
}

function buildAvatarDecorationPresetUrl(asset: string, canAnimate?: boolean): string {
    const isAnimated = asset.startsWith("a_");
    if (isAnimated && canAnimate) {
        return `https://cdn.discordapp.com/avatar-decoration-presets/${asset}.png?passthrough=true`;
    }
    const staticAsset = asset.replace(/^a_/, "");
    return `https://cdn.discordapp.com/avatar-decoration-presets/${staticAsset}.png?passthrough=false`;
}

function cloneWithPrototype<T extends object>(source: T, overrides: Record<string, unknown>): T {
    return Object.create(Object.getPrototypeOf(source), {
        ...Object.getOwnPropertyDescriptors(source),
        ...Object.getOwnPropertyDescriptors(overrides),
    });
}

function applySharedCosmeticsToProfile(profile: any, cosmetics: PersonalProfileCosmetics): any {
    const cached = profileCache.get(profile);
    if (cached && cached.cosmetics === cosmetics) {
        return cached.merged;
    }

    const overrides: Record<string, any> = {};
    let changed = false;

    if (cosmetics.themeColors) {
        overrides.themeColors = cosmetics.themeColors;
        overrides.premiumType = Math.max(Number(profile.premiumType ?? 0), 2);
        changed = true;
    }
    if (cosmetics.accentColor !== undefined) {
        overrides.accentColor = cosmetics.accentColor;
        changed = true;
    }
    if (cosmetics.banner) {
        overrides.banner = cosmetics.banner;
        overrides.premiumType = Math.max(Number(profile.premiumType ?? 0), 2);
        changed = true;
    }
    if (cosmetics.profileEffect) {
        overrides.profileEffect = cosmetics.profileEffect;
        overrides.profileEffectId = cosmetics.profileEffect.skuId;
        overrides.profileEffectExpiresAt = null;
        changed = true;
    }
    if (cosmetics.profileFrame) {
        overrides.profileFrame = {
            ...cosmetics.profileFrame,
            ...(cosmetics.profileFrame.innerWidth !== undefined ? { inner_width: cosmetics.profileFrame.innerWidth } : {}),
            ...(cosmetics.profileFrame.overflowTop !== undefined ? { overflow_top: cosmetics.profileFrame.overflowTop } : {}),
            ...(cosmetics.profileFrame.overflowBottom !== undefined ? { overflow_bottom: cosmetics.profileFrame.overflowBottom } : {}),
            ...(cosmetics.profileFrame.overflowHorizontal !== undefined ? { overflow_horizontal: cosmetics.profileFrame.overflowHorizontal } : {}),
        };
        changed = true;
    }
    if (cosmetics.avatarDecoration) {
        overrides.avatarDecorationData = {
            asset: cosmetics.avatarDecoration.asset,
            skuId: cosmetics.avatarDecoration.skuId,
            animated: cosmetics.avatarDecoration.animated ?? cosmetics.avatarDecoration.asset.startsWith("a_"),
        };
        changed = true;
    }
    if (cosmetics.nameplate) {
        overrides.collectibles = {
            ...(profile.collectibles ?? {}),
            nameplate: {
                asset: cosmetics.nameplate.asset,
                skuId: cosmetics.nameplate.skuId,
                palette: cosmetics.nameplate.palette,
                label: cosmetics.nameplate.label,
                type: 2,
                expires_at: null,
            },
        };
        changed = true;
    }

    if (!changed) return profile;

    const origSubProfile = profile.userProfile ?? profile.user_profile;
    if (origSubProfile && typeof origSubProfile === "object") {
        const nextSub = { ...origSubProfile };
        if ("themeColors" in overrides) {
            nextSub.themeColors = overrides.themeColors;
            nextSub.theme_colors = overrides.themeColors;
        }
        if ("accentColor" in overrides) {
            nextSub.accentColor = overrides.accentColor;
            nextSub.accent_color = overrides.accentColor;
        }
        if ("banner" in overrides) {
            nextSub.banner = overrides.banner;
        }
        if ("profileEffect" in overrides) {
            nextSub.profileEffect = overrides.profileEffect;
            nextSub.profile_effect = overrides.profileEffect;
        }
        if ("profileFrame" in overrides) {
            nextSub.profileFrame = overrides.profileFrame;
            nextSub.profile_frame = overrides.profileFrame;
        }
        overrides.userProfile = nextSub;
        overrides.user_profile = nextSub;
    }

    const merged = cloneWithPrototype(profile, overrides);
    profileCache.set(profile, { cosmetics, merged });
    return merged;
}

function applySharedCosmeticsToUser(user: any, cosmetics?: PersonalProfileCosmetics, nameStyle?: SharedNameStyle): any {
    const cached = userCache.get(user);
    if (cached && cached.cosmetics === cosmetics && cached.nameStyle === nameStyle) {
        return cached.merged;
    }

    const overrides: Record<string, any> = {};
    let changed = false;

    if (cosmetics?.avatarDecoration) {
        overrides.avatarDecorationData = {
            asset: cosmetics.avatarDecoration.asset,
            skuId: cosmetics.avatarDecoration.skuId,
            animated: cosmetics.avatarDecoration.animated ?? cosmetics.avatarDecoration.asset.startsWith("a_"),
        };
        changed = true;
    }
    if (cosmetics?.nameplate) {
        overrides.collectibles = {
            ...(user.collectibles ?? {}),
            nameplate: {
                asset: cosmetics.nameplate.asset,
                skuId: cosmetics.nameplate.skuId,
                palette: cosmetics.nameplate.palette,
                label: cosmetics.nameplate.label,
                type: 2,
                expires_at: null,
            },
        };
        changed = true;
    }
    if (cosmetics?.accentColor !== undefined) {
        overrides.accentColor = cosmetics.accentColor;
        changed = true;
    }
    if (cosmetics?.banner) {
        overrides.banner = cosmetics.banner;
        changed = true;
    }
    if (nameStyle) {
        const displayNameStyles = buildDiscordDisplayNameStyles(nameStyle);
        if (displayNameStyles) {
            overrides.displayNameStyles = displayNameStyles;
            changed = true;
        }
    }

    if (!changed) return user;

    const merged = cloneWithPrototype(user, overrides);
    userCache.set(user, { cosmetics, nameStyle, merged });
    return merged;
}

function applySharedNameStyleToMember(member: any, nameStyle: SharedNameStyle): any {
    const cached = memberCache.get(member);
    if (cached && cached.nameStyle === nameStyle) {
        return cached.merged;
    }
    const displayNameStyles = buildDiscordDisplayNameStyles(nameStyle);
    if (!displayNameStyles) return member;
    const merged = cloneWithPrototype(member, { displayNameStyles });
    memberCache.set(member, { nameStyle, merged });
    return merged;
}

function emitCosmeticsStores(): void {
    try {
        UserProfileStore?.emitChange?.();
        UserStore?.emitChange?.();
        GuildMemberStore?.emitChange?.();
    } catch {
        // ignore store emit errors
    }
}

export default definePlugin({
    id: "CosmeticsAPI",
    name: "CosmeticsAPI",
    description: "Applies shared encrypted Testcord profile cosmetics and name styles from api.testcord.dev.",
    authors: [Devs.Ven],
    required: true,

    patches: [
        {
            find: ":\"SHOULD_LOAD\");",
            replacement: {
                match: /\i(?:\?)?\.getPreviewBanner\(\i,\i,\i\)(?=.{0,100}"COMPLETE")/,
                replace: "($self.bannerHook(arguments[0])??($&))"
            }
        },
        {
            find: "getAvatarDecorationURL:",
            replacement: {
                match: /(function \i\(\i\)\{)(?=[^{}]*let\{avatarDecoration)/,
                replace: "$1const vcTcSharedDeco=$self.getAvatarDecorationURL(arguments[0]);if(vcTcSharedDeco)return vcTcSharedDeco;"
            }
        },
    ],

    bannerHook({ displayProfile, user }: { displayProfile?: { userId?: string; }; user?: User; } = {}) {
        if (!running) return undefined;
        const userId = displayProfile?.userId ?? user?.id;
        if (!userId) return undefined;
        return getVisibleSharedCosmetics(userId)?.banner;
    },

    getAvatarDecorationURL(args?: { user?: User; avatarDecoration?: { asset?: string; }; canAnimate?: boolean; }) {
        if (!running || !args) return undefined;
        const userId = args.user?.id;
        if (!userId) return undefined;
        const deco = getVisibleSharedCosmetics(userId)?.avatarDecoration;
        if (!deco) return undefined;
        return buildAvatarDecorationPresetUrl(deco.asset, args.canAnimate);
    },

    flux: {
        LOGOUT() {
            stopPersonalCosmetics();
            startPersonalCosmetics(emitCosmeticsStores);
        },
        CONNECTION_OPEN() {
            const ownerId = getCosmeticsOwnerId();
            if (ownerId) {
                enqueueEncryptedBadgeLookup(ownerId);
            }
        },
    },

    start() {
        running = true;
        startPersonalCosmetics(emitCosmeticsStores);

        if (UserProfileStore?.getUserProfile && !originalGetUserProfile) {
            originalGetUserProfile = UserProfileStore.getUserProfile;
            UserProfileStore.getUserProfile = function (userId: string) {
                const profile = originalGetUserProfile!.apply(this, arguments as any);
                if (!running || !profile || inProfileWrap || !userId) return profile;
                inProfileWrap = true;
                try {
                    const cosmetics = getVisibleSharedCosmetics(userId);
                    return cosmetics ? applySharedCosmeticsToProfile(profile, cosmetics) : profile;
                } finally {
                    inProfileWrap = false;
                }
            };
        }

        if (UserStore?.getUser && !originalGetUser) {
            originalGetUser = UserStore.getUser;
            UserStore.getUser = function (userId: string) {
                const user = originalGetUser!.apply(this, arguments as any);
                if (!running || !user || inUserWrap || !userId) return user;
                inUserWrap = true;
                try {
                    const cosmetics = getVisibleSharedCosmetics(userId);
                    const nameStyle = getVisibleSharedNameStyle(userId);
                    if (!cosmetics && !nameStyle) return user;
                    return applySharedCosmeticsToUser(user, cosmetics, nameStyle);
                } finally {
                    inUserWrap = false;
                }
            };
        }

        if (GuildMemberStore?.getMember && !originalGetMember) {
            originalGetMember = GuildMemberStore.getMember;
            GuildMemberStore.getMember = function (guildId: string, userId: string) {
                const member = originalGetMember!.apply(this, arguments as any);
                if (!running || !member || inMemberWrap || !userId) return member;
                inMemberWrap = true;
                try {
                    const nameStyle = getVisibleSharedNameStyle(userId);
                    return nameStyle ? applySharedNameStyleToMember(member, nameStyle) : member;
                } finally {
                    inMemberWrap = false;
                }
            };
        }

        if (IconUtils?.getUserBannerURL && !originalGetUserBannerURL) {
            originalGetUserBannerURL = IconUtils.getUserBannerURL;
            IconUtils.getUserBannerURL = function (opts: { id?: string; banner?: string | null; } & Record<string, any>) {
                if (running && opts) {
                    if (opts.id) {
                        const sharedBanner = getVisibleSharedCosmetics(opts.id)?.banner;
                        if (sharedBanner) return sharedBanner;
                    }
                    if (
                        typeof opts.banner === "string"
                        && (opts.banner.startsWith("https://") || opts.banner.startsWith("data:image/"))
                    ) {
                        return opts.banner;
                    }
                }
                return originalGetUserBannerURL!.apply(this, arguments as any);
            };
        }
    },

    stop() {
        running = false;
        unloadSharedFonts();
        stopPersonalCosmetics();

        if (originalGetUserProfile && UserProfileStore) {
            UserProfileStore.getUserProfile = originalGetUserProfile;
            originalGetUserProfile = null;
        }
        if (originalGetUser && UserStore) {
            UserStore.getUser = originalGetUser;
            originalGetUser = null;
        }
        if (originalGetMember && GuildMemberStore) {
            GuildMemberStore.getMember = originalGetMember;
            originalGetMember = null;
        }
        if (originalGetUserBannerURL && IconUtils) {
            IconUtils.getUserBannerURL = originalGetUserBannerURL;
            originalGetUserBannerURL = null;
        }
    },
});
