/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type DesktopPlatform = "windows" | "linux" | "macos";
export type SidecarPlatform = "android" | "mobile" | "vr" | "xbox" | "playstation";
export type MainClientPlatform = "native" | DesktopPlatform | "web";
export type PlatformKey = MainClientPlatform | SidecarPlatform;

export type SidecarTokenType = "user" | "bearer";

export interface PlatformInfo {
    label: string;
    browser: string;
    os?: string;
    device?: string;
    desktop?: boolean;
    sidecar?: boolean;
}

export interface SidecarProfileIds {
    deviceVendorId: string;
    clientLaunchId: string;
    heartbeatSessionId?: string;
}

export interface SidecarProfileSpec {
    platform: SidecarPlatform;
    label: string;
    userAgent: string;
    supportsPasswordLogin: boolean;
    requiresMainWebForIcon: boolean;
    isConsole: boolean;
    buildProperties: (ids: SidecarProfileIds) => Record<string, any>;
}

export interface SidecarPresenceActivity {
    name: string;
    type: number;
    url?: string | null;
    state?: string | null;
    details?: string | null;
    application_id?: string;
    timestamps?: Record<string, any>;
    assets?: Record<string, any>;
}

export interface SidecarPresence {
    status: "online" | "idle" | "dnd" | "invisible";
    since: number;
    activities: SidecarPresenceActivity[];
    afk: boolean;
}

export type SidecarConnectionState =
    | "disconnected"
    | "connecting"
    | "connected"
    | "paused_invisible"
    | "auth_failed"
    | "error";

export interface SidecarStatusSnapshot {
    state: SidecarConnectionState;
    platform: SidecarPlatform | null;
    tokenType: SidecarTokenType | null;
    userId: string | null;
    username: string | null;
    sessionIdPrefix: string | null;
    lastCloseCode: number | null;
    lastError: string | null;
    connectedAt: number | null;
}

export interface VaultPlatformSummary {
    platform: SidecarPlatform;
    tokenType: SidecarTokenType;
    userId: string | null;
    username: string | null;
    globalName: string | null;
    validatedAt: number;
    scopes?: string[];
}

export interface PlatformValidationResult {
    ok: boolean;
    platform: SidecarPlatform;
    tokenType?: SidecarTokenType;
    userId?: string;
    username?: string;
    globalName?: string | null;
    scopes?: string[];
    statusCode?: number;
    error?: string;
}

export interface PlatformLoginResult {
    status: "authenticated" | "mfa_required" | "captcha_required" | "error";
    platform: SidecarPlatform;
    userId?: string;
    username?: string;
    globalName?: string | null;
    ticket?: string;
    fingerprint?: string;
    totp?: boolean;
    sms?: boolean;
    backup?: boolean;
    captchaService?: string;
    message?: string;
}

export const PLATFORM_INFOS: Record<Exclude<PlatformKey, "native">, PlatformInfo> = {
    windows: { label: "Windows", os: "Windows", browser: "Discord Client", desktop: true },
    linux: { label: "Linux", os: "Linux", browser: "Discord Client", desktop: true },
    macos: { label: "macOS", os: "Mac OS X", browser: "Discord Client", desktop: true },
    web: { label: "Web (Chrome)", browser: "Chrome", device: "" },
    android: { label: "Android", os: "Android", browser: "Discord Android", device: "Pixel 8", sidecar: true },
    mobile: { label: "iOS (iPhone)", os: "iOS", browser: "Discord iOS", device: "iPhone17,3", sidecar: true },
    vr: { label: "VR Headset (Meta Quest)", os: "Android", browser: "Discord VR", device: "Quest 3", sidecar: true },
    xbox: { label: "Xbox", os: "Xbox", browser: "Discord Embedded", device: "Xbox", sidecar: true },
    playstation: { label: "PlayStation", os: "Playstation", browser: "Discord Embedded", device: "PlayStation", sidecar: true },
};

export const DESKTOP_PLATFORMS = new Set<string>(["windows", "linux", "macos"]);
export const SIDECAR_PLATFORMS = new Set<string>(["android", "mobile", "vr", "xbox", "playstation"]);
export const MOBILE_SIDECAR_PLATFORMS = new Set<string>(["android", "mobile"]);
export const CONSOLE_SIDECAR_PLATFORMS = new Set<string>(["xbox", "playstation"]);
export const JSON_GATEWAY_PLATFORMS = new Set<string>(["web"]);
export const ZLIB_ONLY_GATEWAY_PLATFORMS = new Set<string>(["web"]);

