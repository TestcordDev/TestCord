/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PLAN_GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function requireWindows() {
    if (process.platform !== "win32") throw new Error("PowerSync is supported on Windows only.");
}

export async function getPowerPlans(_event: Electron.IpcMainInvokeEvent) {
    if (process.platform !== "win32") return [];
    try {
        const { stdout } = await execFileAsync("powercfg", ["/list"]);
        return [...stdout.matchAll(/GUID:\s*([\w-]+)\s+\((.+?)\)/g)]
            .map(([, guid, name]) => ({ guid, name }));
    } catch {
        return [];
    }
}

export async function getActivePlan(_event: Electron.IpcMainInvokeEvent): Promise<string | null> {
    if (process.platform !== "win32") return null;
    try {
        const { stdout } = await execFileAsync("powercfg", ["/getactivescheme"]);
        return /GUID:\s*([\w-]+)/.exec(stdout)?.[1] ?? null;
    } catch {
        return null;
    }
}

export async function setPowerPlan(_event: Electron.IpcMainInvokeEvent, guid: string): Promise<string | null> {
    try {
        requireWindows();
        if (!PLAN_GUID.test(guid)) return "Invalid power plan GUID.";
        await execFileAsync("powercfg", ["/setactive", guid]);
        const active = await getActivePlan(_event);
        return active?.toLowerCase() === guid.toLowerCase()
            ? null
            : `Plan did not change. Active: ${active}, expected: ${guid}`;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

export async function isOnACPower(_event: Electron.IpcMainInvokeEvent): Promise<boolean> {
    if (process.platform !== "win32") return false;
    try {
        const { stdout } = await execFileAsync("WMIC", ["Path", "Win32_Battery", "Get", "BatteryStatus", "/value"]);
        if (!stdout.includes("BatteryStatus")) return true;
        return /BatteryStatus=(\d+)/.exec(stdout)?.[1] === "2";
    } catch {
        return true;
    }
}

void requireWindows;
void PLAN_GUID;
