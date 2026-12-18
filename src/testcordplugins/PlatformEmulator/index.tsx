/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sendBotMessage } from "@api/Commands/commandHelpers";
import { definePluginSettings } from "@api/Settings";
import { Notice } from "@components/Notice";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType, StartAt } from "@utils/types";
import { findByProps } from "@webpack";

type DesktopPlatform = "windows" | "linux" | "macos";
type PlatformKey = "native" | DesktopPlatform | "android" | "mobile" | "xbox" | "playstation" | "vr" | "web";

interface PlatformInfo {
    label: string;
    browser: string;
    os?: string;
    device?: string;
    desktop?: boolean;
}

const infos: Record<Exclude<PlatformKey, "native">, PlatformInfo> = {
    windows: { label: "Windows", os: "Windows", browser: "Discord Client", desktop: true },
    linux: { label: "Linux", os: "Linux", browser: "Discord Client", desktop: true },
    macos: { label: "macOS", os: "Mac OS X", browser: "Discord Client", desktop: true },
    android: { label: "Android", os: "Android", browser: "Discord Android", device: "Android" },
    mobile: { label: "iOS (iPhone)", os: "iOS", browser: "Discord iOS", device: "iPhone" },
    xbox: { label: "Xbox", os: "Xbox", browser: "Discord Embedded", device: "Xbox" },
    playstation: { label: "PlayStation", os: "PlayStation", browser: "Discord Embedded", device: "PlayStation" },
    vr: { label: "VR Headset", os: "Horizon OS", browser: "Discord VR", device: "Meta Quest" },
    web: { label: "Web (Chrome)", browser: "Chrome", device: "" },
};

const DESKTOP_PLATFORMS = new Set<string>(["windows", "linux", "macos"]);
const RECONNECT_COOLDOWN_MS = 15_000;

// Session/tracking keys from Discord's handleIdentify() that are safe to carry
// over into non-desktop IDENTIFY payloads without leaking desktop OS/Electron traits.
const SAFE_SESSION_KEYS = [
    "system_locale",
    "client_launch_id",
    "launch_signature",
    "client_heartbeat_session_id",
    "client_app_state",
    "is_fast_connect",
    "gateway_connect_reasons",
    "installation_id",
    "client_event_source",
    "has_client_mods",
] as const;

let lastReconnectAt = 0;
let pendingReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let fastConnectTrapInstalled = false;

function detectHostPlatform(): DesktopPlatform | "web" {
    if (typeof IS_WEB !== "undefined" && IS_WEB) return "web";
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const plat = typeof navigator !== "undefined" ? navigator.platform : "";
    const probe = `${ua} ${plat}`;
    if (/Windows|Win32|Win64/i.test(probe)) return "windows";
    if (/Macintosh|Mac OS X|MacIntel/i.test(probe)) return "macos";
    if (/Linux|X11/i.test(probe)) return "linux";
    return "windows";
}

function detectChromeVersion(uaOverride?: string): string {
    const ua = uaOverride ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
    const match = /Chrome\/(\d+\.\d+\.\d+\.\d+)/.exec(ua);
    return match?.[1] ?? "134.0.0.0";
}

function getDesktopOsToken(platform: DesktopPlatform): string {
    switch (platform) {
        case "windows":
            return "Windows NT 10.0; Win64; x64";
        case "macos":
            return "Macintosh; Intel Mac OS X 10_15_7";
        case "linux":
            return "X11; Linux x86_64";
    }
}

