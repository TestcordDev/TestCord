/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { DATA_DIR } from "@main/utils/constants";

import { CLIENT_NAME, CLIENT_VERSION } from "./constants";
import { errorMessage, log, state } from "./state";
import type { YnisonVersion } from "./ynisonTypes";

let deviceIdPromise: Promise<string> | null = null;

function deviceIdPath(): string {
    return join(DATA_DIR, "ymusicsync-device.json");
}

async function persistDeviceId(deviceId: string): Promise<void> {
    try {
        await mkdir(DATA_DIR, { recursive: true });
        await writeFile(deviceIdPath(), JSON.stringify({ deviceId }), "utf8");
    } catch (error) {
        log(`Could not persist device id: ${errorMessage(error)}`);
    }
}

export function ensureDeviceId(): Promise<string> {
    if (state.deviceId) return Promise.resolve(state.deviceId);
    if (deviceIdPromise) return deviceIdPromise;

    deviceIdPromise = (async () => {
        try {
            const raw = await readFile(deviceIdPath(), "utf8");
            const stored = JSON.parse(raw);
            if (typeof stored?.deviceId === "string" && stored.deviceId.length > 0) {
                state.deviceId = stored.deviceId;
                return state.deviceId;
            }
        } catch (error) {
            log(`No stored device id, generating a new one: ${errorMessage(error)}`);
        }

        if (!state.deviceId) {
            state.deviceId = randomUUID();
            await persistDeviceId(state.deviceId);
        }
        return state.deviceId;
    })().finally(() => {
        deviceIdPromise = null;
    });

    return deviceIdPromise;
}

export function getDeviceId(): string {
    if (state.deviceId) return state.deviceId;

    state.deviceId = randomUUID();
    void persistDeviceId(state.deviceId);
    return state.deviceId;
}

export function isSelfDevice(deviceId: unknown): boolean {
    return Boolean(state.deviceId) && typeof deviceId === "string" && deviceId === state.deviceId;
}

export function deviceInfo() {
    return {
        app_name: CLIENT_NAME,
        app_version: CLIENT_VERSION,
        title: CLIENT_NAME,
        device_id: getDeviceId(),
        type: "WEB"
    };
}

export function newVersion(): YnisonVersion {
    return {
        device_id: getDeviceId(),
        version: Number.MAX_SAFE_INTEGER - Math.floor(Math.random() * 1000),
        timestamp_ms: Date.now()
    };
}
