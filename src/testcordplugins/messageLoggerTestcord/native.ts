/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { DATA_DIR } from "@main/utils/constants";
import { safeFetch } from "@main/utils/safeFetch";
import { dialog, type IpcMainInvokeEvent, shell } from "electron";

const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;

type DownloadResult = { success: true; path: string; } | { success: false; error: string; };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

// Renderer-controlled paths are untrusted: require an absolute path with no NUL bytes or relative traversal segments.
function safeDir(dir: unknown): string | null {
    if (typeof dir !== "string" || !dir || dir.includes("\0")) return null;
    if (!path.isAbsolute(dir)) return null;
    if (dir.split(/[\\/]+/).includes("..")) return null;
    const resolved = path.resolve(dir);
    if (resolved.includes("\0")) return null;
    return resolved;
}

function safeFilename(name: unknown): string | null {
    if (typeof name !== "string" || name.length === 0 || name.length > 128) return null;
    if (name.includes("\0") || name.includes("/") || name.includes("\\") || name.includes("..")) return null;
    if (name.startsWith(".")) return null;
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9 ._-]{0,127}$/.test(name)) return null;
    return name;
}

async function ensureDirExists(dir: string) {
    await mkdir(dir, { recursive: true });
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<Buffer | null> {
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader !== null) {
        const contentLength = Number(contentLengthHeader);
        if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
            try { await response.body?.cancel(); } catch { }
            return null;
        }
    }
    if (!response.body) return null;

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                total += value.byteLength;
                if (total > maxBytes) {
                    try { await reader.cancel(); } catch { }
                    return null;
                }
                chunks.push(value);
            }
        }
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
}

export async function getDefaultDirs(): Promise<{ imageCacheDir: string; logsDir: string; }> {
    const base = path.join(DATA_DIR, "messageLoggerTestcord");
    return {
        imageCacheDir: path.join(base, "savedAttachments"),
        logsDir: base
    };
}

export async function chooseDir(_event: IpcMainInvokeEvent, kind: unknown): Promise<string> {
    if (kind !== "logsDir" && kind !== "imageCacheDir") throw new Error("Invalid directory kind.");

    const res = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    const dir = res.filePaths[0];
    if (!dir) throw new Error("No directory selected.");
    return dir;
}

export async function showItemInFolder(_event: IpcMainInvokeEvent, targetPath: unknown) {
    const resolved = safeDir(targetPath);
    if (!resolved) throw new Error("Invalid path.");
    shell.showItemInFolder(resolved);
}

export async function writeImageNative(
    _event: IpcMainInvokeEvent,
    filename: unknown,
    content: unknown,
    dir: unknown
): Promise<{ success: boolean; error?: string; }> {
    const safeName = safeFilename(filename);
    const safeDirPath = safeDir(dir);
    if (!safeName || !safeDirPath) return { success: false, error: "Invalid attachment filename or directory." };
    if (!(content instanceof Uint8Array)) return { success: false, error: "Invalid attachment content." };

    try {
        await ensureDirExists(safeDirPath);
        await writeFile(path.join(safeDirPath, safeName), content);
        return { success: true };
    } catch {
        return { success: false, error: "Could not write the attachment to disk." };
    }
}

export async function getImageNative(
    _event: IpcMainInvokeEvent,
    filename: unknown,
    dir: unknown
): Promise<Uint8Array | null> {
    const safeName = safeFilename(filename);
    const safeDirPath = safeDir(dir);
    if (!safeName || !safeDirPath) return null;

    try {
        return await readFile(path.join(safeDirPath, safeName));
    } catch {
        return null;
    }
}

