/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { shell } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";

const STALKER_DATA_DIR = path.join(DATA_DIR, "Stalking");

const sanitizeUsername = (username: string): string =>
    username.replace(/[/\\?*|<>:"']/g, "_");

const getTodayFileName = (): string =>
    `stalker-log-${new Date().toISOString().slice(0, 10)}.json`;

async function getUserStalkerDirPath(userId: string, username: string, accountId: string): Promise<string> {
    if (typeof userId !== "string" || !/^\d{1,30}$/.test(userId) || typeof accountId !== "string" || !/^\d{1,30}$/.test(accountId)
        || typeof username !== "string" || username.length > 100 || username.includes("\0")) throw new Error("Invalid log identity.");
    const safeUsername = sanitizeUsername(username);
    return path.join(STALKER_DATA_DIR, accountId, `@${safeUsername}_${userId}`);
}

export async function getUserStalkerDir(_event: Electron.IpcMainInvokeEvent, userId: string, username: string, accountId: string): Promise<string> {
    const userDir = await getUserStalkerDirPath(userId, username, accountId);
    await mkdir(userDir, { recursive: true });
    return userDir;
}

export async function writeStalkerLog(_event: Electron.IpcMainInvokeEvent, contents: string, userId: string, username: string, accountId: string): Promise<void> {
    if (typeof contents !== "string" || contents.length > 16_000_000 || !Array.isArray(JSON.parse(contents))) throw new Error("Invalid log contents.");
    const userDir = await getUserStalkerDir(_event, userId, username, accountId);
    const filePath = path.join(userDir, getTodayFileName());
    await writeFile(filePath, contents, "utf8");
}

export async function readStalkerLog(_event: Electron.IpcMainInvokeEvent, userId: string, username: string, accountId: string): Promise<string> {
    const userDir = await getUserStalkerDirPath(userId, username, accountId);
    const filePath = path.join(userDir, getTodayFileName());

    try {
        return await readFile(filePath, "utf8");
    } catch {
        return "[]";
    }
}

export async function getStalkerDataDir(_event: Electron.IpcMainInvokeEvent): Promise<string> {
    return STALKER_DATA_DIR;
}

export async function openStalkerDataDir(_event: Electron.IpcMainInvokeEvent): Promise<string> {
    await mkdir(STALKER_DATA_DIR, { recursive: true });
    return shell.openPath(STALKER_DATA_DIR);
}
