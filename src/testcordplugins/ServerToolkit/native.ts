/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs in the Electron main process (Node). Requests from here carry no browser
// Origin header and are not subject to CORS, which Discord requires for webhooks.

import { readCappedText, safeFetch } from "@main/utils/safeFetch";
import { randomUUID } from "crypto";
import { IpcMainInvokeEvent } from "electron";

import { readResponseBytes } from "./download";

const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+(?:\/messages\/\d+)?(?:\?[\w=&%.-]*)?$/;
const CDN_RE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net|cdn\.discord\.com|images-ext-\d+\.discordapp\.net)\//;
const requests = new Map<string, AbortController>();
const MAX_FILE_BYTES = 100 * 1024 * 1024;

async function request<T>(event: IpcMainInvokeEvent, id: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (typeof id !== "string" || !/^[\da-f-]{36}$/i.test(id) || requests.size >= 32) throw new Error("Invalid request.");
    const key = `${event.sender.id}:${id}`;
    if (requests.has(key)) throw new Error("Request already exists.");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    requests.set(key, ctrl);
    try { return await run(ctrl.signal); }
    finally { clearTimeout(timer); requests.delete(key); ctrl.abort(); }
}

export function cancelRequest(event: IpcMainInvokeEvent, id: string): void {
    if (typeof id === "string") requests.get(`${event.sender.id}:${id}`)?.abort();
}

export interface NativeFile {
    name: string;
    type: string;
    data: Uint8Array;
}

export async function webhookRequest(
    event: IpcMainInvokeEvent,
    method: "POST" | "PATCH" | "DELETE",
    url: string,
    payloadJson: string | null,
    files: NativeFile[],
    requestId = randomUUID()
): Promise<{ status: number; text: string; retryAfter: string | null; error?: string; }> {
    if (typeof url !== "string" || url.length > 4096 || !WEBHOOK_RE.test(url)) return { status: 0, text: "", retryAfter: null, error: "Blocked: not a Discord webhook URL" };
    if (method !== "POST" && method !== "PATCH" && method !== "DELETE") {
        return { status: 0, text: "", retryAfter: null, error: "Blocked: bad method" };
    }
    if (payloadJson !== null && (typeof payloadJson !== "string" || payloadJson.length > 2 * 1024 * 1024)) return { status: 0, text: "", retryAfter: null, error: "Invalid webhook payload." };
    if (!Array.isArray(files) || files.length > 10 || files.some(file => !file || typeof file.name !== "string" || file.name.length > 256 || typeof file.type !== "string" || !ArrayBuffer.isView(file.data)) || files.reduce((sum, file) => sum + file.data.byteLength, 0) > MAX_FILE_BYTES) return { status: 0, text: "", retryAfter: null, error: "Invalid webhook files." };
    try {
        const headers: Record<string, string> = { "User-Agent": "ServerToolkit" };
        let body: BodyInit | undefined;
        if (payloadJson != null) {
            if (files.length) {
                const fd = new FormData();
                fd.append("payload_json", payloadJson);
                files.forEach((f, i) => {
                    fd.append(`files[${i}]`, new Blob([new Uint8Array(f.data)], { type: f.type || "application/octet-stream" }), f.name);
                });
                body = fd;
            } else {
                body = payloadJson;
                headers["Content-Type"] = "application/json";
            }
        }
        return await request(event, requestId, async signal => {
            const res = await safeFetch(url, { method, headers, body, signal, allowedHosts: ["discord.com", "discordapp.com"] });
            return { status: res.status, text: await readCappedText(res, 512 * 1024), retryAfter: res.headers.get("retry-after") };
        });
    } catch {
        return { status: 0, text: "", retryAfter: null, error: "The webhook request failed or was cancelled." };
    }
}

export async function downloadFile(
    event: IpcMainInvokeEvent,
    url: string,
    requestId = randomUUID()
): Promise<{ ok: boolean; status: number; data?: Uint8Array; error?: string; }> {
    if (typeof url !== "string" || url.length > 4096 || !CDN_RE.test(url)) return { ok: false, status: 0, error: "Blocked: not a Discord CDN URL" };
    try {
        return await request(event, requestId, async signal => {
            const res = await safeFetch(url, { headers: { "User-Agent": "ServerToolkit" }, signal, allowedHosts: ["discordapp.com", "discordapp.net", "cdn.discord.com"] });
            if (!res.ok) return { ok: false, status: res.status };
            return { ok: true, status: res.status, data: await readResponseBytes(res, MAX_FILE_BYTES, signal) };
        });
    } catch {
        return { ok: false, status: 0, error: "The download failed, exceeded its limit or was cancelled." };
    }
}
