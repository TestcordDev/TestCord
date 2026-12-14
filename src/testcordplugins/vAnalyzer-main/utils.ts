/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@utils/css";
import { Toasts } from "@webpack/common";

export const cl = classNameFactory("vc-analyze-");

export function safeToast(message: string, type: string = Toasts.Type.MESSAGE) {
    try {
        Toasts.show({ message, id: Toasts.genId(), type });
    } catch { }
}

export function isDiscordChannelUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port
            && /^(?:(?:www|canary|ptb)\.)?discord(?:app)?\.com$/.test(parsed.hostname)
            && /^\/channels(?:\/|$)/.test(parsed.pathname);
    } catch {
        return false;
    }
}

export function extractDomain(url: string): string {
    try {
        const parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
        return parsed.hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
    } catch {
        return "";
    }
}

export function pruneMap<V>(map: Map<string, V>, isExpired: (value: V) => boolean, maxSize: number) {
    for (const [key, value] of map.entries()) {
        if (isExpired(value)) map.delete(key);
    }
    while (map.size > maxSize) {
        const oldestKey = map.keys().next().value;
        if (!oldestKey) break;
        map.delete(oldestKey);
    }
}

const MEDIA_EXTENSIONS = new Set([
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "tif", "tiff", "avif", "apng", "heic", "heif",
    "mp4", "webm", "mov", "m4v", "avi", "mkv", "wmv",
    "mp3", "wav", "ogg", "flac", "aac", "m4a"
]);

export function isMediaFileName(name: string): boolean {
    const dot = name.lastIndexOf(".");
    return dot > 0 && !/[/\\\x00-\x1f\x7f]/.test(name) && MEDIA_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

export function isMediaUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port
            && isMediaFileName(decodeURIComponent(parsed.pathname.split("/").pop() ?? ""));
    } catch {
        return false;
    }
}

export function isDiscordMediaUrl(url: string): boolean {
    if (!isMediaUrl(url)) return false;
    const parsed = new URL(url);
    return (parsed.hostname === "cdn.discordapp.com" || parsed.hostname === "media.discordapp.net")
        && /^\/(?:ephemeral-)?attachments\/\d+\/\d+\/[^/]+$/.test(parsed.pathname);
}

const DISCORD_CDN_FILE_REGEX = /^https?:\/\/(?:cdn|media)\.discord(?:app)?\.(?:com|net)\/attachments\//i;

export interface CdnFileInfo {
    url: string;
    fileName: string;
}

export function extractCdnFileUrls(urls: string[]): CdnFileInfo[] {
    const files: CdnFileInfo[] = [];
    for (const url of urls) {
        if (!DISCORD_CDN_FILE_REGEX.test(url)) continue;
        try {
            const { pathname } = new URL(url);
            const lastSegment = pathname.split("/").pop() ?? "";
            const fileName = decodeURIComponent(lastSegment);
            if (fileName && fileName.includes(".")) {
                files.push({ url, fileName });
            }
        } catch {
            // invalid URL
        }
    }
    return files;
}

export function truncateUrl(url: string, maxLen = 60): string {
    if (url.length > maxLen) {
        return url.slice(0, maxLen - 3) + "...";
    }
    return url;
}

export interface AnalysisValue {
    details: Array<{
        message: string;
        type: "safe" | "suspicious" | "malicious" | "neutral" | "error";
        discordConnectedMembers?: Array<{
            id: string;
            username: string;
            status: string;
            avatar_url: string;
            activityName?: string;
        }>;
        discordPresenceCount?: number;
    }>;
    timestamp: number;
}

interface QueuedTask {
    run(): Promise<void>;
    reject(error: unknown): void;
}

export class ConcurrencyLimiter {
    private queue: QueuedTask[] = [];
    private running = 0;
    private readonly maxConcurrent: number;
    private readonly maxQueue: number;

    constructor(maxConcurrent: number = 3, maxQueue: number = 500) {
        this.maxConcurrent = maxConcurrent;
        this.maxQueue = maxQueue;
    }

    async run<T>(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            if (this.queue.length >= this.maxQueue) {
                reject(new Error("Analysis queue is full."));
                return;
            }

            const queuedTask: QueuedTask = {
                reject,
                run: async () => {
                    try {
                        const result = await task();
                        resolve(result);
                    } catch (error) {
                        reject(error);
                    } finally {
                        this.running--;
                        this.processQueue();
                    }
                }
            };

            this.queue.push(queuedTask);
            this.processQueue();
        });
    }

    private processQueue() {
        while (this.running < this.maxConcurrent && this.queue.length > 0) {
            this.running++;
            const task = this.queue.shift();
            if (task) {
                task.run().catch(() => {
                    // error already handled in run()
                });
            }
        }
    }

    clear() {
        for (const task of this.queue) {
            task.reject(new Error("Analysis queue was cleared."));
        }
        this.queue = [];
    }
}

export const analyzerLimiter = new ConcurrencyLimiter(3);
