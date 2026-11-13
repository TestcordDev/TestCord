/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { DATA_DIR } from "@main/utils/constants";
import { shell } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";

const STALKER_DATA_DIR = path.resolve(DATA_DIR, "Stalking");
const USER_ID_RE = /^\d{17,20}$/;
const MAX_LOG_CONTENTS_LENGTH = 10 * 1024 * 1024;

function assertPluginEnabled(): void {
    if (RendererSettings.store.plugins?.Stalker?.enabled !== true) {
        throw new Error("Stalker plugin is not enabled");
    }
}

function ensureSafePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (resolved !== STALKER_DATA_DIR && !resolved.startsWith(STALKER_DATA_DIR + path.sep)) {
        throw new Error("Unsafe path outside Stalker data directory");
    }
    return resolved;
}

function validateUserId(userId: unknown): string {
    if (typeof userId !== "string" || !USER_ID_RE.test(userId)) {
        throw new Error("Invalid Discord user ID");
    }
    return userId;
}

function sanitizeUsername(username: unknown): string {
    if (
        typeof username !== "string" ||
        username.length === 0 ||
        username.length > 64 ||
        username.includes("\0") ||
        username.includes("..") ||
        username.includes("/") ||
        username.includes("\\")
    ) {
        throw new Error("Invalid username");
    }

    const cleaned = username.replace(/[?*|<>:"'\x00-\x1f]/g, "_").trim();
    if (!cleaned || cleaned === "." || cleaned === "..") {
        throw new Error("Invalid username");
    }
    return cleaned;
}

const getTodayFileName = (): string =>
    `stalker-log-${new Date().toISOString().slice(0, 10)}.json`;

function getUserStalkerDirPath(userId: string, username: string): string {
    const validId = validateUserId(userId);
    const safeUsername = sanitizeUsername(username);
    return ensureSafePath(path.join(STALKER_DATA_DIR, `@${safeUsername}_${validId}`));
}

export async function getUserStalkerDir(_event: Electron.IpcMainInvokeEvent, userId: string, username: string): Promise<string> {
    assertPluginEnabled();
    const userDir = getUserStalkerDirPath(userId, username);
    await mkdir(userDir, { recursive: true });
    return userDir;
}

export async function writeStalkerLog(_event: Electron.IpcMainInvokeEvent, contents: string, userId: string, username: string): Promise<void> {
    assertPluginEnabled();
    if (typeof contents !== "string" || contents.length > MAX_LOG_CONTENTS_LENGTH) {
        throw new Error("Invalid or oversized stalker log contents");
    }
    const userDir = getUserStalkerDirPath(userId, username);
    await mkdir(userDir, { recursive: true });
    const filePath = ensureSafePath(path.join(userDir, getTodayFileName()));
    await writeFile(filePath, contents, "utf8");
}

export async function readStalkerLog(_event: Electron.IpcMainInvokeEvent, userId: string, username: string): Promise<string> {
    assertPluginEnabled();
    const userDir = getUserStalkerDirPath(userId, username);
    const filePath = ensureSafePath(path.join(userDir, getTodayFileName()));

    try {
        return await readFile(filePath, "utf8");
    } catch {
        return "[]";
    }
}

export async function getStalkerDataDir(_event: Electron.IpcMainInvokeEvent): Promise<string> {
    assertPluginEnabled();
    return ensureSafePath(STALKER_DATA_DIR);
}

export async function openStalkerDataDir(_event: Electron.IpcMainInvokeEvent): Promise<string> {
    assertPluginEnabled();
    const safeDir = ensureSafePath(STALKER_DATA_DIR);
    await mkdir(safeDir, { recursive: true });
    return shell.openPath(safeDir);
}
