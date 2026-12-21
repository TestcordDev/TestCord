/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sendBotMessage } from "@api/Commands/commandHelpers";
import { definePluginSettings } from "@api/Settings";
import { Notice } from "@components/Notice";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, StartAt } from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

import {
    applyPlatformProperties,
    deriveDeterministicUuid,
    DESKTOP_PLATFORMS,
    type DesktopPlatform,
    normalizePlatformKey,
    PLATFORM_INFOS,
    type PlatformKey,
} from "./profiles";

const logger = new Logger("PlatformEmulator");
const VENDOR_ID_STORAGE_KEY = "PlatformEmulator_vendor_id";

let fastConnectTrapInstalled = false;
let cachedVendorId: string | null = null;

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

function getOrCreateVendorId(baseProperties: Record<string, any>): string {
    if (cachedVendorId) return cachedVendorId;
    try {
        const stored = typeof window !== "undefined" ? window.localStorage?.getItem(VENDOR_ID_STORAGE_KEY) : null;
        if (stored) {
            cachedVendorId = stored;
            return stored;
        }
    } catch { /* ignore */ }

    const seed = String(
        baseProperties.installation_id
        ?? baseProperties.client_launch_id
        ?? baseProperties.launch_signature
        ?? "testcord-platform-emulator"
    );
    const derived = deriveDeterministicUuid(seed);
    cachedVendorId = derived;
    try {
        if (typeof window !== "undefined") {
            window.localStorage?.setItem(VENDOR_ID_STORAGE_KEY, derived);
        }
    } catch { /* ignore */ }
    return derived;
}

const settings = definePluginSettings({
    plateforme: {
        type: OptionType.SELECT,
        description: "The platform to spoof (Native disables spoofing so fast-connect, headers, and SuperProperties stay untouched)",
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
    },
});

let bootPlatformSnapshot: PlatformKey | null = null;

function getSelectedPlatform(): PlatformKey {
    return normalizePlatformKey(settings.store.plateforme);
}

function getEffectivePlatform(): PlatformKey {
    // Lock the active profile to the startup selection so changing settings
    // before restarting cannot desync IDENTIFY, X-Super-Properties, and native headers.
    if (bootPlatformSnapshot === null) {
        bootPlatformSnapshot = getSelectedPlatform();
    }
    return bootPlatformSnapshot;
}

function isSpoofingActive(): boolean {
    const selected = getEffectivePlatform();
    if (selected === "native") return false;
    const host = detectHostPlatform();
    if (selected === host && !(settings.store.aggressiveSpoofing && DESKTOP_PLATFORMS.has(selected))) {
        return false;
    }
    return true;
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

function buildCoherentProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
    if (!isSpoofingActive()) return baseProperties;
    const platform = getEffectivePlatform();
    if (platform === "native") return baseProperties;

    const hostPlatform = detectHostPlatform();
    const vendorId = platform === "android" || platform === "mobile"
        ? getOrCreateVendorId(baseProperties)
        : undefined;

    return applyPlatformProperties(baseProperties, {
        platform,
        hostPlatform,
        aggressiveSpoofing: settings.store.aggressiveSpoofing,
        aggressiveLevel: settings.store.aggressiveLevel,
        currentUa: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
        vendorId,
    });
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
            PlatformEmulator keeps REST X-Super-Properties, HTTP User-Agent/Client Hints (on Desktop), and Gateway IDENTIFY synchronized across every platform option. Desktop-to-Desktop spoofing is safest; non-desktop spoofing (Mobile, Console, VR, Web) still carries non-zero risk because Discord Desktop&apos;s Gateway capabilities and TLS fingerprint still differ from native mobile/console/VR apps.
        </Notice.Warning>
    ),
    patches: [
        {
            find: "getSuperPropertiesBase64:",
            predicate: () => isSpoofingActive(),
            replacement: {
                // Keep REST X-Super-Properties and Gateway handleIdentify() synchronized
                // across ALL active spoofed platforms so REST and Gateway never contradict.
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
                    // Normalize the final IDENTIFY properties object right before sending.
                    match: /(?<="\[IDENTIFY\]"\);let \i=\{.{0,100}?\bproperties:)\i(?=[,}])/,
                    replace: "$self.buildIdentifyProperties($&)"
                },
            ]
        }
    ],
    flux: {
        CONNECTION_CLOSED(event: { code?: number; reason?: string; }) {
            if (event?.code !== 4004 || !isSpoofingActive()) return;
            const platform = getEffectivePlatform();
            const label = platform === "native" ? "Native" : PLATFORM_INFOS[platform].label;
            logger.warn(
                `Gateway closed with 4004 (${event.reason ?? "Authentication failed"}) while spoofing "${label}". If you keep getting logged out, switch PlatformEmulator to Native and restart.`
            );
            try {
                showToast(
                    `PlatformEmulator (${label}): Discord rejected the session (4004). Switch to Native and restart if chat won't load.`,
                    Toasts.Type.FAILURE
                );
            } catch { /* ignore */ }
        }
    },
    start() {
        bootPlatformSnapshot = getSelectedPlatform();
        if (isSpoofingActive()) {
            installFastConnectGuard();
        }
    },
    stop() {
        uninstallFastConnectGuard();
    },
    applySuperProperties(properties: Record<string, any>): Record<string, any> {
        return buildCoherentProperties(properties);
    },
    buildIdentifyProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
        return buildCoherentProperties(baseProperties);
    },
    closeFastConnect(fastConnect: { ws?: Record<string, any>; } | null | undefined) {
        neutralizeFastConnectSocket(fastConnect);
    },
    commands: [
        {
            name: "verify-platform",
            description: "Display the active spoof profile. Restart Discord to apply it without forcing a Gateway reconnect.",
            execute: (_args, ctx) => {
                const platform = getEffectivePlatform();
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

                const info = PLATFORM_INFOS[platform];
                const summary = info.os ? `${info.os} (${info.browser})` : `${info.label} (${info.browser})`;
                const aggressive = settings.store.aggressiveSpoofing && DESKTOP_PLATFORMS.has(platform)
                    ? ` | Aggressive: ${settings.store.aggressiveLevel ?? "medium"}`
                    : "";

                 sendBotMessage(ctx.channel.id, {
                     content: `Current spoofed platform: ${summary}${aggressive}. The profile is applied on the next Discord restart; no Gateway reconnect was forced so the current session remains intact.`,
                     author: {
                         username: "PlatformEmulator"
                     }
                 });
            }
        }
    ]
});
