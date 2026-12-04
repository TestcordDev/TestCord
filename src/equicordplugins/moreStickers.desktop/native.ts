/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { IpcMainInvokeEvent } from "electron";
import { existsSync } from "fs";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";

import type { DcconStickerImage, DcconStickerPack } from "./types";

export async function fetchLine(_: IpcMainInvokeEvent, url: string, init?: RequestInit) {
    const { hostname } = new URL(url);
    if (hostname !== "store.line.me" && !hostname.endsWith(".line-scdn.net")) throw new Error("Unknown URL");
    const res = await fetch(url, init);
    return { status: res.status, type: res.headers.get("content-type") ?? "", data: await res.arrayBuffer() };
}

const DCCON_DETAIL_URL = "https://dccon.dcinside.com/index/package_detail";
const DCCON_IMAGE_HOST = "dcimg5.dcinside.com";
const DCCON_CACHE_DIR = path.join(DATA_DIR, "MoreStickers", "dccon");
const DCCON_TIMEOUT_MS = 15000;
const MAX_PACKAGE_ID = 32;
const MAX_STICKERS_PER_PACK = 100;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = {
    gif: "image/gif",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
};

let dcconCookies: Record<string, string> | null = null;

function getSetCookie(response: Response) {
    const headers = response.headers as Headers & { getSetCookie?: () => string[]; };
    const values = headers.getSetCookie?.() ?? [];
    if (values.length) return values;
    const merged = response.headers.get("set-cookie");
    return merged ? merged.split(/,(?=[^;,]+=)/g) : [];
}

function mimeFor(ext: string) {
    return MIME_BY_EXT[ext.toLowerCase()] ?? "application/octet-stream";
}

function safeFileName(file: string) {
    return file.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 120) || "image";
}

function normalizePackageId(packageIdx: string) {
    const id = String(packageIdx ?? "").trim();
    if (!/^\d{1,12}$/.test(id)) throw new Error("DCCON package id must be numeric");
    if (id.length > MAX_PACKAGE_ID) throw new Error("DCCON package id is too long");
    return id;
}

async function getCookies(): Promise<Record<string, string>> {
    if (dcconCookies && Object.keys(dcconCookies).length) return dcconCookies;

    const res = await fetch(DCCON_DETAIL_URL, { signal: AbortSignal.timeout(DCCON_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`DCCON cookie request failed (${res.status})`);

    const cookies: Record<string, string> = {};
    for (const cookie of getSetCookie(res)) {
        const pair = cookie.split(";")[0];
        const idx = pair.indexOf("=");
        if (idx <= 0) continue;
        cookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }

    if (!cookies.ci_c) throw new Error("DCCON did not return a session cookie");
    dcconCookies = cookies;
    return cookies;
}

async function fetchCachedImage(imagePath: string, ext: string): Promise<Uint8Array> {
    const safePath = safeFileName(imagePath);
    const fileName = `${safePath}.${safeFileName(ext)}`;
    const cachePath = path.join(DCCON_CACHE_DIR, fileName);

    if (existsSync(cachePath)) return new Uint8Array(await readFile(cachePath));

    const url = new URL("https://" + DCCON_IMAGE_HOST + "/dccon.php");
    url.searchParams.set("no", imagePath);

    const res = await fetch(url, {
        headers: { Referer: "https://dccon.dcinside.com/" },
        signal: AbortSignal.timeout(DCCON_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`DCCON image request failed (${res.status})`);

    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.byteLength > MAX_IMAGE_BYTES) throw new Error("DCCON image is too large");

    await mkdir(DCCON_CACHE_DIR, { recursive: true });
    await writeFile(cachePath, buffer);
    return buffer;
}

function toDataImage(title: string, imagePath: string, ext: string, data: Uint8Array): DcconStickerImage {
    return {
        title,
        path: imagePath,
        ext,
        mimeType: mimeFor(ext),
        data: Buffer.from(data).toString("base64")
    };
}

export async function fetchDcconPackage(_: IpcMainInvokeEvent, packageIdx: string): Promise<DcconStickerPack> {
    const id = normalizePackageId(packageIdx);
    const cookies = await getCookies();

    const res = await fetch(DCCON_DETAIL_URL, {
        method: "POST",
        body: new URLSearchParams({
            ci_t: cookies.ci_c,
            package_idx: id
        }),
        headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Cookie": Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; "),
            "X-Requested-With": "XMLHttpRequest"
        },
        signal: AbortSignal.timeout(DCCON_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`DCCON package request failed (${res.status})`);

    const info = await res.json() as {
        info?: { title?: string; main_img_path?: string; };
        detail?: { title?: string; path?: string; ext?: string; }[];
    };

    if (!info?.info || !Array.isArray(info.detail) || info.detail.length === 0) {
        throw new Error("DCCON package is empty or does not exist");
    }

    const details = info.detail
        .filter(s => typeof s?.path === "string" && s.path.length > 0)
        .slice(0, MAX_STICKERS_PER_PACK);

    const iconPath = info.info.main_img_path ?? details[0].path;
    const iconData = await fetchCachedImage(iconPath!, "png");

    const stickers = await Promise.all(details.map(async s => {
        const ext = (s.ext ?? "png").toLowerCase();
        const data = await fetchCachedImage(s.path!, ext);
        return toDataImage(s.title ?? s.path!, s.path!, ext, data);
    }));

    return {
        title: info.info.title ?? `DCCON ${id}`,
        icon: toDataImage(info.info.title ?? `DCCON ${id}`, iconPath!, "png", iconData),
        stickers
    };
}
