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

const infos: Record<string, { os: string; browser: string; }> = {
    windows: { os: "Windows", browser: "Discord Client" },
    linux: { os: "Linux", browser: "Discord Client" },
    macos: { os: "Mac OS X", browser: "Discord Client" },
    android: { os: "Android", browser: "Discord Android" },
    mobile: { os: "iOS", browser: "Discord iOS" },
    xbox: { os: "Xbox", browser: "Discord Embedded" },
    playstation: { os: "PlayStation", browser: "Discord Embedded" },
    vr: { os: "VR", browser: "Discord VR" },
    web: { os: "Web", browser: "Discord Web" },
};

// Desktop OS profiles used for aggressive (deep) IDENTIFY spoofing.
const desktopProfiles: Record<string, { os: string; osVersion: string; userAgent: string; }> = {
    windows: {
        os: "Windows",
        osVersion: "10.0.22631",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    },
    macos: {
        os: "Mac OS X",
        osVersion: "13.6.1",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 13_6_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    },
    linux: {
        os: "Linux",
        osVersion: "6.6.0",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }
};

// IDENTIFY is what Discord's risk system reads. A desktop build that identifies as a
// console or mobile client contradicts its own client_version/capabilities and is a
// session-invalidation signal — that reads as a stolen token and forces a password
// reset. Only spoof inside the host's own family; console/mobile picks stay cosmetic.
const DESKTOP_PLATFORMS = new Set(["windows", "linux", "macos"]);

function hostFamily(): "desktop" | "web" {
    return IS_WEB ? "web" : "desktop";
}

function isIdentifySafe(platform: string): boolean {
    return hostFamily() === "web" ? platform === "web" : DESKTOP_PLATFORMS.has(platform);
}

// Maps the selected platform onto a coherent desktop profile for deep spoofing.
// Non-desktop platforms fall back to Linux since desktop UA strings only make
// sense for desktop operating systems.
function resolveDesktopProfile(platform: string) {
    switch (platform) {
        case "windows":
            return desktopProfiles.windows;
        case "macos":
            return desktopProfiles.macos;
        case "linux":
            return desktopProfiles.linux;
        default:
            return desktopProfiles.linux;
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
        description: "Enable aggressive OS spoofing (injects extra IDENTIFY / client metadata). Choose the depth with the level selector below.",
        restartNeeded: true,
        default: false
    },
    aggressiveLevel: {
        type: OptionType.SELECT,
        description: "How much extra metadata to spoof when aggressive spoofing is enabled",
        restartNeeded: true,
        default: "medium",
        options: [
            { label: "Low (device + locale)", value: "low" },
            { label: "Medium (+ versions + release channel)", value: "medium", default: true },
            { label: "High (+ user agent + client build)", value: "high" }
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
            Aggressive spoofing modifies IDENTIFY and client metadata. Risk is non-zero and may get you warned or banned.
        </Notice.Warning>
    ),
    patches: [
        {
            find: "_doIdentify(){",
            predicate: () => isIdentifySafe(settings.store.plateforme ?? "windows"),
            replacement: [
                {
                    match: /window._ws=null,null!=\i/,
                    replace: "false"
                },
                {
                    // Keep the overrides inside the gateway's existing `properties` object.
                    match: /(?<="\[IDENTIFY\]"\);let \i=\{.{0,100}?\bproperties:)\i(?=[,}])/,
                    replace: "{...$&,...$self.getData(),...$self.getIdentifyOverrides()}"
                },
            ]
        }
    ],
    getData() {
        const selected = settings.store.plateforme ?? "windows";
        if (!isIdentifySafe(selected)) return {};
        const info = infos[selected] ?? infos.windows;

        return {
            os: info.os,
            browser: info.browser
        };
    },
    getIdentifyOverrides(): Record<string, string> {
        // No-op unless aggressive spoofing is explicitly enabled.
        if (!settings.store.aggressiveSpoofing) return {};

        const platform = settings.store.plateforme ?? "windows";
        if (!isIdentifySafe(platform)) return {};
        const level = settings.store.aggressiveLevel ?? "medium";
        const profile = resolveDesktopProfile(platform);

        // Low: minimal extra fields. These are identify `properties` keys; the patch above
        // merges them into the payload's `properties` object.
        const overrides: Record<string, any> = {
            os: profile.os,
            device: "",
            system_locale: "en-US"
        };

        if (level === "medium" || level === "high") {
            overrides.os_version = profile.osVersion;
            overrides.browser_version = "120.0.0.0";
            overrides.referrer = "";
            overrides.referring_domain = "";
        }

        if (level === "high") {
            overrides.browser = "Chrome";
            overrides.browser_user_agent = profile.userAgent;
            // client_version / client_build_number / release_channel are deliberately NOT
            // spoofed: a build number that doesn't exist is itself an invalid-session signal.
        }

        return overrides;
    },
    commands: [
        {
            name: "verify-platform",
            description: "Verify the spoofed platform by triggering a reconnect and displaying the current spoof.",
            execute: (_args, ctx) => {
                const platform = settings.store.plateforme ?? "windows";
                const info = infos[platform] ?? infos.windows;

                if (!isIdentifySafe(platform)) {
                    const family = hostFamily();
                    const allowed = family === "web" ? "Web" : "Windows, Linux, or macOS";
                    sendBotMessage(ctx.channel.id, {
                        content: `IDENTIFY spoofing for ${info.os} (${info.browser}) is blocked on ${family} to prevent Discord session invalidation. Select ${allowed} for active IDENTIFY spoofing.`,
                        author: {
                            username: "PlatformEmulator"
                        }
                    });
                    return;
                }

                const aggressive = settings.store.aggressiveSpoofing
                    ? ` | Aggressive: ${settings.store.aggressiveLevel ?? "medium"}`
                    : "";
                sendBotMessage(ctx.channel.id, {
                    content: `Current spoofed platform: ${info.os} (${info.browser})${aggressive}. Triggering reconnect to send IDENTIFY payload.`,
                    author: {
                        username: "PlatformEmulator"
                    }
                });
                // Trigger reconnect
                const gateway = findByProps("connect", "destroy");
                if (gateway) {
                    gateway.destroy();
                    setTimeout(() => gateway.connect(), 1000);
                }
            }
        }
    ]
});
