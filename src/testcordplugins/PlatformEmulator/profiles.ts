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
    android: { label: "Android", os: "Android", browser: "Discord Android", device: "Discord Android" },
    mobile: { label: "iOS (iPhone)", os: "iOS", browser: "Discord iOS", device: "iPhone" },
    xbox: { label: "Xbox", os: "Xbox", browser: "Discord Embedded", device: "Xbox" },
    playstation: { label: "PlayStation", os: "Playstation", browser: "Discord Embedded", device: "PlayStation" },
    vr: { label: "VR Headset", os: "Android", browser: "Discord VR", device: "Meta Quest" },
    web: { label: "Web (Chrome)", browser: "Chrome", device: "" },
};

export const DESKTOP_PLATFORMS = new Set<string>(["windows", "linux", "macos"]);
// Non-desktop platforms (Android, iOS, VR, Xbox, PlayStation) MUST use minimal
// Gateway-only IDENTIFY overrides ({ os, browser, device }) and leave REST
// X-Super-Properties, HTTP/WS User-Agent, client_build_number, launch_signature,
// installation_id, and Gateway encoding/compression 100% authentic Desktop.
// Rewriting REST headers/SuperProperties or forging fake mobile/embedded build
// numbers from an Electron/Canary host creates impossible server-side
// contradictions (e.g. Discord-Android UA + Origin: canary.discord.com +
// platform=0 REST endpoints + stale build numbers) that cause immediate 401
// token revocation right after Gateway READY.
export const GATEWAY_ONLY_PLATFORMS = new Set<string>(["android", "mobile", "xbox", "playstation", "vr"]);
export const JSON_GATEWAY_PLATFORMS = new Set<string>(["web"]);
export const ZLIB_ONLY_GATEWAY_PLATFORMS = new Set<string>(["web"]);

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
    "runtime_environment",
    "display_server",
    "os_arch",
    "app_arch",
    "install_source",
] as const;

export function normalizePlatformKey(raw: unknown): PlatformKey {
    if (typeof raw === "string" && (raw === "native" || raw in PLATFORM_INFOS)) {
        return raw as PlatformKey;
    }
    return "native";
}

export function usesSuperPropertiesSync(platform: PlatformKey): boolean {
    // Only Desktop-to-Desktop and Chrome Web are genuine Chromium engines whose
    // REST X-Super-Properties can be aligned coherently with Electron traffic.
    // Mobile, VR, and Console keep REST 100% authentic native Desktop.
    return DESKTOP_PLATFORMS.has(platform) || platform === "web";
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

// Scopes outbound User-Agent / Sec-CH-UA* rewriting strictly to Chromium-family
// targets (Desktop-to-Desktop and Chrome Web). Non-desktop targets (Android,
// iOS, VR, Xbox, PlayStation) keep Electron's native headers untouched so
// Origin/Referer/Sec-Fetch-* never contradict a forged mobile/embedded UA.
export function shouldSpoofHeadersForUrl(url: string, platform: PlatformKey): boolean {
    if (platform === "native" || !url) return false;
    if (GATEWAY_ONLY_PLATFORMS.has(platform)) return false;
    if (!/^(?:https?|wss?):\/\//i.test(url)) return false;

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }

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
    platform: DesktopPlatform | "web",
    currentUa: string | undefined,
    hostPlatform: DesktopPlatform | "web"
): string {
    if (platform === "web") {
        return buildWebUserAgent(currentUa, hostPlatform === "web" ? "windows" : hostPlatform);
    }
    const clientVersion = platform !== hostPlatform ? resolveDesktopProfile(platform).clientVersion : undefined;
    return rewriteDesktopUserAgent(currentUa, platform, clientVersion);
}

export interface ApplyPlatformOptions {
    platform: PlatformKey;
    hostPlatform: DesktopPlatform | "web";
    aggressiveSpoofing?: boolean;
    aggressiveLevel?: "low" | "medium" | "high" | string;
    currentUa?: string;
}

export function applyPlatformProperties(
    baseProperties: Record<string, any> = {},
    opts: ApplyPlatformOptions
): Record<string, any> {
    const { platform, hostPlatform } = opts;
    if (platform === "native") return baseProperties;

    const info = PLATFORM_INFOS[platform];

    // Non-desktop platforms (Android, iOS, VR, Xbox, PlayStation):
    // Keep every authentic Desktop session/build/launch/installation field
    // intact and override ONLY { os, browser, device } inside Gateway IDENTIFY.
    if (GATEWAY_ONLY_PLATFORMS.has(platform)) {
        return {
            ...baseProperties,
            ...(info.os ? { os: info.os } : {}),
            browser: info.browser,
            ...(info.device !== undefined ? { device: info.device } : {}),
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
                delete next.runtime_environment;
                delete next.display_server;
                next.os_sdk_version = "22631";
                next.os_version_is_release = true;
                next.os_build_revision = "4317";
            } else if (desktop === "macos") {
                delete next.distro;
                delete next.window_manager;
                delete next.runtime_environment;
                delete next.display_server;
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

    // Web (Chrome): strip Desktop-only keys while preserving real build/session metadata.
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

// Rewrites User-Agent and Sec-CH-UA* headers strictly on Desktop-to-Desktop and
// Chrome Web targets. Non-desktop targets (Android, iOS, VR, Xbox, PlayStation)
// return requestHeaders untouched to avoid conflicting with browser/Electron headers.
export function applySpoofedRequestHeaders(
    requestHeaders: Record<string, string>,
    platform: PlatformKey,
    hostPlatform: DesktopPlatform | "web"
): Record<string, string> {
    if (platform === "native" || platform === hostPlatform || GATEWAY_ONLY_PLATFORMS.has(platform)) {
        return requestHeaders;
    }

    const headers: Record<string, string> = { ...requestHeaders };
    const currentUa = findHeaderValue(headers, "User-Agent");
    const spoofedUa = getSpoofedHttpUserAgent(platform as DesktopPlatform | "web", currentUa, hostPlatform);

    deleteHeaderCaseInsensitive(headers, "User-Agent");
    headers["User-Agent"] = spoofedUa;

    if (DESKTOP_PLATFORMS.has(platform)) {
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Platform");
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Mobile");
        headers["Sec-CH-UA-Platform"] = getClientHintPlatform(platform as DesktopPlatform);
        headers["Sec-CH-UA-Mobile"] = "?0";
        return headers;
    }

    // Web (Chrome)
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
