/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { chmod, lstat, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { DATA_DIR } from "@main/utils/constants";
import { dialog, IpcMainInvokeEvent, shell } from "electron";

const SNIPER_DIR_KEY = "sniperDir";
const SNIPER_SETTINGS_FILE = "apisniper-settings.json";
const SNIPE_FILENAME_RE = /^snipe_\d+_[a-z0-9]+\.txt$/;
const MAX_SNIPE_CONTENT_BYTES = 256 * 1024;

let sniperDir: string | null = null;
let settingsLoaded = false;

function getDefaultSniperDir(): string {
    return path.join(DATA_DIR, "apisniper-logs");
}

async function getSniperDir(): Promise<string> {
    if (!settingsLoaded) {
        const saved = await loadSettings();
        if (typeof saved.sniperDir === "string" && saved.sniperDir.trim()) {
            sniperDir = saved.sniperDir;
        }
        settingsLoaded = true;
    }
    if (!sniperDir) {
        sniperDir = getDefaultSniperDir();
    }
    return sniperDir;
}

async function ensureDirectoryExists(dir: string): Promise<void> {
    try {
        await mkdir(dir, { recursive: true });
    } catch {
        // Directory might already exist or we don't have permissions
    }
}

async function loadSettings(): Promise<{ sniperDir?: string; }> {
    try {
        const settingsPath = path.join(DATA_DIR, SNIPER_SETTINGS_FILE);
        const content = await readFile(settingsPath, "utf-8");
        return JSON.parse(content);
    } catch {
        return {};
    }
}

async function saveSettings(settings: { sniperDir?: string; }): Promise<void> {
    try {
        await ensureDirectoryExists(DATA_DIR);
        const settingsPath = path.join(DATA_DIR, SNIPER_SETTINGS_FILE);
        await writeFile(settingsPath, JSON.stringify(settings, null, 2), { encoding: "utf-8", mode: 0o600 });
    } catch (error) {
        console.error("Failed to save apisniper settings:", error);
    }
}

export async function init(_event: IpcMainInvokeEvent) {
    await getSniperDir();
}

export async function getSettings(_event: IpcMainInvokeEvent): Promise<{ sniperDir: string | null; }> {
    return {
        sniperDir: await getSniperDir(),
    };
}

export async function saveSnipe(_event: IpcMainInvokeEvent, filename: string, content: string): Promise<void> {
    if (typeof filename !== "string" || typeof content !== "string") {
        throw new Error("Invalid snipe payload");
    }

    const safeName = path.basename(filename);
    if (!SNIPE_FILENAME_RE.test(safeName)) {
        throw new Error("Invalid snipe filename");
    }

    const cappedContent = Buffer.byteLength(content, "utf-8") > MAX_SNIPE_CONTENT_BYTES
        ? Buffer.from(content, "utf-8").subarray(0, MAX_SNIPE_CONTENT_BYTES).toString("utf-8")
        : content;

    const dir = await getSniperDir();
    await ensureDirectoryExists(dir);

    const filePath = path.join(dir, safeName);
    await writeFile(filePath, cappedContent, { encoding: "utf-8", mode: 0o600 });
    await chmod(filePath, 0o600);
}

export async function chooseDir(_event: IpcMainInvokeEvent, logKey: "sniperDir"): Promise<string> {
    if (logKey !== SNIPER_DIR_KEY) {
        throw new Error("Invalid settings key");
    }

    const settings = await loadSettings();
    const defaultPath = settings[SNIPER_DIR_KEY] || getDefaultSniperDir();

    const res = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        defaultPath,
    });

    const dir = res.filePaths[0];
    if (!dir) throw new Error("Invalid Directory");

    settings[SNIPER_DIR_KEY] = dir;
    sniperDir = dir;
    settingsLoaded = true;
    await saveSettings(settings);

    return dir;
}

export async function clearSniperLogs(_event: IpcMainInvokeEvent): Promise<void> {
    const dir = await getSniperDir();
    try {
        const files = await readdir(dir);
        const snipeFiles = files.filter(f => SNIPE_FILENAME_RE.test(f));

        for (const file of snipeFiles) {
            const filePath = path.join(dir, file);
            const fileStat = await lstat(filePath);
            if (fileStat.isFile()) {
                await unlink(filePath);
            }
        }
    } catch (error) {
        console.error("Failed to clear sniper logs:", error);
    }
}

export async function openSniperFolder(_event: IpcMainInvokeEvent): Promise<void> {
    const dir = await getSniperDir();
    await ensureDirectoryExists(dir);
    await shell.openPath(dir);
}
