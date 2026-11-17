/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export async function readImageBytes(response: Response, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const length = Number(response.headers.get("content-length"));
    if (length > MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        throw new Error("Preview exceeded the size limit.");
    }
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const abort = () => { void reader.cancel(signal?.reason).catch(() => undefined); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
        for (;;) {
            signal?.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_IMAGE_BYTES) throw new Error("Preview exceeded the size limit.");
            chunks.push(value);
        }
        signal?.throwIfAborted();
        const result = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
        return result;
    } finally {
        signal?.removeEventListener("abort", abort);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}
