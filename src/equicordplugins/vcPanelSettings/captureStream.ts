/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { PluginNative } from "@utils/types";
import { MediaEngineStore } from "@webpack/common";

type NativeApi = PluginNative<typeof import("./native")>;
type SettingsApi = {
    store: {
        enforceCaptureStream: boolean;
        alsoSetSystemDefault: boolean;
        debugCaptureLogs: boolean;
    };
};

let watcher: ReturnType<typeof setInterval> | null = null;
let lastDevice: string | null | undefined;
let lastEnabled = false;
let lastSystemDefault = false;
let syncing = false;

function selectedDeviceName() {
    const id = MediaEngineStore.getInputDeviceId?.();
    if (!id || id === "default") return null;
    return MediaEngineStore.getInputDevices?.()?.[id]?.name ?? id;
}

export function startCaptureStreamEnforcement(native: NativeApi | undefined, settings: SettingsApi) {
    stopCaptureStreamEnforcement(native);
    if (!native) return;

    const sync = async () => {
        const enabled = settings.store.enforceCaptureStream;
        const device = enabled ? selectedDeviceName() : null;
        const systemDefault = enabled && settings.store.alsoSetSystemDefault;
        if (syncing || (device === lastDevice && enabled === lastEnabled && systemDefault === lastSystemDefault)) return;

        syncing = true;
        lastDevice = device;
        lastEnabled = enabled;
        lastSystemDefault = systemDefault;
        try {
            const result = await native.pinDevice(device, systemDefault);
            if (settings.store.debugCaptureLogs) console.log("[VCPanelSettings] capture stream", result);
        } catch (error) {
            console.error("[VCPanelSettings] capture stream enforcement failed", error);
        } finally {
            syncing = false;
        }
    };

    watcher = setInterval(() => void sync(), 250);
    void sync();
}

export function stopCaptureStreamEnforcement(native: NativeApi | undefined) {
    if (watcher !== null) {
        clearInterval(watcher);
        watcher = null;
    }
    lastDevice = undefined;
    lastEnabled = false;
    lastSystemDefault = false;
    if (native) void native.unpinDevice();
}
