/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { safeFetch } from "@main/utils/safeFetch";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_HOSTS = ["randomuser.me", "cdn.discordapp.com", "media.discordapp.net"] as const;

function isPluginEnabled() {
    return RendererSettings.store.plugins?.Identity?.enabled === true;
}

async function readCappedBytes(response: Response, maxBytes: number): Promise<Buffer> {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new Error("Image exceeds maximum allowed size");
    }

    const reader = response.body?.getReader();
    if (!reader) {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.byteLength > maxBytes) throw new Error("Image exceeds maximum allowed size");
        return buf;
    }

    const chunks: Buffer[] = [];
    let received = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error("Image exceeds maximum allowed size");
        }
        chunks.push(Buffer.from(value));
    }

    return Buffer.concat(chunks, received);
}

export async function RequestRandomUser() {
    if (!isPluginEnabled()) {
        return JSON.stringify({ error: "Identity plugin is disabled" });
    }

    try {
        const res = await safeFetch("https://randomuser.me/api/", {
            allowedHosts: ["randomuser.me"]
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data = await res.json();
        if (!data?.results?.[0]) throw new Error("Empty randomuser response");

        return JSON.stringify(data.results[0]);
    } catch (error) {
        console.error("Error fetching random user:", error);
        return JSON.stringify({ error: "Failed to fetch random user" });
    }
}

export async function ToBase64ImageUrl(_: unknown, data: { imgUrl?: unknown; }) {
    if (!isPluginEnabled()) {
        return JSON.stringify({ error: "Identity plugin is disabled" });
    }

    const imgUrl = typeof data?.imgUrl === "string" ? data.imgUrl : "";
    if (!imgUrl) {
        return JSON.stringify({ error: "Invalid image URL" });
    }

    try {
        const fetchImageUrl = await safeFetch(imgUrl, {
            allowedHosts: ALLOWED_IMAGE_HOSTS
        });
        if (!fetchImageUrl.ok) throw new Error(`HTTP ${fetchImageUrl.status}`);

        const responseBuffer = await readCappedBytes(fetchImageUrl, MAX_IMAGE_BYTES);
        const contentType = (fetchImageUrl.headers.get("Content-Type") || "image/png").split(";")[0].trim() || "image/png";
        const toBase64 = `data:${contentType};base64,${responseBuffer.toString("base64")}`;

        return JSON.stringify({ data: toBase64 });
    } catch (error) {
        console.error("Error converting image to Base64:", error);
        return JSON.stringify({ error: "Failed to convert image to Base64" });
    }
}
