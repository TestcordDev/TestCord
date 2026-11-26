/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const NAME_STYLE_FONTS = [
    "gg-sans",
    "tempo",
    "sakura",
    "jellybean",
    "modern",
    "medieval",
    "8bit",
    "vampyre",
] as const;

export type NameStyleFontKey = (typeof NAME_STYLE_FONTS)[number];

export const NAME_STYLE_EFFECTS = [
    "solid",
    "gradient",
    "neon",
    "toon",
    "pop",
    "glow",
    "prism",
    "gummy",
] as const;

export type NameStyleEffectKey = (typeof NAME_STYLE_EFFECTS)[number];

export type CosmeticCategoryKey =
    | "theme"
    | "banner"
    | "avatarDecoration"
    | "nameplate"
    | "profileEffect"
    | "profileFrame"
    | "nameStyle";

export type CosmeticSelection = Record<CosmeticCategoryKey, boolean>;

export const DEFAULT_COSMETIC_SELECTION: CosmeticSelection = {
    theme: true,
    banner: true,
    avatarDecoration: true,
    nameplate: true,
    profileEffect: true,
    profileFrame: true,
    nameStyle: true,
};

export interface SharedAvatarDecoration {
    asset: string;
    skuId: string;
    animated?: boolean;
}

export interface SharedNameplate {
    asset: string;
    skuId: string;
    palette?: string;
    label?: string;
}

export interface SharedProfileEffectLayer {
    src: string;
    staticSrc?: string;
    reducedMotionSrc?: string;
    type?: number;
    loop?: boolean;
    height?: number;
    width?: number;
    duration?: number;
    start?: number;
    loopDelay?: number;
    position?: { x: number; y: number; };
    zIndex?: number;
    randomizedSources?: Array<{ src: string; }>;
}

export interface SharedProfileEffect {
    skuId: string;
    id?: string;
    title?: string;
    description?: string;
    accessibilityLabel?: string;
    animationType?: number;
    staticFrameSrc?: string;
    thumbnailPreviewSrc?: string;
    reducedMotionSrc?: string;
    effects?: SharedProfileEffectLayer[];
}

export interface SharedProfileFrame {
    skuId: string;
    asset?: string;
    label?: string;
    innerWidth?: number;
    overflowTop?: number;
    overflowBottom?: number;
    overflowHorizontal?: number;
    layers?: SharedProfileEffectLayer[];
}

export interface SharedNameStyle {
    font?: NameStyleFontKey;
    effect?: NameStyleEffectKey;
    colors?: number[];
    chatColor1?: string;
    chatColor2?: string;
}

export interface PersonalProfileCosmetics {
    version: 1;
    themeColors?: [number, number];
    accentColor?: number;
    banner?: string;
    avatarDecoration?: SharedAvatarDecoration;
    nameplate?: SharedNameplate;
    profileEffect?: SharedProfileEffect;
    profileFrame?: SharedProfileFrame;
    nameStyle?: SharedNameStyle;
}

const FONT_SET = new Set<string>(NAME_STYLE_FONTS);
const EFFECT_SET = new Set<string>(NAME_STYLE_EFFECTS);

const ALLOWED_MEDIA_HOSTS = new Set<string>([
    "cdn.discordapp.com",
    "media.discordapp.net",
    "images-ext-1.discordapp.net",
    "images-ext-2.discordapp.net",
    "i.imgur.com",
    "raw.githubusercontent.com",
    "avatars.githubusercontent.com",
    "testcord.dev",
    "api.testcord.dev",
    "git.testcord.dev",
    "cdn.jsdelivr.net",
    "files.catbox.moe",
    "usrbg.is-hardly.online",
]);

export const MAX_INLINE_DATA_URL_LENGTH = 12_000;
const RASTER_DATA_URL_RE = /^data:image\/(?:webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/i;

const ASSET_TOKEN_RE = /^[a-zA-Z0-9._/-]{1,180}$/;
const ID_TOKEN_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function safeColorInt(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffff) {
        return undefined;
    }
    return value;
}

export function safeHexColor(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!HEX_COLOR_RE.test(trimmed)) return undefined;
    return trimmed.toLowerCase();
}

export function colorIntToHex(color: number): string {
    return "#" + (color & 0xffffff).toString(16).padStart(6, "0");
}

/**
 * Parses a color from a 24-bit integer, a decimal integer string (e.g. FakeUserSwitcher's
 * manualAccentColor like "4934475"), or a #RGB / #RRGGBB hex string.
 */
