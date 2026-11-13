/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { execFile } from "child_process";
import { access, copyFile, mkdir, readFile, unlink, writeFile } from "fs/promises";
import * as path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// Folder where cursors are copied so Windows can read them
const CURSOR_DIR = path.join(DATA_DIR, "NightcordCursors");
const REG_CURSORS_KEY = "HKCU\\Control Panel\\Cursors";

// Mapping : registry key → .cur/.ani file
const CURSOR_MAP: Record<string, string> = {
    Arrow: "Normal.cur",
    Help: "Help.cur",
    AppStarting: "Working.ani",
    Wait: "Busy.ani",
    Crosshair: "Precision.cur",
    IBeam: "Text.cur",
    NWPen: "Handwriting.cur",
    No: "Unavailable.cur",
    SizeNS: "Vertical Resize.cur",
    SizeWE: "Horizontal Resize.cur",
    SizeNWSE: "Diagonal Resize 1.cur",
    SizeNESW: "Diagonal Resize 2.cur",
    SizeAll: "Move.cur",
    UpArrow: "Alternate.cur",
    Hand: "Link.cur",
};

// Mapping : style+size → relative path in mac/mac/
const STYLE_PATHS: Record<string, string> = {
    "modern_shadow_normal": "1. Sierra and newer/2. With Shadow/1. Normal",
    "modern_shadow_large": "1. Sierra and newer/2. With Shadow/2. Large",
    "modern_shadow_xl": "1. Sierra and newer/2. With Shadow/3. XtraLarge",
    "modern_no_shadow_normal": "1. Sierra and newer/1. No Shadow/1. Normal",
    "modern_no_shadow_large": "1. Sierra and newer/1. No Shadow/2. Large",
    "modern_no_shadow_xl": "1. Sierra and newer/1. No Shadow/3. XtraLarge",
    "classic_shadow_normal": "2. El Capitan and before/2. With Shadow/1. Normal",
    "classic_shadow_large": "2. El Capitan and before/2. With Shadow/2. Large",
    "classic_shadow_xl": "2. El Capitan and before/2. With Shadow/3. XtraLarge",
    "classic_no_shadow_normal": "2. El Capitan and before/1. No Shadow/1. Normal",
    "classic_no_shadow_large": "2. El Capitan and before/1. No Shadow/2. Large",
    "classic_no_shadow_xl": "2. El Capitan and before/1. No Shadow/3. XtraLarge",
};

async function pathExists(targetPath: string): Promise<boolean> {
    try {
        await access(targetPath);
        return true;
    } catch {
        return false;
    }
}

async function findMacDir(): Promise<string | null> {
    const candidates = [
        path.join(path.dirname(process.execPath), "mac", "mac"),
        path.join(process.resourcesPath, "mac", "mac"),
        path.join(process.resourcesPath, "..", "mac", "mac"),
        // Dev mode
        path.join(__dirname, "..", "..", "..", "..", "mac", "mac"),
        path.join(__dirname, "..", "..", "..", "mac", "mac"),
    ];
    for (const c of candidates) {
        if (await pathExists(c)) return c;
    }
    return null;
}

// Save current cursors before modifying them
let savedCursors: Record<string, string> | null = null;

async function backupCurrentCursors(): Promise<void> {
    if (process.platform !== "win32" || savedCursors) return;
    const nextBackup: Record<string, string> = {};

    try {
        await Promise.all(Object.keys(CURSOR_MAP).map(async regKey => {
            try {
                const { stdout } = await execFileAsync(
                    "reg",
                    ["query", REG_CURSORS_KEY, "/v", regKey],
                    { encoding: "utf-8", windowsHide: true }
                );
                const match = stdout.match(/REG_(?:EXPAND_)?SZ\s+(.+)/);
                nextBackup[regKey] = match ? match[1].trim() : "";
            } catch {
                nextBackup[regKey] = "";
            }
        }));
        savedCursors = nextBackup;
        const backupPath = path.join(CURSOR_DIR, "backup.json");
        await mkdir(CURSOR_DIR, { recursive: true });
        await writeFile(backupPath, JSON.stringify(savedCursors, null, 2), "utf-8");
    } catch (e) {
        console.error("[CursorMacOS] Error backup:", e);
    }
}