export async function downloadAttachment(
    _event: IpcMainInvokeEvent,
    attachment: unknown,
    dir: unknown
): Promise<DownloadResult> {
    if (!isRecord(attachment)) return { success: false, error: "Invalid attachment." };

    const rawUrl = typeof attachment.url === "string" ? attachment.url : "";
    const oldUrl = typeof attachment.oldUrl === "string" ? attachment.oldUrl : "";
    const url = rawUrl.startsWith("https://") ? rawUrl : oldUrl;
    const id = typeof attachment.id === "string" ? attachment.id : "";
    const ext = typeof attachment.ext === "string" ? attachment.ext : "";

    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return { success: false, error: "Invalid attachment URL." };
    }
    if (parsed.protocol !== "https:")
        return { success: false, error: "Attachment URL must use HTTPS." };
    if (!/^\d{15,25}$/.test(id)) return { success: false, error: "Invalid attachment ID." };
    if (!/^[a-z0-9]{1,10}$/.test(ext)) return { success: false, error: "Invalid attachment extension." };

    const safeDirPath = safeDir(dir);
    const filename = safeFilename(`${id}.${ext}`);
    if (!safeDirPath || !filename) return { success: false, error: "Invalid attachment directory." };

    const finalPath = path.join(safeDirPath, filename);
    try {
        await ensureDirExists(safeDirPath);
    } catch {
        return { success: false, error: "Could not create the attachment directory." };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
        const response = await safeFetch(parsed.toString(), { signal: controller.signal });
        if (!response.ok || !response.body)
            return { success: false, error: `Attachment is gone or unavailable (HTTP ${response.status}).` };

        if (response.url) {
            const finalUrl = new URL(response.url);
            if (finalUrl.protocol !== "https:") {
                try { await response.body.cancel(); } catch { }
                return { success: false, error: "Attachment URL must use HTTPS." };
            }
        }

        const buffer = await readResponseWithLimit(response, MAX_ATTACHMENT_BYTES);
        if (!buffer)
            return { success: false, error: "Attachment exceeds the size limit." };

        await writeFile(finalPath, buffer);
        return { success: true, path: finalPath };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error && error.name === "AbortError"
                ? "The attachment download timed out."
                : "Could not download the attachment."
        };
    } finally {
        clearTimeout(timeout);
    }
}

export async function pickSavePath(_event: IpcMainInvokeEvent, defaultName: unknown): Promise<string> {
    if (typeof defaultName !== "string" || !/^[a-zA-Z0-9 ._-]{1,128}$/.test(defaultName))
        throw new Error("Invalid default file name.");

    const res = await dialog.showSaveDialog({
        defaultPath: defaultName,
        filters: [{ name: "JSON", extensions: ["json"] }]
    });
    const { filePath } = res;
    if (!filePath) throw new Error("No save location selected.");
    return filePath;
}

export async function writeFileAt(_event: IpcMainInvokeEvent, filePath: unknown, contents: unknown): Promise<{ success: boolean; error?: string; }> {
    if (typeof contents !== "string") return { success: false, error: "Invalid log content." };
    if (typeof filePath !== "string" || filePath.includes("\0") || filePath.split(/[\\/]+/).includes("..") || !filePath.endsWith(".json")) {
        return { success: false, error: "Logs must be saved as .json files." };
    }

    const resolved = safeDir(path.dirname(filePath));
    const safeName = safeFilename(path.basename(filePath));
    if (!resolved || !safeName) return { success: false, error: "Invalid save location." };

    try {
        await ensureDirExists(resolved);
        await writeFile(path.join(resolved, safeName), contents, "utf-8");
        return { success: true };
    } catch {
        return { success: false, error: "Could not write the logs to disk." };
    }
}

export async function pruneAttachmentFiles(
    _event: IpcMainInvokeEvent,
    dir: unknown,
    cutoffMs: unknown,
    keepIds: unknown
): Promise<{ deleted: number; failed: number; }> {
    const safeDirPath = safeDir(dir);
    if (!safeDirPath || typeof cutoffMs !== "number" || !Number.isFinite(cutoffMs) || !Array.isArray(keepIds) || keepIds.length > 200_000) {
        return { deleted: 0, failed: 0 };
    }
    const keep = new Set(keepIds.filter((id: unknown): id is string => typeof id === "string" && /^\d{15,25}$/.test(id)));

    let entries: Dirent[];
    try {
        entries = await readdir(safeDirPath, { withFileTypes: true });
    } catch {
        return { deleted: 0, failed: 0 };
    }

    let deleted = 0;
    let failed = 0;
    for (const entry of entries) {
        const dot = entry.name.lastIndexOf(".");
        const id = dot === -1 ? "" : entry.name.slice(0, dot);
        if (!entry.isFile() || !/^\d{15,25}$/.test(id) || keep.has(id)) continue;

        const filePath = path.join(safeDirPath, entry.name);
        try {
            const info = await stat(filePath);
            if (info.mtimeMs < cutoffMs) {
                await rm(filePath, { force: true });
                deleted++;
            }
        } catch {
            failed++;
        }
    }
    return { deleted, failed };
}
