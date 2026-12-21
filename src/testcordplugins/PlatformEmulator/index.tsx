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
import definePlugin, { OptionType, type PluginNative, StartAt } from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

import {
    applyPlatformProperties,
    deriveDeterministicUuid,
    DESKTOP_PLATFORMS,
    type DesktopPlatform,
    generateMobileLaunchSignature,
    MOBILE_RNA_PLATFORMS,
    normalizePlatformKey,
    PLATFORM_INFOS,
    type PlatformKey,
    shouldAvoidNativeZstd,
    shouldUseJsonGatewayEncoding,
    usesSuperPropertiesSync,
} from "./profiles";

const logger = new Logger("PlatformEmulator");
const VENDOR_ID_STORAGE_KEY = "PlatformEmulator_vendor_id";

const Native = (typeof IS_DISCORD_DESKTOP !== "undefined" && IS_DISCORD_DESKTOP && typeof VencordNative !== "undefined")
    ? (VencordNative.pluginHelpers?.PlatformEmulator as PluginNative<typeof import("./native")> | undefined)
    : undefined;

let fastConnectTrapInstalled = false;
let cachedVendorId: string | null = null;

interface BootSnapshot {
    platform: PlatformKey;
    aggressiveSpoofing: boolean;
    aggressiveLevel: string;
    mobileLaunchSignature: string;
}

let bootSnapshot: BootSnapshot | null = null;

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
            { label: "Xbox (Console — Embedded Gateway)", value: "xbox" },
            { label: "PlayStation (Console — Embedded Gateway)", value: "playstation" },
            { label: "VR Headset (Meta Quest — Higher Risk)", value: "vr" }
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

function getSelectedPlatform(): PlatformKey {
    return normalizePlatformKey(settings.store.plateforme);
}

function captureBootSnapshot(): BootSnapshot {
    // Lock all startup settings so changing options before restarting cannot
    // desync IDENTIFY, X-Super-Properties, Gateway encoding, and native headers.
    bootSnapshot = {
        platform: getSelectedPlatform(),
        aggressiveSpoofing: Boolean(settings.store.aggressiveSpoofing),
        aggressiveLevel: String(settings.store.aggressiveLevel ?? "medium"),
        mobileLaunchSignature: generateMobileLaunchSignature(),
    };
    return bootSnapshot;
}

function getBootSnapshot(): BootSnapshot {
    return bootSnapshot ?? captureBootSnapshot();
}

function getEffectivePlatform(): PlatformKey {
    return getBootSnapshot().platform;
}

function isPlatformActiveForState(platform: PlatformKey, aggressiveSpoofing: boolean): boolean {
    if (platform === "native") return false;
    const host = detectHostPlatform();
    if (platform === host && !(aggressiveSpoofing && DESKTOP_PLATFORMS.has(platform))) {
        return false;
    }
    return true;
}

function isSpoofingActive(): boolean {
    const snap = getBootSnapshot();
    return isPlatformActiveForState(snap.platform, snap.aggressiveSpoofing);
}

function shouldPatchSuperProperties(): boolean {
    if (!isSpoofingActive()) return false;
    return usesSuperPropertiesSync(getEffectivePlatform());
}

function syncNativeHeaderProfile(platform: PlatformKey): void {
    try {
        void Native?.syncActivePlatform?.(platform);
    } catch { /* ignore */ }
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
    const snap = getBootSnapshot();
    const { platform } = snap;
    if (platform === "native") return baseProperties;

    const hostPlatform = detectHostPlatform();
    const isMobileRna = MOBILE_RNA_PLATFORMS.has(platform);
    const vendorId = isMobileRna ? getOrCreateVendorId(baseProperties) : undefined;

    return applyPlatformProperties(baseProperties, {
        platform,
        hostPlatform,
        aggressiveSpoofing: snap.aggressiveSpoofing,
        aggressiveLevel: snap.aggressiveLevel,
        currentUa: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
        vendorId,
        mobileLaunchSignature: isMobileRna ? snap.mobileLaunchSignature : undefined,
    });
}

