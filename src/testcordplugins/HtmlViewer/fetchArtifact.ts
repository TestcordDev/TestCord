/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net", "media.discordapp.com"]);
export const MAX_HTML_BYTES = 8 * 1024 * 1024;

export async function fetchArtifact(url: string, signal: AbortSignal, request: typeof fetch = fetch): Promise<string> {
    const target = new URL(url);
    if (target.protocol !== "https:" || !HOSTS.has(target.hostname) || target.username || target.password) {
        throw new Error("Only Discord attachment URLs can be previewed.");
    }
    const response = await request(target.href, { signal, credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get("content-length")) > MAX_HTML_BYTES) throw new Error("HTML exceeds the 8 MiB preview limit.");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("The attachment has no readable body.");
    let bytes = 0;
    let html = "";
    const decoder = new TextDecoder();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_HTML_BYTES) throw new Error("HTML exceeds the 8 MiB preview limit.");
            html += decoder.decode(value, { stream: true });
        }
        return html + decoder.decode();
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
