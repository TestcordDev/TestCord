/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { app, session } from "electron";

import {
    applySpoofedRequestHeaders,
    type DesktopPlatform,
    isDiscordTrafficUrl,
    normalizePlatformKey,
    type PlatformKey,
} from "./profiles";

interface PlatformEmulatorSettings {
    enabled?: boolean;
    plateforme?: string;
}

function getHostPlatform(): DesktopPlatform {
    if (process.platform === "darwin") return "macos";
    if (process.platform === "linux") return "linux";
    return "windows";
}

function getActiveSpoofPlatform(): PlatformKey {
    const store = (RendererSettings.store.plugins as Record<string, PlatformEmulatorSettings> | undefined)?.PlatformEmulator;
    if (!store?.enabled) return "native";
    return normalizePlatformKey(store.plateforme);
}

let headerHookInstalled = false;
function installHeaderSync() {
    if (headerHookInstalled) return;
    headerHookInstalled = true;

    const hostPlatform = getHostPlatform();
    const bootPlatform = getActiveSpoofPlatform();
    if (bootPlatform === "native" || bootPlatform === hostPlatform) return;

    // Uses <all_urls> because Testcord's webRequest multiplexer only expands
    // <all_urls> to match wss:// Gateway upgrades alongside https:// REST calls.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
        if (!isDiscordTrafficUrl(details.url)) {
            return callback({ requestHeaders: details.requestHeaders });
        }

        const nextHeaders = applySpoofedRequestHeaders(details.requestHeaders, bootPlatform, hostPlatform);
        callback({ requestHeaders: nextHeaders });
    });
}

if (app.isReady()) installHeaderSync();
else app.whenReady().then(installHeaderSync);
