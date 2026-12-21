/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type DesktopPlatform = "windows" | "linux" | "macos";
export type PlatformKey = "native" | DesktopPlatform | "android" | "mobile" | "xbox" | "playstation" | "vr" | "web";

export interface PlatformInfo {
    label: string;
    browser: string;
    os?: string;
    device?: string;
    desktop?: boolean;
}

export const PLATFORM_INFOS: Record<Exclude<PlatformKey, "native">, PlatformInfo> = {
    windows: { label: "Windows", os: "Windows", browser: "Discord Client", desktop: true },
    linux: { label: "Linux", os: "Linux", browser: "Discord Client", desktop: true },
    macos: { label: "macOS", os: "Mac OS X", browser: "Discord Client", desktop: true },
    android: { label: "Android", os: "Android", browser: "Discord Android", device: "Pixel 8" },
    mobile: { label: "iOS (iPhone)", os: "iOS", browser: "Discord iOS", device: "iPhone17,3" },
    xbox: { label: "Xbox", os: "Xbox", browser: "Discord Embedded", device: "Xbox" },
    playstation: { label: "PlayStation", os: "Playstation", browser: "Discord Embedded", device: "PlayStation" },
    vr: { label: "VR Headset", os: "Android", browser: "Discord VR", device: "Meta Quest" },
    web: { label: "Web (Chrome)", browser: "Chrome", device: "" },
};

export const DESKTOP_PLATFORMS = new Set<string>(["windows", "linux", "macos"]);

const MOBILE_RNA_VERSION = "332.12";
const MOBILE_RNA_BUILD_NUMBER = 332012;
const EMBEDDED_VERSION = "0.0.8";

const DISCORD_HOST_SUFFIXES = [
    "discord.com",
    "discordapp.com",
    "discord.gg",
    "discord.media",
];

// Session keys that stay aligned between REST X-Super-Properties and Gateway IDENTIFY.
const WEB_STRIPPED_KEYS = [
    "native_build_number",
    "client_version",
    "os_sdk_version",
    "os_build_revision",
    "os_version_is_release",
    "distro",
    "os_arch",
    "app_arch",
    "install_source",
] as const;

const NON_BROWSER_STRIPPED_KEYS = [
    "native_build_number",
    "os_build_revision",
    "os_version_is_release",
    "distro",
    "os_arch",
    "app_arch",
    "install_source",
    "gateway_connect_reasons",
    "is_fast_connect",
    "referrer",
    "referring_domain",
    "referrer_current",
    "referring_domain_current",
    "search_engine",
    "mp_keyword",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
] as const;

export function normalizePlatformKey(raw: unknown): PlatformKey {
    if (typeof raw === "string" && (raw === "native" || raw in PLATFORM_INFOS)) {
        return raw as PlatformKey;
    }
    return "native";
}

export function isDiscordTrafficUrl(url: string): boolean {
    if (!url) return false;
    if (!/^(?:https?|wss?):\/\//i.test(url)) return false;
    try {
        const host = new URL(url).hostname.toLowerCase();
        return DISCORD_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
    } catch {
        return false;
    }
}

export function detectChromeVersion(uaOverride?: string): string {
    const ua = uaOverride ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
    const match = /Chrome\/(\d+\.\d+\.\d+\.\d+)/.exec(ua);
    return match?.[1] ?? "134.0.0.0";
}

export function getDesktopOsToken(platform: DesktopPlatform): string {
    switch (platform) {
        case "windows":
            return "Windows NT 10.0; Win64; x64";
        case "macos":
            return "Macintosh; Intel Mac OS X 10_15_7";
        case "linux":
            return "X11; Linux x86_64";
    }
}

export function getClientHintPlatform(platform: DesktopPlatform): string {
    switch (platform) {
        case "windows":
            return "\"Windows\"";
        case "macos":
            return "\"macOS\"";
        case "linux":
            return "\"Linux\"";
    }
}

// Rewrites only the OS token inside the real Electron User-Agent so
// `discord/<ver> Chrome/<ver> Electron/<ver>` stays intact and matches
// `browser: "Discord Client"`, `client_version`, and `native_build_number`.
export function rewriteDesktopUserAgent(currentUa: string | undefined, platform: DesktopPlatform): string {
    const sourceUa = currentUa || (typeof navigator !== "undefined" ? navigator.userAgent : "");
    const osToken = getDesktopOsToken(platform);
    if (sourceUa && /^Mozilla\/5\.0 \([^)]+\)/.test(sourceUa)) {
        return sourceUa.replace(/^Mozilla\/5\.0 \([^)]+\)/, `Mozilla/5.0 (${osToken})`);
    }
    const chrome = detectChromeVersion(sourceUa);
    return `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

// Strips `discord/<ver>` and `Electron/<ver>` tokens from an Electron UA to form
// a coherent Chrome Web User-Agent for the `web` target.
export function buildWebUserAgent(currentUa: string | undefined, fallbackHost: DesktopPlatform = "windows"): string {
    const sourceUa = currentUa || (typeof navigator !== "undefined" ? navigator.userAgent : "");
    if (sourceUa) {
        const cleaned = sourceUa
            .replace(/\s+discord\/\S+/gi, "")
            .replace(/\s+Electron\/\S+/gi, "")
            .replace(/\s{2,}/g, " ")
            .trim();
        if (cleaned) return cleaned;
    }
    const osToken = getDesktopOsToken(fallbackHost);
    const chrome = detectChromeVersion(sourceUa);
    return `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

