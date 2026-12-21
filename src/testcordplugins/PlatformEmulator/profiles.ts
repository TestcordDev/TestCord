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
    android: { label: "Android", os: "Android", browser: "Discord Android", device: "shiba" },
    mobile: { label: "iOS (iPhone)", os: "iOS", browser: "Discord iOS", device: "iPhone17,3" },
    xbox: { label: "Xbox", os: "Xbox", browser: "Discord Embedded", device: "Xbox" },
    playstation: { label: "PlayStation", os: "Playstation", browser: "Discord Embedded", device: "PlayStation" },
    vr: { label: "VR Headset", os: "Android", browser: "Discord VR", device: "Discord VR" },
    web: { label: "Web (Chrome)", browser: "Chrome", device: "" },
};

export const DESKTOP_PLATFORMS = new Set<string>(["windows", "linux", "macos"]);
export const EMBEDDED_PLATFORMS = new Set<string>(["xbox", "playstation"]);
export const MOBILE_RNA_PLATFORMS = new Set<string>(["android", "mobile", "vr"]);
export const JSON_GATEWAY_PLATFORMS = new Set<string>(["web", "android", "mobile", "xbox", "playstation", "vr"]);
export const ZLIB_ONLY_GATEWAY_PLATFORMS = new Set<string>(["web", "xbox", "playstation"]);

// Real Discord mobile / embedded client build schemas (per docs.discord.food):
// - Android UA code: <major><channelDigit: 0=stable><minorPadded> -> 332 + 0 + 12 = 332012
// - Android client_build_number is a 4-digit internal RN build, distinct from the UA versionCode
// - iOS uses CFNetwork UA ("Discord/<build> CFNetwork/<ver> Darwin/<ver>") matching its 5-digit client_build_number
// - Embedded console clients use Discord Embedded/0.0.8 + build 4440 + design_id 0 + release_channel "unknown"
const ANDROID_RNA_VERSION = "332.12";
const ANDROID_RNA_UA_CODE = 332012;
const ANDROID_RNA_BUILD_NUMBER = 4025;

const IOS_CLIENT_VERSION = "321.0";
const IOS_CLIENT_BUILD_NUMBER = 96963;
const IOS_CFNETWORK_USER_AGENT = `Discord/${IOS_CLIENT_BUILD_NUMBER} CFNetwork/3826.500.131 Darwin/24.5.0`;

const EMBEDDED_VERSION = "0.0.8";
const EMBEDDED_BUILD_NUMBER = 4440;

const DISCORD_HOST_SUFFIXES = [
    "discord.com",
    "discordapp.com",
    "discord.gg",
    "discord.media",
];

const DISCORD_APP_HOST_SUFFIXES = [
    "discord.com",
    "discordapp.com",
    "discord.gg",
];

// Desktop-only keys stripped when emulating Chrome Web.
const WEB_STRIPPED_KEYS = [
    "native_build_number",
    "client_version",
    "os_sdk_version",
    "os_build_revision",
    "os_version_is_release",
    "distro",
    "window_manager",
    "os_arch",
    "app_arch",
    "install_source",
] as const;

