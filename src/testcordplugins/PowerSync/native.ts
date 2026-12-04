/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PLAN_GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EXEC_OPTS = { windowsHide: true, timeout: 10_000 } as const;

function requireWindows() {
    if (process.platform !== "win32") throw new Error("PowerSync is supported on Windows only.");
}

export async function getPowerPlans(_event: Electron.IpcMainInvokeEvent) {
    if (process.platform !== "win32") return [];
    try {
        const { stdout } = await execFileAsync("powercfg", ["/list"], EXEC_OPTS);
        return [...stdout.matchAll(/GUID:\s*([\w-]+)\s+\((.+?)\)/g)]
            .map(([, guid, name]) => ({ guid, name }));
    } catch {
        return [];
    }
}

export async function getActivePlan(_event: Electron.IpcMainInvokeEvent): Promise<string | null> {
    if (process.platform !== "win32") return null;
    try {
        const { stdout } = await execFileAsync("powercfg", ["/getactivescheme"], EXEC_OPTS);
        return /GUID:\s*([\w-]+)/.exec(stdout)?.[1] ?? null;
    } catch {
        return null;
    }
}

export async function setPowerPlan(_event: Electron.IpcMainInvokeEvent, guid: string): Promise<string | null> {
    try {
        requireWindows();
        if (!PLAN_GUID.test(guid)) return "Invalid power plan GUID.";
        await execFileAsync("powercfg", ["/setactive", guid], EXEC_OPTS);
        const active = await getActivePlan(_event);
        return active?.toLowerCase() === guid.toLowerCase()
            ? null
            : `Plan did not change. Active: ${active}, expected: ${guid}`;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

// BatteryStatus values per Win32_Battery: 1 = discharging (on battery),
// 2 = AC / not discharging, 6-9 = charging states. No batteries = desktop (AC).
const AC_BATTERY_STATUSES = new Set(["2", "6", "7", "8", "9"]);

export async function isOnACPower(_event: Electron.IpcMainInvokeEvent): Promise<boolean> {
    if (process.platform !== "win32") return false;
    try {
        const { stdout } = await execFileAsync(
            "powershell.exe",
            [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$b = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue; if (-not $b) { 'NO_BATTERY' } else { ($b | ForEach-Object { $_.BatteryStatus }) -join ',' }"
            ],
            EXEC_OPTS
        );
        const trimmed = stdout.trim();
        if (!trimmed || trimmed === "NO_BATTERY") return true;
        return trimmed.split(",").map(s => s.trim()).some(code => AC_BATTERY_STATUSES.has(code));
    } catch {
        // Fallback for older Windows installations where WMIC is still present.
        try {
            const { stdout } = await execFileAsync("WMIC", ["Path", "Win32_Battery", "Get", "BatteryStatus", "/value"], EXEC_OPTS);
            if (!stdout.includes("BatteryStatus")) return true;
            const matches = [...stdout.matchAll(/BatteryStatus=(\d+)/g)];
            if (matches.length === 0) return true;
            return matches.some(m => AC_BATTERY_STATUSES.has(m[1]));
        } catch {
            return true;
        }
    }
}