export function resolveDesktopProfile(platform: DesktopPlatform): { os: string; osVersion: string; } {
    switch (platform) {
        case "windows":
            return { os: "Windows", osVersion: "10.0.22631" };
        case "macos":
            return { os: "Mac OS X", osVersion: "14.7.0" };
        case "linux":
            return { os: "Linux", osVersion: "6.6.0" };
    }
}

export function getSpoofedHttpUserAgent(
    platform: Exclude<PlatformKey, "native">,
    currentUa: string | undefined,
    hostPlatform: DesktopPlatform | "web"
): string {
    switch (platform) {
        case "windows":
        case "linux":
        case "macos":
            return rewriteDesktopUserAgent(currentUa, platform);
        case "web":
            return buildWebUserAgent(currentUa, hostPlatform === "web" ? "windows" : hostPlatform);
        case "android":
        case "vr":
            return `Discord-Android/${MOBILE_RNA_BUILD_NUMBER};RNA`;
        case "mobile":
            return `Discord-iOS/${MOBILE_RNA_BUILD_NUMBER};RNA`;
        case "xbox":
        case "playstation":
            return `Discord Embedded/${EMBEDDED_VERSION}`;
    }
}

function hashSeed(input: string, salt: number): number {
    let h = (0x811c9dc5 ^ salt) >>> 0;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

export function deriveDeterministicUuid(seed: string): string {
    const p1 = hashSeed(seed, 0x11).toString(16).padStart(8, "0");
    const p2 = hashSeed(seed, 0x22).toString(16).padStart(8, "0");
    const p3 = hashSeed(seed, 0x33).toString(16).padStart(8, "0");
    const p4 = hashSeed(seed, 0x44).toString(16).padStart(8, "0");
    const hex = `${p1}${p2}${p3}${p4}`;
    // RFC 4122 version 4 / variant 1 format.
    const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface ApplyPlatformOptions {
    platform: PlatformKey;
    hostPlatform: DesktopPlatform | "web";
    aggressiveSpoofing?: boolean;
    aggressiveLevel?: "low" | "medium" | "high" | string;
    currentUa?: string;
    vendorId?: string;
}

export function applyPlatformProperties(
    baseProperties: Record<string, any> = {},
    opts: ApplyPlatformOptions
): Record<string, any> {
    const { platform, hostPlatform } = opts;
    if (platform === "native") return baseProperties;

    const next: Record<string, any> = { ...baseProperties };
    const info = PLATFORM_INFOS[platform];

    if (DESKTOP_PLATFORMS.has(platform)) {
        const desktop = platform as DesktopPlatform;
        const profile = resolveDesktopProfile(desktop);
        const sameAsHost = desktop === hostPlatform;

        next.os = profile.os;
        next.browser = "Discord Client";
        if (!sameAsHost) {
            next.os_version = profile.osVersion;
            next.browser_user_agent = rewriteDesktopUserAgent(
                typeof next.browser_user_agent === "string" ? next.browser_user_agent : opts.currentUa,
                desktop
            );

            // Keep OS-exclusive fields aligned with the spoofed desktop OS.
            if (desktop === "windows") {
                delete next.distro;
                next.os_sdk_version = "22631";
                next.os_version_is_release = true;
                next.os_build_revision = "4317";
            } else {
                delete next.os_sdk_version;
                delete next.os_build_revision;
                delete next.os_version_is_release;
                if (desktop === "macos") {
                    delete next.distro;
                }
            }
        }

        if (opts.aggressiveSpoofing) {
            const level = opts.aggressiveLevel ?? "medium";
            next.device = "";
            next.system_locale = "en-US";
            if (level === "medium" || level === "high") {
                next.referrer = "";
                next.referring_domain = "";
            }
        }

        return next;
    }

    if (platform === "web") {
        const fallbackHost: DesktopPlatform = hostPlatform === "web" ? "windows" : hostPlatform;
        const currentUa = typeof next.browser_user_agent === "string" ? next.browser_user_agent : opts.currentUa;
        for (const key of WEB_STRIPPED_KEYS) delete next[key];
        next.os = next.os ?? resolveDesktopProfile(fallbackHost).os;
        next.browser = "Chrome";
        next.device = "";
        next.browser_user_agent = buildWebUserAgent(currentUa, fallbackHost);
        next.browser_version = detectChromeVersion(currentUa);
        return next;
    }

    // Mobile / Console / VR: strip desktop-only fields and emit a coherent,
    // non-contradictory profile that matches the outbound HTTP headers.
    for (const key of NON_BROWSER_STRIPPED_KEYS) delete next[key];
    next.os = info.os;
    next.browser = info.browser;
    next.device = info.device ?? "";
    if (next.system_locale === undefined) {
        next.system_locale = "en-US";
    }

    if (platform === "android") {
        delete next.os_build_revision;
        next.os_version = "34";
        next.os_sdk_version = "34";
        next.browser_user_agent = "";
        next.browser_version = "";
        next.client_version = `${MOBILE_RNA_VERSION} - rn`;
        next.client_build_number = MOBILE_RNA_BUILD_NUMBER;
        next.release_channel = "googleRelease";
        next.design_id = 2;
        if (opts.vendorId) next.device_vendor_id = opts.vendorId;
        return next;
    }

    if (platform === "mobile") {
        delete next.os_sdk_version;
        next.os_version = "18.5";
        next.browser_user_agent = "";
        next.browser_version = "";
        next.client_version = MOBILE_RNA_VERSION;
        next.client_build_number = MOBILE_RNA_BUILD_NUMBER;
        next.release_channel = "stable";
        next.design_id = 1;
        if (opts.vendorId) next.device_vendor_id = opts.vendorId;
        return next;
    }

    if (platform === "vr") {
        delete next.client_version;
        next.os_version = "32";
        next.os_sdk_version = "32";
        next.browser_user_agent = "";
        next.browser_version = "";
        return next;
    }

    // Xbox / PlayStation (Discord Embedded)
    delete next.os_sdk_version;
    delete next.client_version;
    next.os_version = "";
    next.browser_user_agent = `Discord Embedded/${EMBEDDED_VERSION}`;
    next.browser_version = EMBEDDED_VERSION;
    return next;
}

function deleteHeaderCaseInsensitive(headers: Record<string, string>, target: string): string | undefined {
    const lower = target.toLowerCase();
    let existing: string | undefined;
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) {
            if (existing === undefined) existing = headers[key];
            delete headers[key];
        }
    }
    return existing;
}