// Desktop/browser-only keys stripped when emulating native Android/iOS/VR RNA apps.
const NON_BROWSER_STRIPPED_KEYS = [
    "native_build_number",
    "os_sdk_version",
    "os_build_revision",
    "os_version_is_release",
    "distro",
    "window_manager",
    "device_model_name",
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
    "search_engine_current",
    "mp_keyword",
    "mp_keyword_current",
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

export function usesSuperPropertiesSync(platform: PlatformKey): boolean {
    // Embedded console clients (Xbox / PlayStation) are voice/presence bridges,
    // not full REST clients. Rewriting Desktop REST X-Super-Properties to
    // Discord Embedded/4440 downgrades experiments and contradicts chat/REST traffic;
    // keeping REST native Desktop while sending an independent Embedded IDENTIFY
    // avoids client_launch_id collisions and feature breakage.
    return platform !== "native" && !EMBEDDED_PLATFORMS.has(platform);
}

export function shouldUseJsonGatewayEncoding(platform: PlatformKey): boolean {
    return JSON_GATEWAY_PLATFORMS.has(platform);
}

export function shouldAvoidNativeZstd(platform: PlatformKey): boolean {
    return ZLIB_ONLY_GATEWAY_PLATFORMS.has(platform);
}

function hostMatchesSuffixes(hostname: string, suffixes: readonly string[]): boolean {
    const lower = hostname.toLowerCase();
    return suffixes.some(suffix => lower === suffix || lower.endsWith(`.${suffix}`));
}

export function isDiscordTrafficUrl(url: string): boolean {
    if (!url) return false;
    if (!/^(?:https?|wss?):\/\//i.test(url)) return false;
    try {
        const parsed = new URL(url);
        return hostMatchesSuffixes(parsed.hostname, DISCORD_HOST_SUFFIXES);
    } catch {
        return false;
    }
}

// Scopes outbound User-Agent / Sec-CH-UA* rewriting per platform family so we
// never slap mobile/embedded UAs onto HTML app loads, JS assets, CDN, or captcha.
export function shouldSpoofHeadersForUrl(url: string, platform: PlatformKey): boolean {
    if (platform === "native" || !url) return false;
    if (!/^(?:https?|wss?):\/\//i.test(url)) return false;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }

    const isWs = parsed.protocol === "ws:" || parsed.protocol === "wss:";
    if (isWs) {
        return hostMatchesSuffixes(parsed.hostname, DISCORD_APP_HOST_SUFFIXES);
    }

    // Console embedded profiles only rewrite the Gateway WebSocket upgrade;
    // HTTPS REST/app/CDN traffic stays 100% authentic native Desktop.
    if (EMBEDDED_PLATFORMS.has(platform)) {
        return false;
    }

    // Mobile & VR profiles only rewrite Discord REST /api/ calls (which carry
    // spoofed X-Super-Properties) and Gateway upgrades; HTML/assets/CDN/captcha
    // keep Chromium's real browser headers so Cloudflare/WAF never sees a
    // native mobile UA loading web app bundles.
    if (MOBILE_RNA_PLATFORMS.has(platform)) {
        return hostMatchesSuffixes(parsed.hostname, DISCORD_APP_HOST_SUFFIXES)
            && parsed.pathname.startsWith("/api/");
    }

    // Desktop-to-Desktop and Chrome Web are genuine Chromium browser engines,
    // so keeping all Discord app/API/Gateway traffic aligned is safe and coherent.
    return hostMatchesSuffixes(parsed.hostname, DISCORD_APP_HOST_SUFFIXES);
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

export interface DesktopProfile {
    os: string;
    osVersion: string;
    clientVersion: string;
}

export function resolveDesktopProfile(platform: DesktopPlatform): DesktopProfile {
    switch (platform) {
        case "windows":
            return { os: "Windows", osVersion: "10.0.22631", clientVersion: "1.0.9274" };
        case "macos":
            // Real Discord Desktop on macOS reports the Darwin kernel release (os.release()),
            // e.g. "24.2.0" with os_sdk_version "24", and 0.0.xxx client_version.
            return { os: "Mac OS X", osVersion: "24.2.0", clientVersion: "0.0.340" };
        case "linux":
            return { os: "Linux", osVersion: "6.8.0", clientVersion: "0.0.85" };
    }
}

// Rewrites the OS token (and discord/<ver> when crossing Windows <-> macOS/Linux)
// inside the real Electron User-Agent so Chrome/<ver> Electron/<ver> stay intact
// and match `browser: "Discord Client"` and `client_version`.
export function rewriteDesktopUserAgent(
    currentUa: string | undefined,
    platform: DesktopPlatform,
    clientVersionOverride?: string
): string {
    const sourceUa = currentUa || (typeof navigator !== "undefined" ? navigator.userAgent : "");
    const osToken = getDesktopOsToken(platform);
    if (sourceUa && /^Mozilla\/5\.0 \([^)]+\)/.test(sourceUa)) {
        let rewritten = sourceUa.replace(/^Mozilla\/5\.0 \([^)]+\)/, `Mozilla/5.0 (${osToken})`);
        if (clientVersionOverride && /\bdiscord\/\S+/i.test(rewritten)) {
            rewritten = rewritten.replace(/\bdiscord\/\S+/i, `discord/${clientVersionOverride}`);
        }
        return rewritten;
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

function resolveWebOsVersion(osName: string): string {
    if (osName === "Windows") return "10";
    if (osName === "Mac OS X") return "10.15.7";
    return "";
}

function resolveDesktopClientVersion(
    desktop: DesktopPlatform,
    existingVersion: unknown,
    hostPlatform: DesktopPlatform | "web"
): string {
    const existing = typeof existingVersion === "string" ? existingVersion : "";
    if (hostPlatform === desktop && existing) {
        return existing;
    }
    return resolveDesktopProfile(desktop).clientVersion;
}

export function getSpoofedHttpUserAgent(
    platform: Exclude<PlatformKey, "native">,
    currentUa: string | undefined,
    hostPlatform: DesktopPlatform | "web"
): string {
    switch (platform) {
        case "windows":
        case "linux":
        case "macos": {
            const clientVersion = platform !== hostPlatform ? resolveDesktopProfile(platform).clientVersion : undefined;
            return rewriteDesktopUserAgent(currentUa, platform, clientVersion);
        }
        case "web":
            return buildWebUserAgent(currentUa, hostPlatform === "web" ? "windows" : hostPlatform);
        case "android":
        case "vr":
            return `Discord-Android/${ANDROID_RNA_UA_CODE};RNA`;
        case "mobile":
            return IOS_CFNETWORK_USER_AGENT;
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

// Real Discord mobile clients emit launch_signature as a Unix timestamp in
// nanoseconds (string), not the Desktop libdiscore UUIDv4 bitfield.
export function generateMobileLaunchSignature(nowMs: number = Date.now()): string {
    return `${Math.trunc(nowMs)}000000`;
}

export interface ApplyPlatformOptions {
    platform: PlatformKey;
    hostPlatform: DesktopPlatform | "web";
    aggressiveSpoofing?: boolean;
    aggressiveLevel?: "low" | "medium" | "high" | string;
    currentUa?: string;
    vendorId?: string;
    mobileLaunchSignature?: string;
}

export function applyPlatformProperties(
    baseProperties: Record<string, any> = {},
    opts: ApplyPlatformOptions
): Record<string, any> {
    const { platform, hostPlatform } = opts;
    if (platform === "native") return baseProperties;

    const info = PLATFORM_INFOS[platform];

    // Console Embedded (Xbox / PlayStation): emit a clean, self-contained
    // Discord Embedded IDENTIFY object with NO leaked Desktop launch/session IDs
    // (client_launch_id, launch_signature, installation_id, native_build_number)
    // so it never collides with the host's native Desktop REST session.
    if (EMBEDDED_PLATFORMS.has(platform)) {
        return {
            os: info.os,
            browser: info.browser,
            device: info.device ?? "",
            system_locale: typeof baseProperties.system_locale === "string" && baseProperties.system_locale
                ? baseProperties.system_locale
                : "en-US",
            browser_user_agent: `Discord Embedded/${EMBEDDED_VERSION}`,
            browser_version: EMBEDDED_VERSION,
            client_build_number: EMBEDDED_BUILD_NUMBER,
            design_id: 0,
            release_channel: "unknown",
        };
    }

    const next: Record<string, any> = { ...baseProperties };

    if (DESKTOP_PLATFORMS.has(platform)) {
        const desktop = platform as DesktopPlatform;
        const profile = resolveDesktopProfile(desktop);
        const sameAsHost = desktop === hostPlatform;

        next.os = profile.os;
        next.browser = "Discord Client";
        if (!sameAsHost) {
            const clientVersion = resolveDesktopClientVersion(desktop, next.client_version, hostPlatform);
            next.os_version = profile.osVersion;
            next.client_version = clientVersion;
            next.browser_user_agent = rewriteDesktopUserAgent(
                typeof next.browser_user_agent === "string" ? next.browser_user_agent : opts.currentUa,
                desktop,
                clientVersion
            );

            // Keep OS-exclusive fields aligned with real Discord Desktop schemas.
            if (desktop === "windows") {
                delete next.distro;
                delete next.window_manager;
                next.os_sdk_version = "22631";
                next.os_version_is_release = true;
                next.os_build_revision = "4317";
            } else if (desktop === "macos") {
                delete next.distro;
                delete next.window_manager;
                delete next.os_build_revision;
                delete next.os_version_is_release;
                next.os_sdk_version = "24";
                next.native_build_number = null;
            } else {
                // Linux
                delete next.os_sdk_version;
                delete next.os_build_revision;
                delete next.os_version_is_release;
                next.native_build_number = null;
                if (!next.distro) {
                    next.distro = "Ubuntu 24.04.2 LTS";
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
        const osName = typeof next.os === "string" && next.os ? next.os : resolveDesktopProfile(fallbackHost).os;
        next.os = osName;
        next.os_version = resolveWebOsVersion(osName);
        next.browser = "Chrome";
        next.device = "";
        next.browser_user_agent = buildWebUserAgent(currentUa, fallbackHost);
        next.browser_version = detectChromeVersion(currentUa);
        return next;
    }

    // Mobile / VR (Android, iOS, Meta Quest Horizon OS native app):
    // Strip desktop/browser-only fields and emit real RNA / CFNetwork schemas.
    for (const key of NON_BROWSER_STRIPPED_KEYS) delete next[key];
    next.os = info.os;
    next.browser = info.browser;
    next.device = info.device ?? "";
    if (next.system_locale === undefined) {
        next.system_locale = "en-US";
    }
    if (opts.mobileLaunchSignature) {
        next.launch_signature = opts.mobileLaunchSignature;
    }

    if (platform === "android" || platform === "vr") {
        next.os_version = "34";
        next.browser_user_agent = "";
        next.browser_version = "";
        next.client_version = `${ANDROID_RNA_VERSION} - rn`;
        next.client_build_number = ANDROID_RNA_BUILD_NUMBER;
        next.release_channel = "googleRelease";
        next.design_id = 2;
        if (opts.vendorId) next.device_vendor_id = opts.vendorId;
        return next;
    }

    // iOS ("mobile")
    next.os_version = "18.5";
    next.browser_user_agent = "";
    next.browser_version = "";
    next.client_version = IOS_CLIENT_VERSION;
    next.client_build_number = IOS_CLIENT_BUILD_NUMBER;
    next.release_channel = "stable";
    next.design_id = 2;
    if (opts.vendorId) next.device_vendor_id = opts.vendorId.toUpperCase();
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

// Rewrites User-Agent and Sec-CH-UA* headers on scoped Discord traffic so HTTP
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