export function parseFlexibleColorInt(value: unknown): number | undefined {
    const direct = safeColorInt(value);
    if (direct !== undefined) return direct;
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("#")) {
        const hex = trimmed.slice(1);
        if (/^[0-9a-f]{3}$/i.test(hex)) {
            const expanded = hex.replace(/./g, c => c + c);
            return safeColorInt(parseInt(expanded, 16));
        }
        if (/^[0-9a-f]{6}$/i.test(hex)) {
            return safeColorInt(parseInt(hex, 16));
        }
        return undefined;
    }
    if (/^\d{1,8}$/.test(trimmed)) {
        return safeColorInt(Number(trimmed));
    }
    if (/^[0-9a-f]{6}$/i.test(trimmed)) {
        return safeColorInt(parseInt(trimmed, 16));
    }
    return undefined;
}

export function parseLocalThemeColors(value: unknown): [number, number] | undefined {
    if (!Array.isArray(value)) return undefined;
    const primary = parseFlexibleColorInt(value[0]);
    const secondary = parseFlexibleColorInt(value[1]);
    return primary !== undefined && secondary !== undefined ? [primary, secondary] : undefined;
}

const DECODE_3Y3_THEME_RE = /\[#([a-fA-F0-9]{1,6}),#([a-fA-F0-9]{1,6})\]/;

/**
 * Decodes invisible 3y3 profile theme tags ([#primary,#accent]) used by FakeProfileThemes / FakeProfile.
 */
export function decode3y3ThemeColors(bio: unknown): [number, number] | undefined {
    if (typeof bio !== "string" || !bio) return undefined;
    let ascii = "";
    for (const ch of bio) {
        const cp = ch.codePointAt(0)!;
        if (cp >= 0xe0000 && cp <= 0xe007f) {
            ascii += String.fromCodePoint(cp - 0xe0000);
        }
    }
    if (!ascii) return undefined;
    const match = ascii.match(DECODE_3Y3_THEME_RE);
    if (!match) return undefined;
    const c1 = safeColorInt(parseInt(match[1], 16));
    const c2 = safeColorInt(parseInt(match[2], 16));
    if (c1 === undefined || c2 === undefined) return undefined;
    return [c1, c2];
}

export function safeShortText(value: unknown, maxLen = 120): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

export function safeIdToken(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return ID_TOKEN_RE.test(trimmed) ? trimmed : undefined;
}

export function safeAssetToken(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (!ASSET_TOKEN_RE.test(trimmed) || trimmed.includes("..") || trimmed.startsWith("/")) {
        return undefined;
    }
    return trimmed;
}

export function safeCosmeticMediaUrl(raw: unknown): string | undefined {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 512) return undefined;
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return undefined;
    }
    if (parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    if (!ALLOWED_MEDIA_HOSTS.has(parsed.hostname.toLowerCase())) return undefined;
    return parsed.href;
}

export function safeRasterDataUrl(raw: unknown, maxLength = MAX_INLINE_DATA_URL_LENGTH): string | undefined {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > maxLength) return undefined;
    return RASTER_DATA_URL_RE.test(trimmed) ? trimmed : undefined;
}

export function isAnyRasterDataUrl(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    return /^data:image\/(?:webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);
}

export function safeBannerMediaUrl(raw: unknown): string | undefined {
    return safeCosmeticMediaUrl(raw) ?? safeRasterDataUrl(raw);
}

function safeFiniteNumber(value: unknown, min: number, max: number): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        return undefined;
    }
    return value;
}

function parseAvatarDecoration(value: unknown): SharedAvatarDecoration | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const asset = safeAssetToken(obj.asset);
    if (!asset) return undefined;
    const skuId = safeIdToken(obj.skuId) ?? safeIdToken(obj.sku_id) ?? asset;
    const animated = typeof obj.animated === "boolean" ? obj.animated : asset.startsWith("a_");
    return { asset, skuId, animated };
}

function parseNameplate(value: unknown): SharedNameplate | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const asset = safeAssetToken(obj.asset);
    if (!asset) return undefined;
    const skuId = safeIdToken(obj.skuId) ?? safeIdToken(obj.sku_id) ?? asset;
    const palette = safeShortText(obj.palette, 48);
    const label = safeShortText(obj.label, 80);
    return {
        asset,
        skuId,
        ...(palette ? { palette } : {}),
        ...(label ? { label } : {}),
    };
}

