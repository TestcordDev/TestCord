/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sendBotMessage } from "@api/Commands/commandHelpers";
import { definePluginSettings } from "@api/Settings";
import { Notice } from "@components/Notice";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByProps } from "@webpack";

interface PlatformInfo {
    label: string;
    browser: string;
    os?: string;
}

// Discord determines `client_status` (desktop, web, mobile, embedded, vr) from
// `properties.browser`. Only desktop picks override `os`; leaving `os`, `os_version`,
// `client_build_number`, and `browser_user_agent` intact for web/mobile/console/VR
// avoids sending contradictory or invalid OS metadata (e.g. `os: "Web"` or Windows
// build numbers paired with `os: "iOS"`), which triggers Discord anti-abuse checks.
const infos: Record<string, PlatformInfo> = {
    windows: { label: "Windows", os: "Windows", browser: "Discord Client" },
    linux: { label: "Linux", os: "Linux", browser: "Discord Client" },
    macos: { label: "macOS", os: "Mac OS X", browser: "Discord Client" },
    android: { label: "Android", browser: "Discord Android" },
    mobile: { label: "iOS (iPhone)", browser: "Discord iOS" },
    xbox: { label: "Xbox", browser: "Discord Embedded" },
    playstation: { label: "PlayStation", browser: "Discord Embedded" },
    vr: { label: "VR Headset", browser: "Discord VR" },
    web: { label: "Web", browser: "Discord Web" },
};

const DESKTOP_PLATFORMS = new Set(["windows", "linux", "macos"]);
function matchesHost(platform: string) {
    return IS_WEB ? platform === "web" : DESKTOP_PLATFORMS.has(platform);
}

const RECONNECT_COOLDOWN_MS = 15_000;

let lastReconnectAt = 0;
let pendingReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function detectChromeVersion(): string {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const match = /Chrome\/(\d+\.\d+\.\d+\.\d+)/.exec(ua);
    return match?.[1] ?? "134.0.0.0";
}

// Desktop OS profiles used for optional aggressive (deep) IDENTIFY spoofing.
function resolveDesktopProfile(platform: string): { os: string; osVersion: string; userAgent: string; } | null {
    const chrome = detectChromeVersion();
    switch (platform) {
        case "windows":
            return {
                os: "Windows",
                osVersion: "10.0.22631",
                userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
            };
        case "macos":
            return {
                os: "Mac OS X",
                osVersion: "14.7.0",
                userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
            };
        case "linux":
            return {
                os: "Linux",
                osVersion: "6.6.0",
                userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
            };
        default:
            return null;
    }
}

const settings = definePluginSettings({
    plateforme: {
        type: OptionType.SELECT,
        description: "The platform to spoof",
        restartNeeded: true,
        default: "windows",
        options: [
            { label: "Windows", value: "windows", default: true },
            { label: "Linux", value: "linux" },
            { label: "macOS", value: "macos" },
            { label: "Android", value: "android" },
            { label: "iOS (iPhone)", value: "mobile" },
            { label: "Xbox", value: "xbox" },
            { label: "PlayStation", value: "playstation" },
            { label: "VR Headset", value: "vr" },
            { label: "Web", value: "web" }
        ],
    },
    aggressiveSpoofing: {
        type: OptionType.BOOLEAN,
        description: "Enable aggressive desktop OS spoofing (injects extra IDENTIFY metadata on Windows/Linux/macOS picks only). Off by default to minimize Discord verification prompts.",
        restartNeeded: true,
        default: false
    },
    aggressiveLevel: {
        type: OptionType.SELECT,
        description: "How much extra desktop metadata to spoof when aggressive spoofing is enabled",
        restartNeeded: true,
        default: "medium",
        options: [
            { label: "Low (device + locale)", value: "low" },
            { label: "Medium (+ OS version + referrer)", value: "medium", default: true },
            { label: "High (+ desktop user agent)", value: "high" }
        ]
    }
});

export default definePlugin({
    id: "PlatformEmulator",
    name: "PlatformEmulator",
    description: "PlatformEmulator allows you to spoof your Discord platform (Windows, Linux, Android, iOS, etc.), with optional aggressive OS/client metadata spoofing. (dx maintains it, dont ask x2b for support with this)",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.sirphantom89, TestcordDevs.x2b],
    settings,
    settingsAboutComponent: () => (
        <Notice.Warning>
            Gateway identity changes apply only within this client's platform family. Other selections leave the connection unchanged. Aggressive mode can trigger account verification.
        </Notice.Warning>
    ),
    patches: [
        {
            find: "_doIdentify(){",
            replacement: [
                {
                    // Clear window._ws and cleanly close any pre-opened fast-connect socket
                    // so Discord does not keep a conflicting Desktop session alive alongside
                    // our spoofed IDENTIFY session.
                    match: /window\._ws=null,null!=(\i)/,
                    replace: "window._ws=null,$self.closeFastConnect($1),false"
                },
                {
                    // Keep the overrides inside the gateway's existing `properties` object.
                    match: /(?<="\[IDENTIFY\]"\);let \i=\{.{0,100}?\bproperties:)\i(?=[,}])/,
                    replace: "{...$&,...$self.getData(),...$self.getIdentifyOverrides()}"
                },
            ]
        }
    ],
    getData(): Record<string, string> {
        const selected = settings.store.plateforme ?? "windows";
        if (!matchesHost(selected)) return {};
        const info = infos[selected] ?? infos.windows;

        return info.os
            ? { os: info.os, browser: info.browser }
            : { browser: info.browser };
    },
    closeFastConnect(fastConnect: { ws?: { close?: (code?: number) => void; }; } | null | undefined) {
        try {
            fastConnect?.ws?.close?.(1000);
        } catch {
            // Ignore errors if the fast-connect socket is already closed or unavailable.
        }
    },
    getIdentifyOverrides(): Record<string, string> {
        // No-op unless aggressive spoofing is explicitly enabled for a desktop platform.
        // Never inject desktop OS/UA fields onto mobile/console/VR/web sessions.
        if (IS_WEB || !settings.store.aggressiveSpoofing) return {};

        const platform = settings.store.plateforme ?? "windows";
        if (!DESKTOP_PLATFORMS.has(platform)) return {};
        const profile = resolveDesktopProfile(platform);
        if (!profile) return {};

        const level = settings.store.aggressiveLevel ?? "medium";

        // Low: minimal extra fields merged into IDENTIFY d.properties.
        const overrides: Record<string, string> = {
            os: profile.os,
            device: "",
            system_locale: "en-US"
        };

        if (level === "medium" || level === "high") {
            overrides.os_version = profile.osVersion;
            overrides.referrer = "";
            overrides.referring_domain = "";
        }

        if (level === "high") {
            overrides.browser_user_agent = profile.userAgent;
            // browser, client_version, client_build_number, and release_channel are
            // deliberately NOT spoofed: fake build numbers or mismatched browser fields
            // are strong invalid-session / verification triggers.
        }

        return overrides;
    },
    stop() {
        if (pendingReconnectTimer != null) {
            clearTimeout(pendingReconnectTimer);
            pendingReconnectTimer = null;
        }
    },
    commands: [
        {
            name: "verify-platform",
            description: "Verify the spoofed platform by triggering a reconnect and displaying the current spoof.",
            execute: (_args, ctx) => {
                const platform = settings.store.plateforme ?? "windows";
                const info = infos[platform] ?? infos.windows;
                if (!matchesHost(platform)) {
                    sendBotMessage(ctx.channel.id, { content: `${info.label} is not supported on this client. Gateway identity is unchanged.`, author: { username: "PlatformEmulator" } });
                    return;
                }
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
