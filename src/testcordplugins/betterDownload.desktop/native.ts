/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { app, dialog, IpcMainInvokeEvent, shell } from "electron";
import { mkdir, open, realpath, unlink } from "fs/promises";
import { isAbsolute, join, normalize, parse, relative, resolve, sep } from "path";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

const ALLOWED_HOSTS = ["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net"];
const MAX_BYTES = 500 * 1024 * 1024;
const approvedFolders = new Map<number, Set<string>>();
const downloads = new Map<number, Set<AbortController>>();

interface DownloadItem {
    url: string;
    filename: string;
}

function inside(root: string, candidate: string) {
    const path = relative(root, candidate);
    return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function approved(senderId: number, dir: string) {
    return typeof dir === "string" && dir.length <= 4096 && isAbsolute(dir)
        && (normalize(dir) === normalize(app.getPath("downloads")) || approvedFolders.get(senderId)?.has(normalize(dir)) === true);
}

function sanitize(name: string) {
    const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").slice(0, 180) || "file";
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? `_${clean}` : clean;
}

function foldersFor(event: IpcMainInvokeEvent) {
    let folders = approvedFolders.get(event.sender.id);
    if (!folders) {
        folders = new Set();
        approvedFolders.set(event.sender.id, folders);
        event.sender.once("destroyed", () => {
            approvedFolders.delete(event.sender.id);
            cancelDownloads(event);
        });
    }
    return folders;
}

export function getDefaultFolder(_: IpcMainInvokeEvent) {
    return app.getPath("downloads");
}

export async function pickFolder(event: IpcMainInvokeEvent, defaultPath: string) {
    try {
        const { canceled, filePaths } = await dialog.showOpenDialog({
            title: "Choose where to save",
            defaultPath: approved(event.sender.id, defaultPath) ? defaultPath : app.getPath("downloads"),
            properties: ["openDirectory", "createDirectory"]
        });
        const dir = filePaths[0];
        if (canceled || !dir) return { dir: null };
        foldersFor(event).add(normalize(dir));
        return { dir };
    } catch {
        return { dir: null, error: "Could not choose a download folder." };
    }
}

export async function openFolder(event: IpcMainInvokeEvent, dir: string) {
    if (!approved(event.sender.id, dir)) return { success: false, error: "Choose this folder again before opening it." };
    try {
        const error = await shell.openPath(dir);
        return error ? { success: false, error: "Could not open the download folder." } : { success: true };
    } catch {
        return { success: false, error: "Could not open the download folder." };
    }
}

export function cancelDownloads(event: IpcMainInvokeEvent) {
    for (const controller of downloads.get(event.sender.id) ?? []) controller.abort();
    downloads.delete(event.sender.id);
}

export async function downloadFiles(event: IpcMainInvokeEvent, dir: string, items: DownloadItem[]) {
    if (!approved(event.sender.id, dir)) return { saved: 0, errors: ["Choose your download folder again after restarting Discord."] };
    if (!Array.isArray(items) || !items.length || items.length > 1000 || items.some(item => !item
        || typeof item.url !== "string" || item.url.length > 8192 || typeof item.filename !== "string" || item.filename.length > 2048)) {
        return { saved: 0, errors: ["Choose between 1 and 1000 valid files."] };
    }
    const controller = new AbortController();
    foldersFor(event);
    let jobs = downloads.get(event.sender.id);
    if (!jobs) {
        jobs = new Set();
        downloads.set(event.sender.id, jobs);
    }
    jobs.add(controller);
    const errors: string[] = [];
    let saved = 0;
    let next = 0;
    try {
        await mkdir(dir, { recursive: true });
        const root = await realpath(dir);
        async function worker() {
            while (next < items.length && !controller.signal.aborted) {
                const { url, filename } = items[next++];
                let partial: string | undefined;
                let body: ReadableStream<Uint8Array> | null = null;
                try {
                    const parsed = new URL(url);
                    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || !ALLOWED_HOSTS.includes(parsed.hostname)) throw new Error("Blocked URL");
                    const response = await safeFetch(url, { allowedHosts: ALLOWED_HOSTS, maxRedirects: 3, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]) });
                    body = response.body;
                    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
                        await response.body?.cancel();
                        errors.push("A file was unavailable or exceeded the 500 MB limit.");
                        continue;
                    }
                    const segments = filename.split(/[/\\]/).filter(segment => segment && segment !== "." && segment !== "..").map(sanitize);
                    const { name, ext } = parse(segments.pop() ?? "file");
                    const base = resolve(root, ...segments);
                    if (!inside(root, base)) throw new Error("Invalid path");
                    let directory = root;
                    for (const segment of segments) {
                        directory = join(directory, segment);
                        await mkdir(directory).catch(async error => {
                            if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST") throw error;
                        });
                        if (!inside(root, await realpath(directory))) throw new Error("Invalid path");
                    }
                    let index = 0;
                    let path = join(base, name + ext);
                    let handle;
                    for (;;) {
                        try {
                            handle = await open(path, "wx");
                            break;
                        } catch (error) {
                            if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST") throw error;
                            path = join(base, `${name} (${++index})${ext}`);
                        }
                    }
                    partial = path;
                    let received = 0;
                    const limit = new Transform({
                        transform(chunk: Buffer, _encoding, callback) {
                            received += chunk.length;
                            callback(received > MAX_BYTES ? new Error("File too large") : null, chunk);
                        }
                    });
                    try {
                        await pipeline(Readable.from(response.body), limit, handle.createWriteStream(), { signal: controller.signal });
                    } finally {
                        await handle.close();
                    }
                    partial = undefined;
                    saved++;
                } catch {
                    if (partial) await unlink(partial).catch(() => errors.push("Could not remove an incomplete download."));
                    errors.push(controller.signal.aborted ? "Download canceled." : "Could not save a file. Only Discord media up to 500 MB is supported.");
                } finally {
                    if (body && !body.locked) await body.cancel().catch(() => controller.abort());
                }
            }
        }
        await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
    } catch {
        errors.push("Could not access the download folder.");
    } finally {
        jobs.delete(controller);
        if (!jobs.size && downloads.get(event.sender.id) === jobs) downloads.delete(event.sender.id);
    }
    return { saved, errors };
}