function parseProfileEffectLayer(value: unknown): SharedProfileEffectLayer | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const src = safeCosmeticMediaUrl(obj.src);
    if (!src) return undefined;

    const out: SharedProfileEffectLayer = { src };
    const staticSrc = safeCosmeticMediaUrl(obj.staticSrc ?? obj.static_src);
    if (staticSrc) out.staticSrc = staticSrc;
    const reducedMotionSrc = safeCosmeticMediaUrl(obj.reducedMotionSrc ?? obj.reduced_motion_src);
    if (reducedMotionSrc) out.reducedMotionSrc = reducedMotionSrc;
    const type = safeFiniteNumber(obj.type, 0, 20);
    if (type !== undefined) out.type = type;
    if (typeof obj.loop === "boolean") out.loop = obj.loop;
    const height = safeFiniteNumber(obj.height, 0, 4096);
    if (height !== undefined) out.height = height;
    const width = safeFiniteNumber(obj.width, 0, 4096);
    if (width !== undefined) out.width = width;
    const duration = safeFiniteNumber(obj.duration, 0, 120_000);
    if (duration !== undefined) out.duration = duration;
    const start = safeFiniteNumber(obj.start, 0, 120_000);
    if (start !== undefined) out.start = start;
    const loopDelay = safeFiniteNumber(obj.loopDelay, 0, 120_000);
    if (loopDelay !== undefined) out.loopDelay = loopDelay;
    const zIndex = safeFiniteNumber(obj.zIndex, -100, 100);
    if (zIndex !== undefined) out.zIndex = zIndex;

    if (obj.position && typeof obj.position === "object") {
        const pos = obj.position as Record<string, unknown>;
        const x = safeFiniteNumber(pos.x, -4096, 4096);
        const y = safeFiniteNumber(pos.y, -4096, 4096);
        if (x !== undefined && y !== undefined) {
            out.position = { x, y };
        }
    }

    if (Array.isArray(obj.randomizedSources)) {
        const sources: Array<{ src: string; }> = [];
        for (const item of obj.randomizedSources.slice(0, 8)) {
            if (item && typeof item === "object") {
                const s = safeCosmeticMediaUrl((item as Record<string, unknown>).src);
                if (s) sources.push({ src: s });
            }
        }
        if (sources.length > 0) out.randomizedSources = sources;
    }

    return out;
}

function parseProfileEffect(value: unknown): SharedProfileEffect | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const skuId = safeIdToken(obj.skuId) ?? safeIdToken(obj.sku_id) ?? safeIdToken(obj.id);
    if (!skuId) return undefined;

    const out: SharedProfileEffect = { skuId };
    const id = safeIdToken(obj.id);
    if (id) out.id = id;
    const title = safeShortText(obj.title, 80);
    if (title) out.title = title;
    const description = safeShortText(obj.description, 160);
    if (description) out.description = description;
    const accessibilityLabel = safeShortText(obj.accessibilityLabel, 120);
    if (accessibilityLabel) out.accessibilityLabel = accessibilityLabel;
    const animationType = safeFiniteNumber(obj.animationType, 0, 20);
    if (animationType !== undefined) out.animationType = animationType;
    const staticFrameSrc = safeCosmeticMediaUrl(obj.staticFrameSrc);
    if (staticFrameSrc) out.staticFrameSrc = staticFrameSrc;
    const thumbnailPreviewSrc = safeCosmeticMediaUrl(obj.thumbnailPreviewSrc);
    if (thumbnailPreviewSrc) out.thumbnailPreviewSrc = thumbnailPreviewSrc;
    const reducedMotionSrc = safeCosmeticMediaUrl(obj.reducedMotionSrc);
    if (reducedMotionSrc) out.reducedMotionSrc = reducedMotionSrc;

    if (Array.isArray(obj.effects)) {
        const layers = obj.effects
            .slice(0, 12)
            .map(parseProfileEffectLayer)
            .filter((layer): layer is SharedProfileEffectLayer => layer !== undefined);
        if (layers.length > 0) out.effects = layers;
    }

    return out;
}

function parseProfileFrame(value: unknown): SharedProfileFrame | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const skuId = safeIdToken(obj.skuId) ?? safeIdToken(obj.sku_id) ?? safeIdToken(obj.id);
    if (!skuId) return undefined;

    const out: SharedProfileFrame = { skuId };
    const asset = safeAssetToken(obj.asset) ?? safeCosmeticMediaUrl(obj.asset);
    if (asset) out.asset = asset;
    const label = safeShortText(obj.label, 80);
    if (label) out.label = label;
    const innerWidth = safeFiniteNumber(obj.innerWidth ?? obj.inner_width, 0, 2048);
    if (innerWidth !== undefined) out.innerWidth = innerWidth;
    const overflowTop = safeFiniteNumber(obj.overflowTop ?? obj.overflow_top, -512, 512);
    if (overflowTop !== undefined) out.overflowTop = overflowTop;
    const overflowBottom = safeFiniteNumber(obj.overflowBottom ?? obj.overflow_bottom, -512, 512);
    if (overflowBottom !== undefined) out.overflowBottom = overflowBottom;
    const overflowHorizontal = safeFiniteNumber(obj.overflowHorizontal ?? obj.overflow_horizontal, -512, 512);
    if (overflowHorizontal !== undefined) out.overflowHorizontal = overflowHorizontal;

    if (Array.isArray(obj.layers)) {
        const layers = obj.layers
            .slice(0, 8)
            .map(parseProfileEffectLayer)
            .filter((layer): layer is SharedProfileEffectLayer => layer !== undefined);
        if (layers.length > 0) out.layers = layers;
    }

    return out;
}