function formatPlatformSummary(platform: PlatformKey, aggressiveSpoofing: boolean, aggressiveLevel: string): string {
    if (platform === "native") return "Native";
    const info = PLATFORM_INFOS[platform];
    const base = info.os ? `${info.os} (${info.browser})` : `${info.label} (${info.browser})`;
    const aggressive = aggressiveSpoofing && DESKTOP_PLATFORMS.has(platform)
        ? ` | Aggressive: ${aggressiveLevel}`
        : "";
    return `${base}${aggressive}`;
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
            PlatformEmulator aligns Gateway IDENTIFY, Gateway wire encoding, REST X-Super-Properties (where applicable), and scoped HTTP/WebSocket headers. Desktop-to-Desktop and Web are safest. Xbox and PlayStation isolate an authentic Discord Embedded Gateway session while keeping REST native Desktop to avoid outdated-build breakage. Mobile and VR still carry non-zero risk because Electron&apos;s TLS fingerprint and Gateway capabilities still differ from native apps.
        </Notice.Warning>
    ),
    patches: [
        {
            find: "getSuperPropertiesBase64:",
            predicate: () => shouldPatchSuperProperties(),
            replacement: {
                // Keep REST X-Super-Properties and Gateway handleIdentify() synchronized
                // for Desktop, Web, Mobile, and VR profiles (skipped for Embedded consoles).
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
                {
                    // Force JSON Gateway encoding (instead of Desktop-only ETF) for Web, Mobile,
                    // Console, and VR profiles so the WebSocket URL/wire format matches the spoof.
                    match: /let (\i)=void 0!==(\i)\?\2:(\i);(\i\.\i\.isDiscordGatewayPlaintextSet\(\))&&\(\1=\3\)/,
                    replace: "let $1=void 0!==$2?$2:$3;($4||$self.shouldUseJsonGatewayEncoding())&&($1=$3)"
                },
                {
                    // Disable Desktop native discord_zstd on Web and Console Embedded profiles
                    // so Discord falls through cleanly to zlib-stream + json.
                    match: /static canUse\(\)\{return ([^}]+)\}getAlgorithm\(\)\{return"zstd-stream"\}/,
                    replace: "static canUse(){return !$self.shouldAvoidNativeZstd()&&($1)}getAlgorithm(){return\"zstd-stream\"}"
                },
            ]
        }
    ],
    flux: {
        CONNECTION_CLOSED(event: { code?: number; reason?: string; }) {
            if (event?.code !== 4004 || !isSpoofingActive()) return;
            const platform = getEffectivePlatform();
            const label = platform === "native" ? "Native" : PLATFORM_INFOS[platform].label;

            // Circuit-break: automatically reset to Native so the client cannot
            // loop on a rejected spoof profile and escalate into global revocation.
            try {
                settings.store.plateforme = "native";
            } catch { /* ignore */ }
            syncNativeHeaderProfile("native");

            logger.warn(
                `Gateway closed with 4004 (${event.reason ?? "Authentication failed"}) while spoofing "${label}". Automatically reset PlatformEmulator to Native to protect the session.`
            );
            try {
                showToast(
                    `PlatformEmulator (${label}): Discord rejected the session (4004). Auto-reset to Native — restart Discord before signing back in.`,
                    Toasts.Type.FAILURE
                );
            } catch { /* ignore */ }
        }
    },
    start() {
        captureBootSnapshot();
        if (isSpoofingActive()) {
            syncNativeHeaderProfile(getEffectivePlatform());
            installFastConnectGuard();
        } else {
            syncNativeHeaderProfile("native");
        }
    },
    stop() {
        uninstallFastConnectGuard();
        syncNativeHeaderProfile("native");
    },
    applySuperProperties(properties: Record<string, any>): Record<string, any> {
        if (!shouldPatchSuperProperties()) return properties;
        return buildCoherentProperties(properties);
    },
    buildIdentifyProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
        return buildCoherentProperties(baseProperties);
    },
    shouldUseJsonGatewayEncoding(): boolean {
        return isSpoofingActive() && shouldUseJsonGatewayEncoding(getEffectivePlatform());
    },
    shouldAvoidNativeZstd(): boolean {
        return isSpoofingActive() && shouldAvoidNativeZstd(getEffectivePlatform());
    },
    closeFastConnect(fastConnect: { ws?: Record<string, any>; } | null | undefined) {
        neutralizeFastConnectSocket(fastConnect);
    },
    commands: [
        {
            name: "verify-platform",
            description: "Display the active spoof profile and any pending platform change waiting for restart.",
            execute: (_args, ctx) => {
                const snap = getBootSnapshot();
                const pendingPlatform = getSelectedPlatform();
                const pendingAggressive = Boolean(settings.store.aggressiveSpoofing);
                const pendingLevel = String(settings.store.aggressiveLevel ?? "medium");
                const active = isSpoofingActive();
                const pendingActive = isPlatformActiveForState(pendingPlatform, pendingAggressive);
                const hasPendingChange = pendingPlatform !== snap.platform
                    || pendingAggressive !== snap.aggressiveSpoofing
                    || pendingLevel !== snap.aggressiveLevel;

                if (!active) {
                    const host = detectHostPlatform();
                    const pendingNote = pendingActive
                        ? ` Pending profile "${formatPlatformSummary(pendingPlatform, pendingAggressive, pendingLevel)}" will take effect after you restart Discord.`
                        : " Select a different platform in settings and restart Discord to spoof.";
                    sendBotMessage(ctx.channel.id, {
                        content: `PlatformEmulator is currently inactive (using native host platform: ${host}).${pendingNote}`,
                        author: {
                            username: "PlatformEmulator"
                        }
                    });
                    return;
                }

                const activeSummary = formatPlatformSummary(snap.platform, snap.aggressiveSpoofing, snap.aggressiveLevel);
                const pendingNote = hasPendingChange
                    ? ` Pending change to "${formatPlatformSummary(pendingPlatform, pendingAggressive, pendingLevel)}" will apply on your next Discord restart.`
                    : " Spoofing is live for this session; no Gateway reconnect was forced.";

                sendBotMessage(ctx.channel.id, {
                    content: `Active spoofed platform: ${activeSummary}.${pendingNote}`,
                    author: {
                        username: "PlatformEmulator"
                    }
                });
            }
        }
    ]
});
