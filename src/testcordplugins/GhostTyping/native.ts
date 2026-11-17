/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, IpcMainInvokeEvent } from "electron";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { dirname, join } from "path";

const FILE_NAME = "ghosthuing.json";
const MAX_CHANNELS = 200;
const SNOWFLAKE = /^\d{5,25}$/;

function filePath(): string {
    return join(app.getPath("userData"), FILE_NAME);
}

function sanitize(input: unknown): string[] {
    if (!Array.isArray(input)) return [];

    const ids = input.filter((id): id is string => typeof id === "string" && SNOWFLAKE.test(id));
    return [...new Set(ids)].slice(0, MAX_CHANNELS);
}

export async function readState(_: IpcMainInvokeEvent): Promise<{ channels: string[]; updatedAt: number; } | null> {
    try {
        const raw = JSON.parse(await readFile(filePath(), "utf8")) as {
            v?: unknown;
            channels?: unknown;
            updatedAt?: unknown;
        } | null;

        if (!raw || raw.v !== 1) return null;

        return {
            channels: sanitize(raw.channels),
            updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
        };
    } catch {
        // missing or unreadable file: nothing to restore
        return null;
    }
}

export async function writeState(_: IpcMainInvokeEvent, channels: unknown, updatedAt: unknown): Promise<boolean> {
    try {
        const target = filePath();
        const tmp = `${target}.tmp`;

        await mkdir(dirname(target), { recursive: true });

        // Write to a temp file first, then rename: a crash mid-write can never leave a half-written file behind.
        await writeFile(tmp, JSON.stringify({
            v: 1,
            channels: sanitize(channels),
            updatedAt: typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : Date.now(),
        }, null, 2), "utf8");
        await rename(tmp, target);

        return true;
    } catch {
        return false;
    }
}