function parseNameStyle(value: unknown): SharedNameStyle | undefined {
    if (!value || typeof value !== "object") return undefined;
    const obj = value as Record<string, unknown>;
    const out: SharedNameStyle = {};

    if (typeof obj.font === "string" && FONT_SET.has(obj.font)) {
        const font = obj.font as NameStyleFontKey;
        if (font !== "gg-sans") out.font = font;
    }

    if (typeof obj.effect === "string" && EFFECT_SET.has(obj.effect)) {
        const effect = obj.effect as NameStyleEffectKey;
        if (effect !== "solid") out.effect = effect;
    }

    if (Array.isArray(obj.colors)) {
        const colors = obj.colors
            .slice(0, 2)
            .map(safeColorInt)
            .filter((c): c is number => c !== undefined);
        if (colors.length > 0) out.colors = colors;
    }

    const chatColor1 = safeHexColor(obj.chatColor1);
    const chatColor2 = safeHexColor(obj.chatColor2);
    if (chatColor1) {
        out.chatColor1 = chatColor1;
        if (chatColor2) out.chatColor2 = chatColor2;
    }

    if (!out.font && !out.effect && !out.colors && !out.chatColor1) {
        return undefined;
    }

    return out;
}

export function hasAnySharedCosmetic(cosmetics: PersonalProfileCosmetics | null | undefined): boolean {
    if (!cosmetics) return false;
    return Boolean(
        cosmetics.themeColors
        || cosmetics.accentColor !== undefined
        || cosmetics.banner
        || cosmetics.avatarDecoration
        || cosmetics.nameplate
        || cosmetics.profileEffect
        || cosmetics.profileFrame
        || cosmetics.nameStyle
    );
}

export function parsePersonalCosmetics(value: unknown): PersonalProfileCosmetics | null {
    if (!value || typeof value !== "object") return null;
    const obj = value as Record<string, unknown>;
    if (obj.version !== 1) return null;

    const out: PersonalProfileCosmetics = { version: 1 };

    if (Array.isArray(obj.themeColors) && obj.themeColors.length >= 2) {
        const c1 = safeColorInt(obj.themeColors[0]);
        const c2 = safeColorInt(obj.themeColors[1]);
        if (c1 !== undefined && c2 !== undefined) {
            out.themeColors = [c1, c2];
        }
    }

    const accentColor = safeColorInt(obj.accentColor);
    if (accentColor !== undefined) {
        out.accentColor = accentColor;
    }

    const banner = safeBannerMediaUrl(obj.banner);
    if (banner) {
        out.banner = banner;
    }

    const avatarDecoration = parseAvatarDecoration(obj.avatarDecoration);
    if (avatarDecoration) {
        out.avatarDecoration = avatarDecoration;
    }

    const nameplate = parseNameplate(obj.nameplate);
    if (nameplate) {
        out.nameplate = nameplate;
    }

    const profileEffect = parseProfileEffect(obj.profileEffect);
    if (profileEffect) {
        out.profileEffect = profileEffect;
    }

    const profileFrame = parseProfileFrame(obj.profileFrame);
    if (profileFrame) {
        out.profileFrame = profileFrame;
    }

    const nameStyle = parseNameStyle(obj.nameStyle);
    if (nameStyle) {
        out.nameStyle = nameStyle;
    }

    return hasAnySharedCosmetic(out) ? out : null;
}

export function filterCosmeticsBySelection(
    cosmetics: PersonalProfileCosmetics,
    selection: Partial<CosmeticSelection>
): PersonalProfileCosmetics | null {
    const candidate: PersonalProfileCosmetics = { version: 1 };

    if (selection.theme !== false) {
        if (cosmetics.themeColors) candidate.themeColors = cosmetics.themeColors;
        if (cosmetics.accentColor !== undefined) candidate.accentColor = cosmetics.accentColor;
    }
    if (selection.banner !== false && cosmetics.banner) {
        candidate.banner = cosmetics.banner;
    }
    if (selection.avatarDecoration !== false && cosmetics.avatarDecoration) {
        candidate.avatarDecoration = cosmetics.avatarDecoration;
    }
    if (selection.nameplate !== false && cosmetics.nameplate) {
        candidate.nameplate = cosmetics.nameplate;
    }
    if (selection.profileEffect !== false && cosmetics.profileEffect) {
        candidate.profileEffect = cosmetics.profileEffect;
    }
    if (selection.profileFrame !== false && cosmetics.profileFrame) {
        candidate.profileFrame = cosmetics.profileFrame;
    }
    if (selection.nameStyle !== false && cosmetics.nameStyle) {
        candidate.nameStyle = cosmetics.nameStyle;
    }

    return parsePersonalCosmetics(candidate);
}

