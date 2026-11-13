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
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { readFile, rename, unlink, writeFile } from "fs/promises";

import { NATIVE_SETTINGS_FILE, PRESETS_FILE, SETTINGS_DIR, SETTINGS_FILE } from "./utils/constants";

mkdirSync(SETTINGS_DIR, { recursive: true });

const jsonReplacer = (_k: string, v: unknown) => typeof v === "bigint" ? v.toString() : v;
let tmpCounter = 0;

function writeJsonAtomicSync(file: string, data: unknown) {
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(data, jsonReplacer, 4));
        renameSync(tmp, file);
    } catch (err) {
        try { unlinkSync(tmp); } catch { }
        throw err;
    }
}

async function writeJsonAtomic(file: string, data: unknown) {
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    try {
        await writeFile(tmp, JSON.stringify(data, jsonReplacer, 4));
        await rename(tmp, file);
    } catch (err) {
        await unlink(tmp).catch(() => { });
        throw err;
    }
}

function readSettings<T = object>(name: string, file: string): Partial<T> {
    try {
        return JSON.parse(readFileSync(file, "utf-8"));
    } catch (err: any) {
        if (err?.code !== "ENOENT")
            console.error(`Failed to read ${name} settings`, err);

        return {};
    }
}

export const RendererSettings = new SettingsStore(readSettings<Settings>("renderer", SETTINGS_FILE));

let rendererSettingsDirty = false;
let rendererSaveTimer: ReturnType<typeof setTimeout> | null = null;
let rendererWriteInFlight = false;
let rendererSyncGen = 0;

async function flushRendererSettingsAsync() {
    if (rendererWriteInFlight || !rendererSettingsDirty) return;
    rendererWriteInFlight = true;
    while (rendererSettingsDirty) {
        rendererSettingsDirty = false;
        const gen = rendererSyncGen;
        const tmp = `${SETTINGS_FILE}.${process.pid}.${++tmpCounter}.tmp`;
        try {
            await writeFile(tmp, JSON.stringify(RendererSettings.plain, jsonReplacer, 4));
            if (gen === rendererSyncGen) {
                renameSync(tmp, SETTINGS_FILE);
            } else {
                await unlink(tmp).catch(() => { });
            }
        } catch (e) {
            await unlink(tmp).catch(() => { });
            console.error("Failed to write renderer settings", e);
        }
    }
    rendererWriteInFlight = false;
}

RendererSettings.addGlobalChangeListener(() => {
    rendererSettingsDirty = true;
    if (rendererSaveTimer) clearTimeout(rendererSaveTimer);
    rendererSaveTimer = setTimeout(() => {
        rendererSaveTimer = null;
        void flushRendererSettingsAsync();
    }, 200);
});

app.on("before-quit", () => {
    if (rendererSaveTimer) {
        clearTimeout(rendererSaveTimer);
        rendererSaveTimer = null;
    }
    if (rendererSettingsDirty || rendererWriteInFlight) {
        rendererSettingsDirty = false;
        rendererSyncGen++;
        try {
            writeJsonAtomicSync(SETTINGS_FILE, RendererSettings.plain);
        } catch (e) {
            console.error("Failed to write renderer settings", e);
        }
    }
});

ipcMain.handle(IpcEvents.GET_SETTINGS_DIR, () => SETTINGS_DIR);
ipcMain.on(IpcEvents.GET_SETTINGS, e => e.returnValue = RendererSettings.plain);

ipcMain.handle(IpcEvents.SET_SETTINGS, (_, data: Settings, pathToNotify?: string) => {
    RendererSettings.setData(data, pathToNotify);
});

// Presets live in their own file at the shared (prod-level) dir so they persist
// across build flags, instead of being trapped in the per-build settings.json.
ipcMain.handle(IpcEvents.GET_PRESETS, async () => {
    try {
        return JSON.parse(await readFile(PRESETS_FILE, "utf-8"));
    } catch (err: any) {
        if (err?.code !== "ENOENT")
            console.error("Failed to read presets settings", err);
        return {};
    }
});
let presetsWriteQueue = Promise.resolve();
ipcMain.handle(IpcEvents.SET_PRESETS, (_, data: Record<string, any>) => {
    presetsWriteQueue = presetsWriteQueue
        .then(() => writeJsonAtomic(PRESETS_FILE, data))
        .catch(e => console.error("Failed to write presets", e));
    return presetsWriteQueue;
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

NativeSettings.addGlobalChangeListener(() => {
    try {
        writeJsonAtomicSync(NATIVE_SETTINGS_FILE, NativeSettings.plain);
    } catch (e) {
        console.error("Failed to write native settings", e);
    }
});
