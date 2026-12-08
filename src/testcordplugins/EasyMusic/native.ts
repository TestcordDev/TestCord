/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, IpcMainInvokeEvent,shell } from "electron";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "fs";
import { basename, extname, join, relative, resolve, sep } from "path";

const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus", ".webm"]);
function folder() { return join(app.getPath("userData"), "EasyMusic"); }
function ensureFolderPath(): string {
    const path = folder();
    if (!existsSync(path)) mkdirSync(path, { recursive: true });
    return path;
}
export function ensureFolder(_: IpcMainInvokeEvent): string {
    return ensureFolderPath();
}
function inside(root: string, path: string) {
    const rel = relative(root, path);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== "..");
}
function safeFile(name: string) {
    if (typeof name !== "string" || !name || basename(name) !== name || name.includes("\0")) throw new Error("Invalid music file.");
    const root = realpathSync(ensureFolderPath());
    const candidate = resolve(root, name);
    const actual = realpathSync(candidate);
    if (!inside(root, actual)) throw new Error("Music file is outside the music folder.");
    return actual;
}
export function getSongs(_: IpcMainInvokeEvent): string[] {
    try {
        ensureFolderPath();
        return readdirSync(folder()).filter(name => AUDIO_EXTS.has(extname(name).toLowerCase())).sort((a, b) => a.localeCompare(b));
    } catch {
        return [];
    }
}
export function readSong(_: IpcMainInvokeEvent, name: string): ArrayBuffer {
    const data = readFileSync(safeFile(name));
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}
export function openFolder(_: IpcMainInvokeEvent): void {
    void shell.openPath(ensureFolderPath());
}