export interface DetectedLocalCosmetics {
    realAccountId: string;
    isFakeIdentityActive: boolean;
    cosmetics: PersonalProfileCosmetics;
    sources: Partial<Record<CosmeticCategoryKey, string>>;
    /** Full-resolution uploaded local raster banner that will be compressed to fit on publish. */
    pendingBannerDataUrl?: string;
    /** Banner URL suitable for live UI preview (either cosmetics.banner or pendingBannerDataUrl). */
    previewBannerUrl?: string;
    notes: string[];
    warnings: string[];
}

export function withAvatarPalette(detected: DetectedLocalCosmetics, palette: unknown): DetectedLocalCosmetics {
    const { cosmetics } = detected;
    if (detected.isFakeIdentityActive || cosmetics.themeColors || cosmetics.accentColor !== undefined || !Array.isArray(palette)) return detected;

    const themeColors = parseLocalThemeColors(palette.slice(0, 2).map((rgb: unknown) => {
        if (!Array.isArray(rgb) || rgb.length !== 3) return undefined;
        const [r, g, b] = rgb;
        if (![r, g, b].every((channel: unknown) => typeof channel === "number" && Number.isInteger(channel) && channel >= 0 && channel <= 255)) return undefined;
        return (r << 16) | (g << 8) | b;
    }));
    if (!themeColors) return detected;

    return {
        ...detected,
        cosmetics: { ...cosmetics, themeColors },
        sources: { ...detected.sources, theme: "Avatar palette" },
    };
}

export interface LocalCosmeticsDetectionInputs {
    realAccountId: string;
    currentUser?: Record<string, any> | null;
    effectiveUser?: Record<string, any> | null;
    effectiveProfile?: Record<string, any> | null;
    displayProfile?: { themeColors?: unknown; accentColor?: unknown; };
    plugins?: Record<string, Record<string, any> | undefined>;
    usrbgBannerUrl?: string | null;
}

const SNOWFLAKE_RE = /^\d{17,20}$/;

function parseJsonObjectConfig(raw: unknown): Record<string, unknown> | undefined {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
    }
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "null") return undefined;
    try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : undefined;
    } catch {
        return undefined;
    }
}

function detectActiveProfileSourcePlugin(plugins?: Record<string, Record<string, any> | undefined>): string {
    if (!plugins) return "Active Profile";
    if (plugins.FakeUserSwitcher?.enabled && plugins.FakeUserSwitcher?.spoofActive) return "FakeUserSwitcher";
    if (plugins.FakeUserProfile?.enabled && plugins.FakeUserProfile?.spoofActive) return "FakeUserProfile";
    if (plugins.CustomProfile?.enabled) return "CustomProfile";
    if (plugins.FakeProfile?.enabled || plugins.fakeProfile?.enabled) return "FakeProfile";
    if (plugins.FakeProfileThemes?.enabled) return "FakeProfileThemes";
    return "Active Profile";
}