// Rewrites only the OS token inside the real Electron User-Agent so
// `discord/<ver> Chrome/<ver> Electron/<ver>` stays intact and matches
// `browser: "Discord Client"`, `client_version`, and `native_build_number`.
function rewriteDesktopUserAgent(currentUa: string | undefined, platform: DesktopPlatform): string {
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
function buildWebUserAgent(currentUa: string | undefined): string {
    const sourceUa = currentUa || (typeof navigator !== "undefined" ? navigator.userAgent : "");
    if (sourceUa) {
        const cleaned = sourceUa
            .replace(/\s+discord\/\S+/gi, "")
            .replace(/\s+Electron\/\S+/gi, "")
            .replace(/\s{2,}/g, " ")
            .trim();
        if (cleaned) return cleaned;
    }
    const host = detectHostPlatform();
    const osToken = host === "web" ? getDesktopOsToken("windows") : getDesktopOsToken(host);
    const chrome = detectChromeVersion(sourceUa);
    return `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function resolveDesktopProfile(platform: DesktopPlatform): { os: string; osVersion: string; } {
    switch (platform) {
        case "windows":
            return { os: "Windows", osVersion: "10.0.22631" };
        case "macos":
            return { os: "Mac OS X", osVersion: "14.7.0" };
        case "linux":
            return { os: "Linux", osVersion: "6.6.0" };
    }
}

const settings = definePluginSettings({
    plateforme: {
        type: OptionType.SELECT,
        description: "The platform to spoof (Native disables spoofing so fast-connect and SuperProperties stay untouched)",
        restartNeeded: true,
        default: "native",
        options: [
            { label: "Native (Host Default — No Spoof)", value: "native", default: true },
            { label: "Windows (Desktop)", value: "windows" },
            { label: "Linux (Desktop)", value: "linux" },
            { label: "macOS (Desktop)", value: "macos" },
            { label: "Web (Chrome)", value: "web" },
            { label: "Android (Mobile — Higher Risk)", value: "android" },
            { label: "iOS / iPhone (Mobile — Higher Risk)", value: "mobile" },
            { label: "Xbox (Console — High Risk)", value: "xbox" },
            { label: "PlayStation (Console — High Risk)", value: "playstation" },
            { label: "VR Headset (High Risk)", value: "vr" }
        ],
    },
    aggressiveSpoofing: {
        type: OptionType.BOOLEAN,
        description: "Also normalize extra desktop metadata (device, locale, referrer) on Windows/Linux/macOS picks. Off by default.",
        restartNeeded: true,
        default: false
    },
    aggressiveLevel: {
        type: OptionType.SELECT,
        description: "How much extra desktop metadata to normalize when aggressive spoofing is enabled",
        restartNeeded: true,
        default: "medium",
        options: [
            { label: "Low (device + locale)", value: "low" },
            { label: "Medium (+ referrer cleanup)", value: "medium", default: true },
            { label: "High (+ referrer + full normalization)", value: "high" }
        ]
    }
});

function getSelectedPlatform(): PlatformKey {
    const raw = settings.store.plateforme ?? "native";
    if (raw === "native" || raw in infos) return raw as PlatformKey;
    return "native";
}

function isSpoofingActive(): boolean {
    const selected = getSelectedPlatform();
    if (selected === "native") return false;
    const host = detectHostPlatform();
    if (selected === host && !(settings.store.aggressiveSpoofing && DESKTOP_PLATFORMS.has(selected))) {
        return false;
    }
    return true;
}

function isDesktopSpoofingActive(): boolean {
    return isSpoofingActive() && DESKTOP_PLATFORMS.has(getSelectedPlatform());
}

function neutralizeFastConnectSocket(fastConnect: { ws?: Record<string, any>; } | null | undefined): void {
    const ws = fastConnect?.ws;
    if (!ws) return;
    // Clear handlers and neuter send() BEFORE close() so Canary's fast-connect
    // script cannot fire onopen -> "[FAST CONNECT] sending identify" and create
    // a conflicting Desktop IDENTIFY ahead of our spoofed IDENTIFY.
    try { ws.onopen = null; } catch { /* ignore */ }
    try { ws.onmessage = null; } catch { /* ignore */ }
    try { ws.onerror = null; } catch { /* ignore */ }
    try { ws.onclose = null; } catch { /* ignore */ }
    try { ws.send = () => {}; } catch { /* ignore */ }
    try { ws.close?.(1000); } catch { /* ignore */ }
}

function restoreWindowWsProperty(target: Record<string, any>): void {
    try {
        Object.defineProperty(target, "_ws", {
            value: null,
            writable: true,
            configurable: true,
            enumerable: true
        });
    } catch {
        try { target._ws = null; } catch { /* ignore */ }
    }
    fastConnectTrapInstalled = false;
}

function installFastConnectGuard(target: Record<string, any> | undefined = typeof window !== "undefined" ? (window as any) : undefined): void {
    if (!target) return;

    // If Discord's fast-connect script already populated window._ws, neutralize it immediately.
    if (target._ws != null) {
        neutralizeFastConnectSocket(target._ws);
        restoreWindowWsProperty(target);
        return;
    }

    if (fastConnectTrapInstalled) return;

    try {
        Object.defineProperty(target, "_ws", {
            configurable: true,
            enumerable: true,
            get() {
                return null;
            },
            set(value: any) {
                restoreWindowWsProperty(target);
                if (value != null) {
                    neutralizeFastConnectSocket(value);
                }
            }
        });
        fastConnectTrapInstalled = true;
    } catch {
        // Fallback: GatewaySocket patch still neutralizes window._ws if defineProperty is disallowed.
    }
}

function uninstallFastConnectGuard(target: Record<string, any> | undefined = typeof window !== "undefined" ? (window as any) : undefined): void {
    if (!target || !fastConnectTrapInstalled) return;
    restoreWindowWsProperty(target);
}

function applyDesktopProperties(
    baseProperties: Record<string, any>,
    platform: DesktopPlatform
): Record<string, any> {
    const profile = resolveDesktopProfile(platform);
    const next: Record<string, any> = { ...baseProperties };

    next.os = profile.os;
    next.browser = "Discord Client";
    next.os_version = profile.osVersion;
    next.browser_user_agent = rewriteDesktopUserAgent(
        typeof next.browser_user_agent === "string" ? next.browser_user_agent : undefined,
        platform
    );

    // Strip OS-exclusive fields so Windows/Linux/macOS metadata never mixes.
    if (platform === "windows") {
        delete next.distro;
        next.os_sdk_version = "22631";
        next.os_version_is_release = true;
        delete next.os_build_revision;
    } else {
        delete next.os_sdk_version;
        delete next.os_build_revision;
        delete next.os_version_is_release;
        if (platform === "macos") {
            delete next.distro;
        }
    }

    if (settings.store.aggressiveSpoofing) {
        const level = settings.store.aggressiveLevel ?? "medium";
        next.device = "";
        next.system_locale = "en-US";
        if (level === "medium" || level === "high") {
            next.referrer = "";
            next.referring_domain = "";
        }
    }

    return next;
}

function buildNonDesktopIdentifyProperties(
    baseProperties: Record<string, any>,
    platform: Exclude<PlatformKey, "native" | DesktopPlatform>
): Record<string, any> {
    const info = infos[platform];
    const clean: Record<string, any> = {};

    for (const key of SAFE_SESSION_KEYS) {
        if (baseProperties[key] !== undefined) {
            clean[key] = baseProperties[key];
        }
    }

    if (platform === "web") {
        const currentUa = typeof baseProperties.browser_user_agent === "string"
            ? baseProperties.browser_user_agent
            : undefined;
        clean.os = baseProperties.os ?? resolveDesktopProfile(detectHostPlatform() === "web" ? "windows" : detectHostPlatform() as DesktopPlatform).os;
        clean.browser = "Chrome";
        clean.device = "";
        clean.browser_user_agent = buildWebUserAgent(currentUa);
        clean.browser_version = detectChromeVersion(currentUa);
        if (baseProperties.os_version !== undefined) clean.os_version = baseProperties.os_version;
        if (baseProperties.release_channel !== undefined) clean.release_channel = baseProperties.release_channel;
        if (baseProperties.client_build_number !== undefined) clean.client_build_number = baseProperties.client_build_number;
        return clean;
    }

    // Mobile / Console / VR: emit a clean, non-contradictory platform identity
    // without leaking Linux/Windows/macOS Electron/native desktop fields.
    clean.os = info.os;
    clean.browser = info.browser;
    clean.device = info.device ?? "";
    if (clean.system_locale === undefined) {
        clean.system_locale = "en-US";
    }
    return clean;
}

export default definePlugin({
    id: "PlatformEmulator",
    name: "PlatformEmulator",
    description: "PlatformEmulator allows you to spoof your Discord platform (Windows, Linux, macOS, Web, Android, iOS, Console, VR). (dx maintains it, dont ask x2b for support with this)",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.sirphantom89, TestcordDevs.x2b],
    startAt: StartAt.Init,
    settings,
    settingsAboutComponent: () => (
        <Notice.Warning>
            Platform spoofing modifies Discord's Gateway IDENTIFY payload (and SuperProperties for Desktop OS picks). Desktop-to-Desktop spoofing (Windows/Linux/macOS) is kept consistent across Gateway and REST, whereas Mobile, Console, and VR spoofing still carry non-zero risk of Discord session invalidation or verification prompts.
        </Notice.Warning>
    ),
    patches: [
        {
            find: "getSuperPropertiesBase64:",
            predicate: () => isDesktopSpoofingActive(),
            replacement: {
                // Keep REST X-Super-Properties and Gateway handleIdentify() synchronized
                // with the spoofed Desktop OS profile so REST and Gateway never contradict.
                match: /function (\i)\((\i)\)\{(\i)=(\i)\((\i)=\{\.\.\.\5,\.\.\.\2\}\)\}/,
                replace: "function $1($2){$3=$4($5=$self.applySuperProperties({...$5,...$2}))}"
            }
        },
        {
            find: "_doIdentify(){",
            predicate: () => isSpoofingActive(),
            replacement: [
                {
                    // Belt-and-suspenders fallback in case window._ws exists when GatewaySocket
                    // connects (normal Desktop startup is already intercepted at StartAt.Init).
                    match: /window\._ws=null,null!=(\i)/,
                    replace: "window._ws=null,$self.closeFastConnect($1),false"
                },
                {
                    // Build a clean, internally consistent IDENTIFY properties object.
                    match: /(?<="\[IDENTIFY\]"\);let \i=\{.{0,100}?\bproperties:)\i(?=[,}])/,
                    replace: "$self.buildIdentifyProperties($&)"
                },
            ]
        }
    ],
    start() {
        if (isSpoofingActive()) {
            installFastConnectGuard();
        }
    },
    stop() {
        if (pendingReconnectTimer != null) {
            clearTimeout(pendingReconnectTimer);
            pendingReconnectTimer = null;
        }
        uninstallFastConnectGuard();
    },
    applySuperProperties(properties: Record<string, any>): Record<string, any> {
        if (!isDesktopSpoofingActive()) return properties;
        const selected = getSelectedPlatform() as DesktopPlatform;
        return applyDesktopProperties(properties, selected);
    },
    buildIdentifyProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
        if (!isSpoofingActive()) return baseProperties;
        const selected = getSelectedPlatform();
        if (selected === "native") return baseProperties;
        if (DESKTOP_PLATFORMS.has(selected)) {
            return applyDesktopProperties(baseProperties, selected as DesktopPlatform);
        }
        return buildNonDesktopIdentifyProperties(baseProperties, selected as Exclude<PlatformKey, "native" | DesktopPlatform>);
    },
    closeFastConnect(fastConnect: { ws?: Record<string, any>; } | null | undefined) {
        neutralizeFastConnectSocket(fastConnect);
    },
    commands: [
        {
            name: "verify-platform",
            description: "Verify the spoofed platform by triggering a reconnect and displaying the current spoof.",
            execute: (_args, ctx) => {
                const platform = getSelectedPlatform();
                if (platform === "native" || !isSpoofingActive()) {
                    const host = detectHostPlatform();
                    sendBotMessage(ctx.channel.id, {
                        content: `PlatformEmulator is currently inactive (using native host platform: ${host}). Select a different platform in settings and restart Discord to spoof.`,
                        author: {
                            username: "PlatformEmulator"
                        }
                    });
                    return;
                }

                const info = infos[platform];
                const summary = info.os ? `${info.os} (${info.browser})` : `${info.label} (${info.browser})`;
                const aggressive = settings.store.aggressiveSpoofing && DESKTOP_PLATFORMS.has(platform)
                    ? ` | Aggressive: ${settings.store.aggressiveLevel ?? "medium"}`
                    : "";

                const now = Date.now();
                const remainingMs = RECONNECT_COOLDOWN_MS - (now - lastReconnectAt);
                if (remainingMs > 0) {
                    const seconds = Math.ceil(remainingMs / 1000);
                    sendBotMessage(ctx.channel.id, {
                        content: `Current spoofed platform: ${summary}${aggressive}. Please wait ${seconds}s before reconnecting again to avoid triggering Discord rate limits or verification checks.`,
                        author: {
                            username: "PlatformEmulator"
                        }
                    });
                    return;
                }

                const gatewayStore = findByProps("getSocket");
                const socket = gatewayStore?.getSocket?.();
                if (!socket || typeof socket.close !== "function" || typeof socket.connect !== "function") {
                    sendBotMessage(ctx.channel.id, {
                        content: `Current spoofed platform: ${summary}${aggressive}. Could not access the Gateway socket directly — restart Discord to apply the new IDENTIFY payload.`,
                        author: {
                            username: "PlatformEmulator"
                        }
                    });
                    return;
                }

                lastReconnectAt = now;
                sendBotMessage(ctx.channel.id, {
                    content: `Current spoofed platform: ${summary}${aggressive}. Reconnecting Gateway to send a fresh IDENTIFY payload.`,
                    author: {
                        username: "PlatformEmulator"
                    }
                });

                // close() without keepSession clears sessionId/token so connect() sends
                // a fresh IDENTIFY rather than RESUME (which does not resend properties).
                if (pendingReconnectTimer != null) {
                    clearTimeout(pendingReconnectTimer);
                    pendingReconnectTimer = null;
                }
                socket.close();
                pendingReconnectTimer = setTimeout(() => {
                    pendingReconnectTimer = null;
                    try {
                        socket.connect();
                    } catch {
                        // Gateway already reconnecting or closed cleanly.
                    }
                }, 1000);
            }
        }
    ]
});
