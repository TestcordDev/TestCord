/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";

import { getKeptAttachmentIds } from "./db";
import { Native } from "./nativeShim";
import { settings } from "./settings";
import { LoggedAttachment } from "./types";

const log = new Logger("MessageLoggerTestcord");

const MAX_BLOB_URL_CACHE = 128;
const blobUrlCache = new Map<string, string>();
let blobUrlGeneration = 0;

export function clearBlobUrlCache(): void {
    blobUrlGeneration++;
    for (const url of blobUrlCache.values()) {
        try { URL.revokeObjectURL(url); } catch { }
    }
    blobUrlCache.clear();
}

function setCachedBlobUrl(id: string, url: string): void {
    const prev = blobUrlCache.get(id);
    if (prev && prev !== url) {
        try { URL.revokeObjectURL(prev); } catch { }
    }
    blobUrlCache.delete(id);
    blobUrlCache.set(id, url);
    if (blobUrlCache.size > MAX_BLOB_URL_CACHE) {
        const oldestKey = blobUrlCache.keys().next().value;
        if (oldestKey !== undefined) {
            const oldestUrl = blobUrlCache.get(oldestKey);
            blobUrlCache.delete(oldestKey);
            if (oldestUrl) {
                try { URL.revokeObjectURL(oldestUrl); } catch { }
            }
        }
    }
}

export function getAttachmentExt(filename: string): string {
    const ext = filename.split(".").pop() ?? "";
    return /^[a-z0-9]{1,10}$/i.test(ext) ? ext.toLowerCase() : "";
}

let allowedExtCache = { raw: "", list: [] as string[] };

function isAllowedExtension(ext: string): boolean {
    // Parsed once per settings value instead of on every attachment save.
    const raw = (settings.store.attachmentFileExtensions ?? "").trim().toLowerCase();
    if (allowedExtCache.raw !== raw) {
        allowedExtCache = {
            raw,
            list: raw && raw !== "none" ? raw.split(",").map(e => e.trim()).filter(Boolean) : []
        };
    }
    return allowedExtCache.list.length > 0 && allowedExtCache.list.includes(ext);
}

let defaultDirCache: string | null = null;

export function getAttachmentDir(): string {
    if (settings.store.imageCacheDir) return settings.store.imageCacheDir;
    if (defaultDirCache) return defaultDirCache;
    return "";
}

export async function ensureDefaultDir(): Promise<string> {
    if (settings.store.imageCacheDir) return settings.store.imageCacheDir;
    if (defaultDirCache) return defaultDirCache;
    try {
        const { imageCacheDir } = await Native.getDefaultDirs();
        if (imageCacheDir) defaultDirCache = imageCacheDir;
        return settings.store.imageCacheDir || defaultDirCache || "";
    } catch {
        return "";
    }
}

export async function ensureAttachmentSaved(att: LoggedAttachment): Promise<void> {
    if (!att.id || !att.url || att.path) return;
    if (!settings.store.saveImages) return;

    const ext = getAttachmentExt(att.filename ?? "");
    if (!ext || !isAllowedExtension(ext)) return;
    if ((att.size ?? 0) > settings.store.attachmentSizeLimitInMegabytes * 1024 * 1024) return;

    let dir = getAttachmentDir();
    if (!dir) dir = await ensureDefaultDir();
    if (!dir) return;

    const result = await Native.downloadAttachment({ url: att.url!, id: att.id, ext }, dir);
    if (!result.success) return;

    att.path = result.path;
}

export async function getAttachmentBlobUrl(att: LoggedAttachment): Promise<string | undefined> {
    const id = att.id!;
    const cached = blobUrlCache.get(id);
    if (cached) {
        blobUrlCache.delete(id);
        blobUrlCache.set(id, cached);
        return cached;
    }
    const generation = blobUrlGeneration;

    if (!att.path) await ensureAttachmentSaved(att);
    if (!att.path) return undefined;

    let dir = getAttachmentDir();
    if (!dir) dir = await ensureDefaultDir();
    if (!dir) return undefined;

    // att.path stores absolute path; extract filename for Native call which expects filename + dir
    const filename = att.path.split(/[\\/]/).pop() ?? "";
    // Try current dir first; if that fails and att.path contains a different dir, retry with the stored dir segment
    let bytes = await Native.getImageNative(filename, dir);
    if (!bytes && (att.path.includes("/") || att.path.includes("\\"))) {
        const storedDir = att.path.slice(0, -filename.length).replace(/[\\/]$/, "");
        if (storedDir && storedDir !== dir) {
            bytes = await Native.getImageNative(filename, storedDir) ?? undefined as any;
            if (bytes) dir = storedDir;
        }
    }
    if (!bytes || generation !== blobUrlGeneration) return undefined;

    const contentType = att.content_type || "application/octet-stream";
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: contentType }));
    setCachedBlobUrl(id, url);
    att.blobUrl = url;
    // Point the CDN fields at the local copy so deleted attachments keep rendering
    if (att.deleted) {
        att.oldUrl ??= att.url;
        att.oldProxyUrl ??= att.proxy_url;
        att.url = url + "#";
        att.proxy_url = url + "#";
    }
    return url;
}

export async function restoreAttachmentBlobs(attachments: LoggedAttachment[]): Promise<void> {
    const generation = blobUrlGeneration;
    for (const att of attachments) {
        if (generation !== blobUrlGeneration) return;
        if (!att.id || !att.path || att.blobUrl) continue;
        try {
            await getAttachmentBlobUrl(att);
        } catch { /* ignore individual failures */ }
    }
}

let lastPruneAt = 0;

export async function pruneSavedAttachments(preservedChannelId?: string): Promise<void> {
    if (!settings.store.pruneSavedAttachmentFiles || !settings.store.saveImages) return;
    const { retentionDays } = settings.store;
    if (retentionDays <= 0) return;
    if (Date.now() - lastPruneAt < 86_400_000) return;
    lastPruneAt = Date.now();

    const dir = getAttachmentDir() || await ensureDefaultDir();
    if (!dir) return;

    try {
        const cutoffMs = Date.now() - retentionDays * 86_400_000;
        const kept = await getKeptAttachmentIds(cutoffMs, preservedChannelId);
        const result = await Native.pruneAttachmentFiles(dir, cutoffMs, [...kept]);
        if (result.deleted > 0 || result.failed > 0) log.info(`Pruned ${result.deleted} saved attachment files, ${result.failed} failed.`);
    } catch (error) {
        log.warn("Attachment file pruning failed.", error);
    }
}