export function detectLocalCosmeticsFromInputs(inputs: LocalCosmeticsDetectionInputs): DetectedLocalCosmetics {
    const { realAccountId, currentUser, effectiveUser, effectiveProfile, displayProfile, plugins, usrbgBannerUrl } = inputs;

    const fus = plugins?.FakeUserSwitcher;
    const fusEnabled = Boolean(fus?.enabled);
    const fusActive = Boolean(fusEnabled && fus?.spoofActive);
    const fusOverlaySelf = Boolean(fusActive && fus?.overlaySelf);
    const fusManual = Boolean(fusActive && (fus?.manualMode || fus?.overlaySelf));

    // Overlay mode ("Apply cosmetics to my account") keeps your real identity; only identity-swap modes trigger the fake identity notice.
    const isFakeIdentityActive = Boolean(
        (fusActive && !fusOverlaySelf)
        || (realAccountId && typeof currentUser?.id === "string" && currentUser.id !== realAccountId)
    );

    const profileSource = detectActiveProfileSourcePlugin(plugins);
    const fallbackProfileSource = fusOverlaySelf ? "Active Profile" : profileSource;

    const warnings: string[] = [];
    const notes: string[] = [];
    const sources: Partial<Record<CosmeticCategoryKey, string>> = {};
    const draft: PersonalProfileCosmetics = { version: 1 };
    let pendingBannerDataUrl: string | undefined;
    let previewBannerUrl: string | undefined;

    // 1. Banner (FakeUserSwitcher manual/overlay fields first, then effective profile/user, then USRBG)
    const bannerOwnerId = (fusActive && !fusManual && typeof fus?.targetId === "string" && SNOWFLAKE_RE.test(fus.targetId))
        ? fus.targetId
        : (SNOWFLAKE_RE.test(realAccountId)
            ? realAccountId
            : (typeof currentUser?.id === "string" && SNOWFLAKE_RE.test(currentUser.id) ? currentUser.id : ""));

    const tryResolveBanner = (candidate: unknown, sourceLabel: string): boolean => {
        if (typeof candidate !== "string") return false;
        const trimmed = candidate.trim();
        if (!trimmed || trimmed === "manual" || trimmed.startsWith("#")) return false;

        if (trimmed.startsWith("data:")) {
            const compact = safeRasterDataUrl(trimmed);
            if (compact) {
                draft.banner = compact;
                previewBannerUrl = compact;
                sources.banner = sourceLabel;
                return true;
            }
            if (isAnyRasterDataUrl(trimmed)) {
                pendingBannerDataUrl = trimmed;
                previewBannerUrl = trimmed;
                sources.banner = sourceLabel;
                notes.push("Your uploaded local banner will be automatically compressed to WebP/JPEG when you click Share Cosmetics so it fits inside the encrypted Testcord payload.");
                return true;
            }
            warnings.push("Your uploaded banner uses an unsupported data URL format. Use a PNG, JPEG, WebP, or GIF image, or an HTTPS banner URL.");
            return false;
        }

        if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
            const safe = safeCosmeticMediaUrl(trimmed);
            if (safe) {
                draft.banner = safe;
                previewBannerUrl = safe;
                sources.banner = sourceLabel;
                return true;
            }
            warnings.push("Your current banner URL host is not on the supported HTTPS image host allowlist and was skipped.");
            return false;
        }

        if (bannerOwnerId && /^[a-zA-Z0-9_-]{8,128}$/.test(trimmed)) {
            const ext = trimmed.startsWith("a_") ? "gif" : "png";
            const url = `https://cdn.discordapp.com/banners/${bannerOwnerId}/${trimmed}.${ext}?size=600`;
            draft.banner = url;
            previewBannerUrl = url;
            sources.banner = sourceLabel;
            return true;
        }

        return false;
    };

    let fusBannerHex: number | undefined;
    let bannerFound = false;

    if (fusManual) {
        const fusBannerDataUrl = fusOverlaySelf ? fus?.manualOverlayBannerDataUrl : fus?.manualBannerDataUrl;
        const fusBannerRaw = fusOverlaySelf ? fus?.manualOverlayBanner : fus?.manualBanner;
        if (typeof fusBannerDataUrl === "string" && fusBannerDataUrl.trim()) {
            bannerFound = tryResolveBanner(fusBannerDataUrl, "FakeUserSwitcher");
        }
        if (!bannerFound && typeof fusBannerRaw === "string" && fusBannerRaw.trim()) {
            if (fusBannerRaw.trim().startsWith("#")) {
                fusBannerHex = parseFlexibleColorInt(fusBannerRaw);
            } else {
                bannerFound = tryResolveBanner(fusBannerRaw, "FakeUserSwitcher");
            }
        }
    }

    if (!bannerFound && fusBannerHex === undefined) {
        const profileBanners = [
            effectiveProfile?.banner,
            effectiveProfile?.userProfile?.banner,
            effectiveProfile?.user_profile?.banner,
            effectiveUser?.banner,
            currentUser?.banner,
        ];
        for (const candidate of profileBanners) {
            if (tryResolveBanner(candidate, fallbackProfileSource)) {
                bannerFound = true;
                break;
            }
        }
    }

    if (!bannerFound && fusBannerHex === undefined && usrbgBannerUrl) {
        tryResolveBanner(usrbgBannerUrl, "USRBG");
    }

    // 2. Theme & Accent Colors (selected FakeProfileThemes palette -> rendered profile -> FakeUserSwitcher settings -> stored profile -> 3y3 bio)
    const fakeProfileThemes = plugins?.FakeProfileThemes;
    const testcordPalette = fakeProfileThemes?.enabled && SNOWFLAKE_RE.test(realAccountId)
        ? parseLocalThemeColors(fakeProfileThemes.testcordThemeColors?.[realAccountId])
        : undefined;
    const manualAccent = fusManual ? parseFlexibleColorInt(fus?.manualAccentColor) : undefined;
    const manualSecondary = fusManual ? parseFlexibleColorInt(fus?.manualAccentColor2) : undefined;
    draft.themeColors = testcordPalette
        ?? parseLocalThemeColors(displayProfile?.themeColors)
        ?? (manualAccent !== undefined ? [manualAccent, manualSecondary ?? manualAccent] : undefined);
    draft.accentColor = testcordPalette?.[1] ?? parseFlexibleColorInt(displayProfile?.accentColor) ?? manualAccent ?? fusBannerHex;
    if (testcordPalette) sources.theme = "FakeProfileThemes";
    else if (manualAccent !== undefined || fusBannerHex !== undefined) sources.theme = "FakeUserSwitcher";

    const profileVariants = [effectiveProfile, effectiveProfile?.userProfile, effectiveProfile?.user_profile];
    for (const profile of profileVariants) {
        draft.themeColors ??= parseLocalThemeColors(profile?.themeColors) ?? parseLocalThemeColors(profile?.theme_colors);
        draft.accentColor ??= parseFlexibleColorInt(profile?.accentColor) ?? parseFlexibleColorInt(profile?.accent_color);
    }

    if (!draft.themeColors) {
        const bioCandidates = [
            fusManual ? fus?.manualBio : undefined,
            ...profileVariants.map(profile => profile?.bio),
        ];
        for (const bio of bioCandidates) {
            const decoded = decode3y3ThemeColors(bio);
            if (decoded) {
                draft.themeColors = decoded;
                if (!sources.theme) {
                    if (plugins?.FakeProfileThemes?.enabled) sources.theme = "FakeProfileThemes";
                    else if (plugins?.FakeProfile?.enabled || plugins?.fakeProfile?.enabled) sources.theme = "FakeProfile";
                    else sources.theme = fallbackProfileSource;
                }
                break;
            }
        }
    }

    draft.accentColor ??= parseFlexibleColorInt(effectiveUser?.accentColor)
        ?? parseFlexibleColorInt(effectiveUser?.accent_color)
        ?? parseFlexibleColorInt(currentUser?.accentColor)
        ?? parseFlexibleColorInt(currentUser?.accent_color);
    if (draft.themeColors || draft.accentColor !== undefined) {
        sources.theme ??= fallbackProfileSource;
    }

    // 3. Avatar Decoration
    if (fusManual && fus?.spoofAvatarDecoration !== false) {
        const asset = safeAssetToken(fus?.manualAvatarDecoration || fus?.manualDecorationAsset);
        if (asset) {
            draft.avatarDecoration = {
                asset,
                skuId: safeIdToken(fus?.manualAvatarDecorationSkuId) ?? asset,
                animated: asset.startsWith("a_"),
            };
            sources.avatarDecoration = "FakeUserSwitcher";
        }
    }
    if (!draft.avatarDecoration) {
        const rawDeco = effectiveUser?.avatarDecorationData
            ?? effectiveProfile?.avatarDecorationData
            ?? currentUser?.avatarDecorationData;
        const parsedDeco = parseAvatarDecoration(rawDeco);
        if (parsedDeco) {
            draft.avatarDecoration = parsedDeco;
            sources.avatarDecoration = fallbackProfileSource;
        }
    }

    // 4. Nameplate
    if (fusManual && fus?.spoofNameplate !== false) {
        const asset = safeAssetToken(fus?.manualNameplateAsset);
        if (asset) {
            const parsedNp = parseNameplate({
                asset,
                skuId: fus?.manualNameplateSkuId || asset,
                palette: fus?.manualNameplatePalette,
                label: fus?.manualNameplateLabel,
            });
            if (parsedNp) {
                draft.nameplate = parsedNp;
                sources.nameplate = "FakeUserSwitcher";
            }
        }
    }
    if (!draft.nameplate) {
        const rawNameplate = effectiveUser?.collectibles?.nameplate
            ?? effectiveProfile?.collectibles?.nameplate
            ?? currentUser?.collectibles?.nameplate;
        const parsedNp = parseNameplate(rawNameplate);
        if (parsedNp) {
            draft.nameplate = parsedNp;
            sources.nameplate = fallbackProfileSource;
        }
    }

    // 5. Profile Effect
    if (fusManual && fus?.spoofProfileEffect !== false) {
        const parsedConfig = parseJsonObjectConfig(fus?.manualProfileEffectConfig);
        const parsedEffect = parsedConfig ? parseProfileEffect(parsedConfig) : undefined;
        if (parsedEffect) {
            draft.profileEffect = parsedEffect;
            sources.profileEffect = "FakeUserSwitcher";
        } else {
            const effectId = safeIdToken(fus?.manualProfileEffectId);
            if (effectId) {
                const effectAsset = safeAssetToken(fus?.manualProfileEffectAsset) ?? effectId;
                const built = parseProfileEffect({
                    skuId: effectId,
                    id: effectId,
                    effects: [{
                        src: `https://cdn.discordapp.com/media/v1/collectibles-shop/${effectAsset}/static`,
                        loop: true,
                        width: 1280,
                        height: 1280,
                        position: { x: 0, y: 0 },
                        zIndex: 1,
                    }],
                });
                if (built) {
                    draft.profileEffect = built;
                    sources.profileEffect = "FakeUserSwitcher";
                }
            }
        }
    }
    if (!draft.profileEffect) {
        const rawEffect = effectiveProfile?.profileEffect
            ?? effectiveProfile?.userProfile?.profileEffect
            ?? effectiveProfile?.user_profile?.profile_effect;
        const parsedEffect = parseProfileEffect(rawEffect);
        if (parsedEffect) {
            draft.profileEffect = parsedEffect;
            sources.profileEffect = fallbackProfileSource;
        } else if (typeof effectiveProfile?.profileEffectId === "string" && safeIdToken(effectiveProfile.profileEffectId)) {
            const id = effectiveProfile.profileEffectId.trim();
            draft.profileEffect = { skuId: id, id };
            sources.profileEffect = fallbackProfileSource;
        }
    }

    // 6. Profile Frame
    if (fusManual && fus?.spoofProfileFrame !== false) {
        const parsedConfig = parseJsonObjectConfig(fus?.manualProfileFrameConfig);
        const parsedFrame = parsedConfig ? parseProfileFrame(parsedConfig) : undefined;
        if (parsedFrame) {
            draft.profileFrame = parsedFrame;
            sources.profileFrame = "FakeUserSwitcher";
        }
    }
    if (!draft.profileFrame) {
        const rawFrame = effectiveProfile?.profileFrame
            ?? effectiveProfile?.userProfile?.profileFrame
            ?? effectiveProfile?.user_profile?.profile_frame;
        const parsedFrame = parseProfileFrame(rawFrame);
        if (parsedFrame) {
            draft.profileFrame = parsedFrame;
            sources.profileFrame = fallbackProfileSource;
        }
    }

    // 7. NameStyleChanger & TestcordCosmetics
    const nsc = plugins?.NameStyleChanger;
    const tcCosmetics = plugins?.TestcordCosmetics;

    const nameStyleDraft: SharedNameStyle = {};
    const nameSources: string[] = [];

    if (nsc?.enabled) {
        const font = typeof nsc.font === "string" ? nsc.font : "gg-sans";
        const effect = typeof nsc.effect === "string" ? nsc.effect : "solid";
        const customColors = Boolean(nsc.customColors);
        const c1 = parseFlexibleColorInt(nsc.color1) ?? 0xff007f;
        const c2 = parseFlexibleColorInt(nsc.color2) ?? 0x00f0ff;

        let hasNsc = false;
        if (font !== "gg-sans") {
            nameStyleDraft.font = font as SharedNameStyle["font"];
            hasNsc = true;
        }
        if (effect !== "solid") {
            nameStyleDraft.effect = effect as SharedNameStyle["effect"];
            hasNsc = true;
        }
        if (customColors) {
            nameStyleDraft.colors = [c1, c2];
            hasNsc = true;
        }
        if (hasNsc) nameSources.push("NameStyleChanger");
    }

    if (tcCosmetics?.enabled) {
        const chat1 = safeHexColor(tcCosmetics.color1);
        const chat2 = safeHexColor(tcCosmetics.color2);
        if (chat1) {
            nameStyleDraft.chatColor1 = chat1;
            if (chat2) nameStyleDraft.chatColor2 = chat2;
            nameSources.push("TestcordCosmetics");
        }
    }

    const parsedNameStyle = parseNameStyle(nameStyleDraft);
    if (parsedNameStyle) {
        draft.nameStyle = parsedNameStyle;
        sources.nameStyle = nameSources.join(" + ");
    }

    const sanitized = parsePersonalCosmetics(draft) ?? { version: 1 };

    return {
        realAccountId,
        isFakeIdentityActive,
        cosmetics: sanitized,
        sources,
        ...(pendingBannerDataUrl ? { pendingBannerDataUrl } : {}),
        ...(previewBannerUrl ? { previewBannerUrl } : {}),
        notes: Array.from(new Set(notes)),
        warnings: Array.from(new Set(warnings)),
    };
}
