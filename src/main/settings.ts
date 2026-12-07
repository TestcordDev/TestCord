/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Settings } from "@api/Settings";
import { IpcEvents } from "@shared/IpcEvents";
import { SettingsStore } from "@shared/SettingsStore";
import { mergeDefaults } from "@utils/mergeDefaults";
import { app, ipcMain } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { rename, unlink, writeFile } from "fs/promises";

import { NATIVE_SETTINGS_FILE, PRESETS_FILE, SETTINGS_DIR, SETTINGS_FILE } from "./utils/constants";

mkdirSync(SETTINGS_DIR, { recursive: true });

function readSettings<T = object>(name: string, file: string): Partial<T> {
    try {
        return JSON.parse(readFileSync(file, "utf-8"));
    } catch (err: any) {
        if (err?.code !== "ENOENT")
            console.error(`Failed to read ${name} settings`, err);

        return {};
    }
}

interface AsyncSettingsWriter {
    schedule(): void;
    flushSync(): void;
}

const activeWriters: AsyncSettingsWriter[] = [];

function createAsyncSettingsWriter(name: string, file: string, getPayload: () => string): AsyncSettingsWriter {
    let dirty = false;
    let writing = false;
    const tmpFile = `${file}.tmp`;

    const run = async () => {
        if (writing) return;
        writing = true;
        try {
            while (dirty) {
                dirty = false;
                const payload = getPayload();
                try {
                    await writeFile(tmpFile, payload, "utf-8");
                    try {
                        await rename(tmpFile, file);
                    } catch {
                        // Windows AV / file locks can briefly reject rename over an existing file;
                        // fall back to a direct async write and remove the leftover temp file.
                        await writeFile(file, payload, "utf-8");
                        await unlink(tmpFile).catch(() => { });
                    }
                } catch (e) {
                    console.error(`Failed to write ${name} settings`, e);
                }
            }
        } finally {
            writing = false;
        }
    };

    const writer: AsyncSettingsWriter = {
        schedule() {
            dirty = true;
            if (!writing) void run();
        },
        flushSync() {
            if (!dirty && !writing) return;
            dirty = false;
            try {
                writeFileSync(file, getPayload(), "utf-8");
            } catch (e) {
                console.error(`Failed to flush ${name} settings`, e);
            }
        }
    };

    activeWriters.push(writer);
    return writer;
}

app?.on?.("before-quit", () => {
    for (const writer of activeWriters) {
        writer.flushSync();
    }
});

export const RendererSettings = new SettingsStore(readSettings<Settings>("renderer", SETTINGS_FILE));

const rendererSettingsWriter = createAsyncSettingsWriter(
    "renderer",
    SETTINGS_FILE,
    () => JSON.stringify(RendererSettings.plain, null, 4)
);

RendererSettings.addGlobalChangeListener(() => {
    rendererSettingsWriter.schedule();
});

ipcMain.handle(IpcEvents.GET_SETTINGS_DIR, () => SETTINGS_DIR);
ipcMain.on(IpcEvents.GET_SETTINGS, e => e.returnValue = RendererSettings.plain);

ipcMain.handle(IpcEvents.SET_SETTINGS, (_, data: Settings, pathToNotify?: string) => {
    RendererSettings.setData(data, pathToNotify);
});

// Presets live in their own file at the shared (prod-level) dir so they persist
// across build flags, instead of being trapped in the per-build settings.json.
ipcMain.handle(IpcEvents.GET_PRESETS, () => readSettings("presets", PRESETS_FILE));
ipcMain.handle(IpcEvents.SET_PRESETS, async (_, data: Record<string, any>) => {
    try {
        // A BigInt plugin setting would make JSON.stringify throw and silently drop
        // the whole write; store it as its string form instead.
        await writeFile(PRESETS_FILE, JSON.stringify(data, (_, v) => typeof v === "bigint" ? v.toString() : v, 4), "utf-8");
    } catch (e) {
        console.error("Failed to write presets", e);
    }
});

export interface NativeSettings {
    plugins: {
        [plugin: string]: {
            [setting: string]: any;
        };
    };
    customCspRules: Record<string, string[]>;
    migratedThemeLinkCsp: boolean;
}

const DefaultNativeSettings: NativeSettings = {
    plugins: {},
    customCspRules: {},
    migratedThemeLinkCsp: false
};

const nativeSettings = readSettings<NativeSettings>("native", NATIVE_SETTINGS_FILE);
mergeDefaults(nativeSettings, DefaultNativeSettings);

export const NativeSettings = new SettingsStore(nativeSettings as NativeSettings);

const nativeSettingsWriter = createAsyncSettingsWriter(
    "native",
    NATIVE_SETTINGS_FILE,
    () => JSON.stringify(NativeSettings.plain, null, 4)
);

NativeSettings.addGlobalChangeListener(() => {
    nativeSettingsWriter.schedule();
});