async function loadBackup(): Promise<Record<string, string> | null> {
    try {
        const backupPath = path.join(CURSOR_DIR, "backup.json");
        if (await pathExists(backupPath)) {
            const parsed = JSON.parse(await readFile(backupPath, "utf-8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return parsed as Record<string, string>;
            }
        }
    } catch { }
    return null;
}

async function refreshSystemCursors(): Promise<void> {
    if (process.platform !== "win32") return;
    try {
        const psCode = `
$Code = @'
using System;
using System.Runtime.InteropServices;
public class CursorHelper {
    [DllImport("user32.dll")]
    public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);
}
'@
Add-Type -TypeDefinition $Code
[CursorHelper]::SystemParametersInfo(0x0057, 0, [IntPtr]::Zero, 3)
`;
        const b64 = Buffer.from(psCode, "utf16le").toString("base64");
        await execFileAsync(
            "powershell",
            ["-NoProfile", "-NonInteractive", "-EncodedCommand", b64],
            { encoding: "utf-8", windowsHide: true }
        );
    } catch (e) {
        console.error("[CursorMacOS] Error refresh cursors:", e);
    }
}

export async function applyCursors(_: any, style: string, size: string): Promise<{ ok: boolean; error?: string; }> {
    if (process.platform !== "win32") {
        return { ok: false, error: "CursorMacOS is only supported on Windows." };
    }

    try {
        const macDir = await findMacDir();
        console.log("[CursorMacOS] macDir found:", macDir);
        if (!macDir) {
            return { ok: false, error: "mac/ directory not found. Place it next to the Nightcord executable." };
        }

        const key = `${style}_${size}`;
        const relativePath = Object.prototype.hasOwnProperty.call(STYLE_PATHS, key) ? STYLE_PATHS[key] : undefined;
        if (!relativePath) {
            return { ok: false, error: `Unknown style/size: ${key}` };
        }

        const sourceDir = path.join(macDir, relativePath);
        if (!(await pathExists(sourceDir))) {
            return { ok: false, error: `Source directory not found: ${sourceDir}` };
        }

        // 1. Current cursors backup
        await backupCurrentCursors();

        // 2. Create destination folder and copy files
        await mkdir(CURSOR_DIR, { recursive: true });

        for (const [regKey, fileName] of Object.entries(CURSOR_MAP)) {
            const src = path.join(sourceDir, fileName);
            const dst = path.join(CURSOR_DIR, fileName);

            if (await pathExists(src)) {
                await copyFile(src, dst);

                // 3. Modify registry safely via argument array (no shell interpolation)
                try {
                    await execFileAsync(
                        "reg",
                        ["add", REG_CURSORS_KEY, "/v", regKey, "/t", "REG_EXPAND_SZ", "/d", dst, "/f"],
                        { encoding: "utf-8", windowsHide: true }
                    );
                } catch (e) {
                    console.error(`[CursorMacOS] Error reg for ${regKey}:`, e);
                }
            }
        }

        // 4. Set scheme name
        try {
            await execFileAsync(
                "reg",
                ["add", REG_CURSORS_KEY, "/ve", "/t", "REG_SZ", "/d", "Nightcord macOS", "/f"],
                { encoding: "utf-8", windowsHide: true }
            );
        } catch { }

        // 5. Refresh system cursors
        await refreshSystemCursors();

        console.log(`[CursorMacOS] Cursors applied: ${style}/${size}`);
        return { ok: true };
    } catch (e: any) {
        console.error("[CursorMacOS] Error applyCursors:", e);
        return { ok: false, error: e?.message ?? String(e) };
    }
}

export async function restoreCursors(_: any): Promise<{ ok: boolean; error?: string; }> {
    if (process.platform !== "win32") {
        return { ok: true };
    }

    try {
        const backup = savedCursors || await loadBackup();

        if (backup) {
            for (const regKey of Object.keys(CURSOR_MAP)) {
                const rawVal = backup[regKey];
                const value = typeof rawVal === "string" && !rawVal.includes("\0") ? rawVal : "";
                try {
                    await execFileAsync(
                        "reg",
                        ["add", REG_CURSORS_KEY, "/v", regKey, "/t", "REG_EXPAND_SZ", "/d", value, "/f"],
                        { encoding: "utf-8", windowsHide: true }
                    );
                } catch { }
            }
        } else {
            for (const regKey of Object.keys(CURSOR_MAP)) {
                try {
                    await execFileAsync(
                        "reg",
                        ["add", REG_CURSORS_KEY, "/v", regKey, "/t", "REG_EXPAND_SZ", "/d", "", "/f"],
                        { encoding: "utf-8", windowsHide: true }
                    );
                } catch { }
            }
        }

        try {
            await execFileAsync(
                "reg",
                ["add", REG_CURSORS_KEY, "/ve", "/t", "REG_SZ", "/d", "Windows Default", "/f"],
                { encoding: "utf-8", windowsHide: true }
            );
        } catch { }

        await refreshSystemCursors();

        savedCursors = null;
        try {
            const backupPath = path.join(CURSOR_DIR, "backup.json");
            if (await pathExists(backupPath)) await unlink(backupPath);
        } catch { }

        console.log("[CursorMacOS] Default Windows cursors restored");
        return { ok: true };
    } catch (e: any) {
        console.error("[CursorMacOS] Error restoreCursors:", e);
        return { ok: false, error: e?.message ?? String(e) };
    }
}
