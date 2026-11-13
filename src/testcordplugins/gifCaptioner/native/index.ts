/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;

async function readCappedBytes(response: Response): Promise<Uint8Array | null> {
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_MEDIA_BYTES) return null;

    const reader = response.body?.getReader();
    if (!reader) {
        const data = new Uint8Array(await response.arrayBuffer());
        return data.length && data.byteLength <= MAX_MEDIA_BYTES ? data : null;
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_MEDIA_BYTES) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    if (!size) return null;

    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return data;
}

export async function fetchMedia(_event: IpcMainInvokeEvent, url: string) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        if (!url) return null;

        const controller = new AbortController();
        timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        const response = await safeFetch(url, { signal: controller.signal });
        if (!response.ok) return null;

        const data = await readCappedBytes(response);
        if (!data) return null;

        return {
            data,
            contentType: response.headers.get("content-type") ?? ""
        };
    } catch {
        return null;
    } finally {
        if (timeout) clearTimeout(timeout);
    }
}

export function gifCaptionerUniqueIdThingyIdkMan() { }