function findHeaderValue(headers: Record<string, string>, target: string): string | undefined {
    const lower = target.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) return headers[key];
    }
    return undefined;
}

// Rewrites only User-Agent and Sec-CH-UA* headers on Discord traffic so HTTP
// and WebSocket upgrade headers stay synchronized with X-Super-Properties and IDENTIFY.
export function applySpoofedRequestHeaders(
    requestHeaders: Record<string, string>,
    platform: PlatformKey,
    hostPlatform: DesktopPlatform | "web"
): Record<string, string> {
    if (platform === "native" || platform === hostPlatform) return requestHeaders;

    const headers: Record<string, string> = { ...requestHeaders };
    const currentUa = findHeaderValue(headers, "User-Agent");
    const spoofedUa = getSpoofedHttpUserAgent(platform, currentUa, hostPlatform);

    deleteHeaderCaseInsensitive(headers, "User-Agent");
    headers["User-Agent"] = spoofedUa;

    if (DESKTOP_PLATFORMS.has(platform)) {
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Platform");
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Mobile");
        headers["Sec-CH-UA-Platform"] = getClientHintPlatform(platform as DesktopPlatform);
        headers["Sec-CH-UA-Mobile"] = "?0";
        return headers;
    }

    if (platform === "web") {
        const chromeMajor = detectChromeVersion(currentUa).split(".")[0];
        const fallbackHost: DesktopPlatform = hostPlatform === "web" ? "windows" : hostPlatform;
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA");
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Platform");
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Mobile");
        headers["Sec-CH-UA"] = `"Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}", "Not_A Brand";v="99"`;
        headers["Sec-CH-UA-Platform"] = getClientHintPlatform(fallbackHost);
        headers["Sec-CH-UA-Mobile"] = "?0";
        return headers;
    }

    // Non-Chromium platforms (Android, iOS, Xbox, PlayStation, VR): remove
    // desktop Electron Client Hints so headers never contradict User-Agent.
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase().startsWith("sec-ch-ua")) {
            delete headers[key];
        }
    }
    return headers;
}
