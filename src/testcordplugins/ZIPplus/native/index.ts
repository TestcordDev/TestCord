/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const ALLOWED_ATTACHMENT_HOSTS = ["cdn.discordapp.com", "media.discordapp.net"] as const;

export async function fetchAttachment(_event: IpcMainInvokeEvent, url: string): Promise<Uint8Array | null> {
    try {
        if (!url) return null;

        const res = await safeFetch(url, {
            allowedHosts: ALLOWED_ATTACHMENT_HOSTS,
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;

        const length = Number(res.headers.get("content-length"));
        if (Number.isFinite(length) && length > MAX_ATTACHMENT_BYTES) return null;

        const reader = res.body?.getReader();
        if (!reader) {
            const arrayBuffer = await res.arrayBuffer();
            if (arrayBuffer.byteLength > MAX_ATTACHMENT_BYTES) return null;
            return new Uint8Array(arrayBuffer);
        }

        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > MAX_ATTACHMENT_BYTES) {
                await reader.cancel().catch(() => { });
                return null;
            }
            chunks.push(value);
        }

        const out = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return out;
    } catch {
        return null;
    }
}

export function zipPreviewUniqueIdThingyIdkMan() { }