// Current Dec 2026 official Android / iOS / VR / Embedded protocol metadata
// used exclusively by the isolated Node sidecar Gateway and platform token
// validator (never mixed with Electron Desktop headers or REST traffic).
export const ANDROID_CLIENT_VERSION = "359.20 - rn";
export const ANDROID_VERSION_CODE = 359020;
export const IOS_CLIENT_VERSION = "359.20";
export const IOS_BUILD_NUMBER = 96963;

export const SIDECAR_PROFILES: Record<SidecarPlatform, SidecarProfileSpec> = {
    android: {
        platform: "android",
        label: "Android",
        userAgent: `Discord-Android/${ANDROID_VERSION_CODE};RNA`,
        supportsPasswordLogin: true,
        requiresMainWebForIcon: true,
        isConsole: false,
        buildProperties: ids => ({
            os: "Android",
            browser: "Discord Android",
            device: "Pixel 8",
            system_locale: "en-US",
            has_client_mods: false,
            client_version: ANDROID_CLIENT_VERSION,
            release_channel: "googleRelease",
            device_vendor_id: ids.deviceVendorId,
            design_id: 2,
            browser_user_agent: "",
            browser_version: "",
            os_version: "34",
            client_build_number: ANDROID_VERSION_CODE,
            client_event_source: null,
            client_launch_id: ids.clientLaunchId,
            ...(ids.heartbeatSessionId ? { client_heartbeat_session_id: ids.heartbeatSessionId } : {}),
        }),
    },
    mobile: {
        platform: "mobile",
        label: "iOS (iPhone)",
        userAgent: `Discord-iOS/${ANDROID_VERSION_CODE};RNA`,
        supportsPasswordLogin: true,
        requiresMainWebForIcon: true,
        isConsole: false,
        buildProperties: ids => ({
            os: "iOS",
            browser: "Discord iOS",
            device: "iPhone17,3",
            system_locale: "en-US",
            has_client_mods: false,
            client_version: IOS_CLIENT_VERSION,
            release_channel: "appleRelease",
            device_vendor_id: ids.deviceVendorId,
            design_id: 2,
            browser_user_agent: "",
            browser_version: "",
            os_version: "18.2",
            client_build_number: IOS_BUILD_NUMBER,
            client_event_source: null,
            client_launch_id: ids.clientLaunchId,
            ...(ids.heartbeatSessionId ? { client_heartbeat_session_id: ids.heartbeatSessionId } : {}),
        }),
    },
    vr: {
        platform: "vr",
        label: "VR Headset (Meta Quest)",
        userAgent: `Discord-Android/${ANDROID_VERSION_CODE};RNA`,
        supportsPasswordLogin: true,
        requiresMainWebForIcon: false,
        isConsole: false,
        buildProperties: ids => ({
            os: "Android",
            browser: "Discord VR",
            device: "Quest 3",
            system_locale: "en-US",
            has_client_mods: false,
            client_version: ANDROID_CLIENT_VERSION,
            release_channel: "googleRelease",
            device_vendor_id: ids.deviceVendorId,
            design_id: 2,
            browser_user_agent: "",
            browser_version: "",
            os_version: "34",
            client_build_number: ANDROID_VERSION_CODE,
            client_event_source: null,
            client_launch_id: ids.clientLaunchId,
            ...(ids.heartbeatSessionId ? { client_heartbeat_session_id: ids.heartbeatSessionId } : {}),
        }),
    },
    xbox: {
        platform: "xbox",
        label: "Xbox",
        userAgent: "Discord Embedded/0.0.8",
        supportsPasswordLogin: false,
        requiresMainWebForIcon: false,
        isConsole: true,
        buildProperties: () => ({
            os: "Xbox",
            browser: "Discord Embedded",
            device: "Xbox",
            system_locale: "en-US",
            browser_user_agent: "Discord Embedded/0.0.8",
            browser_version: "0.0.8",
            client_build_number: 4440,
            client_event_source: null,
        }),
    },
    playstation: {
        platform: "playstation",
        label: "PlayStation",
        userAgent: "Discord Embedded/0.0.8",
        supportsPasswordLogin: false,
        requiresMainWebForIcon: false,
        isConsole: true,
        buildProperties: () => ({
            os: "Playstation",
            browser: "Discord Embedded",
            device: "PlayStation",
            system_locale: "en-US",
            browser_user_agent: "Discord Embedded/0.0.8",
            browser_version: "0.0.8",
            client_build_number: 4440,
            client_event_source: null,
        }),
    },
};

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

