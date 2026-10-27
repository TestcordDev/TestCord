/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";
import * as zlib from "zlib";

import { BALLS_DATA } from "./ballsData";

export interface IdentifyResult {
    success: boolean;
    name?: string;
    rarity?: number;
    distance?: number;
    error?: string;
}

const ALLOWED_HOSTS = ["cdn.discordapp.com", "media.discordapp.net"];

function isValidImageUrl(urlStr: string): boolean {
    let url: URL;
    try {
        url = new URL(urlStr);
    } catch {
        return false;
    }
    return url.protocol === "https:" && (
        ALLOWED_HOSTS.includes(url.hostname) || url.hostname.endsWith(".discordapp.net")
    );
}

function hexToBin(hex: string): string {
    let bin = "";
    for (let i = 0; i < hex.length; i++) {
        bin += parseInt(hex[i], 16).toString(2).padStart(4, "0");
    }
    return bin;
}

const precomputedBalls = BALLS_DATA.map(b => ({
    name: b.name,
    rarity: b.rarity,
    bin: hexToBin(b.hash)
}));

function paethPredictor(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

function decodePNG(buffer: Buffer): { width: number; height: number; pixels: Buffer; } {
    if (buffer.readUInt32BE(0) !== 0x89504E47) {
        throw new Error("Invalid PNG signature");
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let colorType = 0;
    const idatChunks: Buffer[] = [];

    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString("ascii", offset + 4, offset + 8);
        const data = buffer.subarray(offset + 8, offset + 8 + length);

        if (type === "IHDR") {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            colorType = data[9];
        } else if (type === "IDAT") {
            idatChunks.push(data);
        } else if (type === "IEND") {
            break;
        }

        offset += 12 + length;
    }

    const compressed = Buffer.concat(idatChunks);
    const raw = zlib.inflateSync(compressed);

    const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
    const stride = 1 + width * bpp;
    const pixels = Buffer.alloc(width * height * 4);

    const prevRow = Buffer.alloc(width * bpp);
    const currRow = Buffer.alloc(width * bpp);

    for (let y = 0; y < height; y++) {
        const filterType = raw[y * stride];
        const rowStart = y * stride + 1;

        for (let x = 0; x < width * bpp; x++) {
            const rawByte = raw[rowStart + x];
            const left = x >= bpp ? currRow[x - bpp] : 0;
            const up = prevRow[x];
            const upLeft = x >= bpp ? prevRow[x - bpp] : 0;

            let val = 0;
            switch (filterType) {
                case 0: val = rawByte; break;
                case 1: val = (rawByte + left) & 0xFF; break;
                case 2: val = (rawByte + up) & 0xFF; break;
                case 3: val = (rawByte + Math.floor((left + up) / 2)) & 0xFF; break;
                case 4: val = (rawByte + paethPredictor(left, up, upLeft)) & 0xFF; break;
                default: val = rawByte; break;
            }
            currRow[x] = val;
        }

        for (let px = 0; px < width; px++) {
            const outIdx = (y * width + px) * 4;
            const inIdx = px * bpp;
            pixels[outIdx] = currRow[inIdx];
            pixels[outIdx + 1] = currRow[inIdx + 1];
            pixels[outIdx + 2] = currRow[inIdx + 2];
            pixels[outIdx + 3] = bpp === 4 ? currRow[inIdx + 3] : 255;
        }

        currRow.copy(prevRow);
    }

    return { width, height, pixels };
}

function computeDHash(buffer: Buffer): string {
    const { width, height, pixels } = decodePNG(buffer);

    const grid: number[][] = [];
    for (let y = 0; y < 8; y++) {
        const row: number[] = [];
        const py = Math.floor((y + 0.5) * (height / 8));
        for (let x = 0; x < 9; x++) {
            const px = Math.floor((x + 0.5) * (width / 9));
            const idx = (py * width + px) * 4;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            const a = pixels[idx + 3] / 255;
            const gr = (r * a + 255 * (1 - a)) * 0.299 +
                       (g * a + 255 * (1 - a)) * 0.587 +
                       (b * a + 255 * (1 - a)) * 0.114;
            row.push(gr);
        }
        grid.push(row);
    }

    let hash = "";
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y][x + 1] ? "1" : "0";
        }
    }
    return hash;
}

function hammingDistance(h1: string, h2: string): number {
    let dist = 0;
    for (let i = 0; i < h1.length; i++) {
        if (h1[i] !== h2[i]) dist++;
    }
    return dist;
}

export async function identifyBallFromUrl(
    _: IpcMainInvokeEvent,
    imageUrl: string
): Promise<IdentifyResult> {
    if (typeof imageUrl !== "string") {
        return { success: false, error: "Invalid image URL type." };
    }

    if (!isValidImageUrl(imageUrl)) {
        return { success: false, error: "URL not in allowlist." };
    }

    try {
        const res = await fetch(imageUrl, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) {
            return { success: false, error: `Failed to fetch image: status ${res.status}` };
        }

        const arrayBuffer = await res.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const hash = computeDHash(buffer);

        let bestMatch: (typeof precomputedBalls)[0] | null = null;
        let minDistance = Infinity;

        for (const ball of precomputedBalls) {
            const dist = hammingDistance(hash, ball.bin);
            if (dist < minDistance) {
                minDistance = dist;
                bestMatch = ball;
            }
        }

        if (bestMatch) {
            return {
                success: true,
                name: bestMatch.name,
                rarity: bestMatch.rarity,
                distance: minDistance
            };
        }

        return { success: false, error: "No match found in database." };
    } catch (err) {
        return {
            success: false,
            error: err instanceof Error ? err.message : String(err)
        };
    }
}
