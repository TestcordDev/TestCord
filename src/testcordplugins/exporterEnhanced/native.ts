/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs in Electron's main process. Discord's renderer is not allowed to write files through the
// File System Access API (createWritable → NotAllowedError), so dialogs and disk writes live here.

import { randomUUID } from "crypto";
import { app, dialog, type IpcMainInvokeEvent, shell } from "electron";
import { appendFile, lstat, mkdir, realpath, stat, writeFile } from "fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "path";

export interface SaveDestination { token: string; path: string; }
interface ApprovedDestination extends SaveDestination { senderId: number; folder: boolean; }
const approved = new Map<string, ApprovedDestination>();
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;

async function approve(event: IpcMainInvokeEvent, path: string, folder: boolean): Promise<SaveDestination> {
    if (approved.size >= 256) throw new Error("Too many export destinations are open.");
    const canonical = folder ? await realpath(path) : join(await realpath(dirname(path)), basename(path));
    const destination = { token: randomUUID(), path: canonical, senderId: event.sender.id, folder };
    approved.set(destination.token, destination);
    return { token: destination.token, path: canonical };
}

function destination(event: IpcMainInvokeEvent, token: string, folder: boolean): ApprovedDestination {
    const value = typeof token === "string" ? approved.get(token) : undefined;
    if (!value || value.senderId !== event.sender.id || value.folder !== folder) throw new Error("Choose the export destination again.");
    return value;
}

function validName(name: string): boolean {
    return typeof name === "string" && name.length > 0 && name.length <= 200 && name !== "." && name !== ".." && !/[\\/:<>"|?*\u0000-\u001f]/.test(name);
}

async function safePath(base: string, relative: string): Promise<string> {
    if (typeof relative !== "string" || relative.length > 2048 || isAbsolute(relative)) throw new Error("Invalid export filename.");
    const parts = relative.split("/");
    if (!parts.every(validName)) throw new Error("Invalid export filename.");
    const full = resolve(base, ...parts);
    if (!full.startsWith(base.replace(/[\\/]$/, "") + sep)) throw new Error("Invalid export filename.");
    let current = base;
    for (const part of parts.slice(0, -1)) {
        current = join(current, part);
        await mkdir(current, { recursive: false }).catch(error => {
            if (error.code !== "EEXIST") throw error;
        });
        if ((await lstat(current)).isSymbolicLink() || !(await stat(current)).isDirectory()) throw new Error("Export folders cannot be links.");
    }
    return full;
}

const isDir = async (p: string) => { try { return (await stat(p)).isDirectory(); } catch { return false; } };
const exists = async (p: string) => { try { await stat(p); return true; } catch { return false; } };

/** Native "Save as" dialog. Returns the chosen absolute path or null when cancelled. */
export async function eePickSaveFile(event: IpcMainInvokeEvent, suggestedName: string, defaultDir?: string): Promise<SaveDestination | null> {
    if (!validName(suggestedName)) return null;
    const ext = extname(suggestedName).slice(1);
    const dir = defaultDir && isAbsolute(defaultDir) && await isDir(defaultDir) ? defaultDir : app.getPath("downloads");
    const res = await dialog.showSaveDialog({
        title: "Save export",
        defaultPath: join(dir, suggestedName),
        filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }, { name: "All files", extensions: ["*"] }] : undefined,
        properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (res.canceled || !res.filePath) return null;
    return approve(event, res.filePath, false).catch(() => null);
}

export async function eePickFolder(event: IpcMainInvokeEvent, defaultDir?: string): Promise<SaveDestination | null> {
    const dir = defaultDir && isAbsolute(defaultDir) && await isDir(defaultDir) ? defaultDir : app.getPath("downloads");
    const res = await dialog.showOpenDialog({
        title: "Choose a folder for exports",
        defaultPath: dir,
        properties: ["openDirectory", "createDirectory"],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return approve(event, res.filePaths[0], true).catch(() => null);
}

export async function eeGetFolder(event: IpcMainInvokeEvent, path: string): Promise<SaveDestination | null> {
    const value = [...approved.values()].find(v => v.senderId === event.sender.id && v.folder && v.path === path);
    return value && await isDir(value.path) ? { token: value.token, path: value.path } : null;
}

/** A name inside `dir` that does not exist yet ("a.html", "a (2).html", …). */
export async function eeUniqueName(event: IpcMainInvokeEvent, token: string, name: string, asDir: boolean): Promise<string | null> {
    if (!validName(name) || typeof asDir !== "boolean") return null;
    let dir: string;
    try { dir = destination(event, token, true).path; } catch { return null; }
    const dot = asDir ? -1 : name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let i = 1; i < 10_000; i++) {
        const candidate = i === 1 ? name : `${base} (${i})${ext}`;
        if (!await exists(join(dir, candidate))) return candidate;
    }
    return `${base}-${Date.now()}${ext}`;
}

async function write(path: string, data: Uint8Array, append: boolean) {
    if (!ArrayBuffer.isView(data) || data.byteLength > MAX_CHUNK_BYTES || typeof append !== "boolean") throw new Error("Invalid export data.");
    const existing = await lstat(path).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
    });
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error("Export files cannot be links.");
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (append) await appendFile(path, buf); else await writeFile(path, buf);
}

/** Writes (or appends, for chunked transfers) to an absolute path chosen via one of the dialogs. */
export async function eeWrite(event: IpcMainInvokeEvent, token: string, data: Uint8Array, append: boolean): Promise<{ success: boolean; error?: string; }> {
    try {
        const value = destination(event, token, false);
        if (await realpath(dirname(value.path)) !== dirname(value.path)) throw new Error("The export folder changed.");
        await write(value.path, data, append);
        return { success: true };
    } catch {
        return { success: false, error: "Could not write to the approved export file." };
    }
}

/** Same, but relative to a root folder; `..` can never leave it. */
export async function eeWriteRel(event: IpcMainInvokeEvent, token: string, rel: string, data: Uint8Array, append: boolean): Promise<{ success: boolean; error?: string; }> {
    try {
        const value = destination(event, token, true);
        if (await realpath(value.path) !== value.path) return { success: false, error: "The export folder changed. Choose it again." };
        await write(await safePath(value.path, rel), data, append);
        return { success: true };
    } catch {
        return { success: false, error: "Could not write inside the approved export folder." };
    }
}

export async function eeReveal(event: IpcMainInvokeEvent, token: string, relative?: string): Promise<void> {
    const value = typeof token === "string" ? approved.get(token) : undefined;
    if (!value || value.senderId !== event.sender.id) return;
    try {
        const path = value.folder && relative ? await safePath(value.path, relative) : value.path;
        if (await isDir(path)) await shell.openPath(path); else shell.showItemInFolder(path);
    } catch {
        return;
    }
}
