/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";

const ALLOWED_HOSTS = new Set([
    "cdn.discordapp.com",
    "media.discordapp.net",
]);

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const FETCH_TIMEOUT_MS = 30000;
const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
const MIN_MAX_BYTES = 1024;
const HARD_CAP_MAX_BYTES = 100 * 1024 * 1024;

function clampMaxBytes(maxBytes: unknown): number {
    const num = Number(maxBytes);
    const base = Number.isFinite(num) && num > 0 ? Math.floor(num) : DEFAULT_MAX_BYTES;
    return Math.min(Math.max(base, MIN_MAX_BYTES), HARD_CAP_MAX_BYTES);
}

function checkUrl(rawUrl: string) {
    if (typeof rawUrl !== "string") throw new Error("Invalid URL");
    const url = new URL(rawUrl);
    if (url.protocol !== "https:") throw new Error("Not an https URL");
    if (!ALLOWED_HOSTS.has(url.hostname)) throw new Error("Not a Discord CDN host");

    const path = decodeURIComponent(url.pathname).toLowerCase();
    if (!path.startsWith("/attachments/") && !path.startsWith("/ephemeral-attachments/"))
        throw new Error("Not an attachment path");
    if (!path.endsWith(".pdf")) throw new Error("Not a PDF");

    return url;
}

export async function fetchPdf(_: IpcMainInvokeEvent, rawUrl: string, maxBytes: number) {
    const url = checkUrl(rawUrl);
    const safeMaxBytes = clampMaxBytes(maxBytes);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
        const res = await fetch(url, {
            redirect: "manual",
            signal: controller.signal,
            headers: { Accept: "application/pdf,*/*;q=0.1" },
        });

        if (res.status >= 300 && res.status < 400) throw new Error("CDN tried to redirect, refusing");
        if (!res.ok) throw new Error(`CDN returned ${res.status}`);

        const declared = Number(res.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > safeMaxBytes) {
            throw new Error(`PDF is ${(declared / 1024 / 1024).toFixed(1)} MB which exceeds the limit`);
        }
        if (!res.body) throw new Error("Empty response body");

        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;

            total += value.byteLength;
            if (total > safeMaxBytes) {
                void reader.cancel().catch(() => { });
                throw new Error("PDF exceeded the size limit mid-download");
            }
            chunks.push(value);
        }

        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.byteLength;
        }

        if (total < PDF_MAGIC.length) throw new Error("Downloaded data is not a valid PDF");
        for (let i = 0; i < PDF_MAGIC.length; i++) {
            if (out[i] !== PDF_MAGIC[i]) throw new Error("Downloaded data is not a valid PDF");
        }

        return out;
    } finally {
        clearTimeout(timeout);
    }
}
