/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { app, type IpcMainInvokeEvent, session } from "electron";

import {
    applySpoofedRequestHeaders,
    type DesktopPlatform,
    normalizePlatformKey,
    type PlatformKey,
    shouldSpoofHeadersForUrl,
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

function getConfiguredSpoofPlatform(): PlatformKey {
    const store = (RendererSettings.store.plugins as Record<string, PlatformEmulatorSettings> | undefined)?.PlatformEmulator;
    if (!store?.enabled) return "native";
    return normalizePlatformKey(store.plateforme);
}

const hostPlatform = getHostPlatform();
let activePlatform: PlatformKey = getConfiguredSpoofPlatform();
let headerHookInstalled = false;

function installHeaderSync() {
    if (headerHookInstalled) return;
    headerHookInstalled = true;

    activePlatform = getConfiguredSpoofPlatform();

    // Always install once so a renderer soft-reload (Ctrl+R) after changing
    // platform settings can resync via syncActivePlatform() without restarting
    // the Electron main process. Uses <all_urls> because Testcord's webRequest
    // multiplexer only expands <all_urls> to match wss:// Gateway upgrades.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
        if (activePlatform === "native" || activePlatform === hostPlatform) {
            return callback({ requestHeaders: details.requestHeaders });
        }

        if (!shouldSpoofHeadersForUrl(details.url, activePlatform)) {
            return callback({ requestHeaders: details.requestHeaders });
        }

        const nextHeaders = applySpoofedRequestHeaders(details.requestHeaders, activePlatform, hostPlatform);
        callback({ requestHeaders: nextHeaders });
    });
}

export function syncActivePlatform(_event: IpcMainInvokeEvent, platform: unknown): PlatformKey {
    activePlatform = normalizePlatformKey(platform);
    return activePlatform;
}

if (app.isReady()) installHeaderSync();
else app.whenReady().then(installHeaderSync);