export function isSidecarPlatform(platform: PlatformKey): platform is SidecarPlatform {
    return SIDECAR_PLATFORMS.has(platform);
}

// Determines what identity the MAIN Electron client should present on its own
// Desktop token. Non-desktop platforms (Android, iOS, VR, Xbox, PlayStation)
// NEVER spoof the main Desktop token directly (which causes server-side
// 4003 -> 401 -> 4004 session revocation). Instead:
// - Android / iOS with a validated sidecar token: main Electron spoofs Chrome Web
//   so `client_status.desktop` is omitted and Discord displays the green phone icon.
// - VR / Xbox / PlayStation (or unconfigured mobile): main Electron stays Native.
export function resolveMainClientPlatform(
    selectedPlatform: PlatformKey,
    hasSidecarToken: boolean
): MainClientPlatform {
    if (selectedPlatform === "native") return "native";
    if (DESKTOP_PLATFORMS.has(selectedPlatform) || selectedPlatform === "web") {
        return selectedPlatform as MainClientPlatform;
    }
    if (MOBILE_SIDECAR_PLATFORMS.has(selectedPlatform) && hasSidecarToken) {
        return "web";
    }
    return "native";
}

export function parseConfiguredSidecarSet(raw: unknown): Set<SidecarPlatform> {
    const out = new Set<SidecarPlatform>();
    if (typeof raw !== "string" || !raw.trim()) return out;
    for (const part of raw.split(",")) {
        const key = normalizePlatformKey(part.trim());
        if (isSidecarPlatform(key)) out.add(key);
    }
    return out;
}

export function serializeConfiguredSidecarSet(platforms: Iterable<SidecarPlatform>): string {
    const unique = new Set<SidecarPlatform>();
    for (const p of platforms) {
        if (isSidecarPlatform(p)) unique.add(p);
    }
    return [...unique].sort().join(",");
}

export function normalizeTokenInput(raw: string): { token: string; tokenType: SidecarTokenType; } | null {
    const cleaned = raw.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    if (!cleaned) return null;

    if (/^Bearer\s+/i.test(cleaned)) {
        const bare = cleaned.replace(/^Bearer\s+/i, "").trim();
        if (!bare) return null;
        return { token: bare, tokenType: "bearer" };
    }

    // Reject obvious control characters/newlines that cause Gateway 4004.
    if (/[\r\n\s]/.test(cleaned)) return null;
    return { token: cleaned, tokenType: "user" };
}

export function usesSuperPropertiesSync(mainPlatform: MainClientPlatform): boolean {
    return DESKTOP_PLATFORMS.has(mainPlatform) || mainPlatform === "web";
}

export function shouldUseJsonGatewayEncoding(mainPlatform: MainClientPlatform): boolean {
    return JSON_GATEWAY_PLATFORMS.has(mainPlatform);
}

export function shouldAvoidNativeZstd(mainPlatform: MainClientPlatform): boolean {
    return ZLIB_ONLY_GATEWAY_PLATFORMS.has(mainPlatform);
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

export function shouldSpoofHeadersForUrl(url: string, mainPlatform: MainClientPlatform): boolean {
    if (mainPlatform === "native" || !url) return false;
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
            return { os: "Mac OS X", osVersion: "24.2.0", clientVersion: "0.0.340" };
        case "linux":
            return { os: "Linux", osVersion: "6.8.0", clientVersion: "0.0.85" };
    }
}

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
    platform: MainClientPlatform;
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

export function applySpoofedRequestHeaders(
    requestHeaders: Record<string, string>,
    mainPlatform: MainClientPlatform,
    hostPlatform: DesktopPlatform | "web"
): Record<string, string> {
    if (mainPlatform === "native" || mainPlatform === hostPlatform) {
        return requestHeaders;
    }

    const headers: Record<string, string> = { ...requestHeaders };
    const currentUa = findHeaderValue(headers, "User-Agent");
    const spoofedUa = getSpoofedHttpUserAgent(mainPlatform as DesktopPlatform | "web", currentUa, hostPlatform);

    deleteHeaderCaseInsensitive(headers, "User-Agent");
    headers["User-Agent"] = spoofedUa;

    if (DESKTOP_PLATFORMS.has(mainPlatform)) {
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Platform");
        deleteHeaderCaseInsensitive(headers, "Sec-CH-UA-Mobile");
        headers["Sec-CH-UA-Platform"] = getClientHintPlatform(mainPlatform as DesktopPlatform);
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
