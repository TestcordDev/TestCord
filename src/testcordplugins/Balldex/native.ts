/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";
import { promisify } from "util";
import * as zlib from "zlib";

import { BALLS_DATA } from "./ballsData";

const inflateAsync = promisify(zlib.inflate);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PNG_DIMENSION = 4096;

export interface IdentifyResult {
    success: boolean;
    name?: string;
    rarity?: number;
    distance?: number;
    runnerUp?: number;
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

function paethPredictor(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

interface DecodedPNG {
    width: number;
    height: number;
    pixels: Buffer;
}

async function readCappedBuffer(response: Response, maxBytes: number): Promise<Buffer> {
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new Error("Image exceeds maximum allowed size (10 MiB)");
    }

    const reader = response.body?.getReader();
    if (!reader) {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.byteLength > maxBytes) {
            throw new Error("Image exceeds maximum allowed size (10 MiB)");
        }
        return buf;
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error("Image exceeds maximum allowed size (10 MiB)");
        }
        chunks.push(value);
    }

    return Buffer.concat(chunks, total);
}

async function decodePNG(buffer: Buffer): Promise<DecodedPNG> {
    if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) {
        throw new Error("Invalid PNG signature");
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks: Buffer[] = [];
    let palette: Buffer | null = null;
    let trns: Buffer | null = null;

    while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        if (offset + 12 + length > buffer.length) {
            throw new Error("Truncated PNG chunk");
        }
        const type = buffer.toString("ascii", offset + 4, offset + 8);
        const data = buffer.subarray(offset + 8, offset + 8 + length);

        if (type === "IHDR") {
            if (data.length < 13) throw new Error("Invalid PNG IHDR chunk");
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
            interlace = data[12];
        } else if (type === "PLTE") {
            palette = data;
        } else if (type === "tRNS") {
            trns = data;
        } else if (type === "IDAT") {
            idatChunks.push(data);
        } else if (type === "IEND") {
            break;
        }

        offset += 12 + length;
    }

    if (!(width > 0 && height > 0 && width <= MAX_PNG_DIMENSION && height <= MAX_PNG_DIMENSION)) {
        throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
    }
    if (interlace !== 0) throw new Error("Interlaced PNGs are not supported");
    if (bitDepth !== 8) throw new Error(`Unsupported bit depth ${bitDepth}`);

    const bpp = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
    if (bpp == null) throw new Error(`Unsupported color type ${colorType}`);

    const stride = width * bpp;
    const expectedRawLength = height * (stride + 1);
    const compressed = Buffer.concat(idatChunks);
    const raw = await inflateAsync(compressed, { maxOutputLength: expectedRawLength });
    if (raw.length < expectedRawLength) {
        throw new Error("Truncated PNG scanline data");
    }
    const pixels = Buffer.alloc(width * height * 4);

    const readPixel = (row: Buffer, idx: number): [number, number, number, number] => {
        switch (colorType) {
            case 0: { const g = row[idx]; return [g, g, g, 255]; }
            case 2: return [row[idx], row[idx + 1], row[idx + 2], 255];
            case 3: {
                const pi = row[idx];
                if (!palette || (pi + 1) * 3 > palette.length) return [0, 0, 0, 255];
                const a = trns && pi < trns.length ? trns[pi] : 255;
                return [palette[pi * 3], palette[pi * 3 + 1], palette[pi * 3 + 2], a];
            }
            case 4: { const g = row[idx]; return [g, g, g, row[idx + 1]]; }
            case 6: return [row[idx], row[idx + 1], row[idx + 2], row[idx + 3]];
            default: return [0, 0, 0, 255];
        }
    };

    const prevRow = Buffer.alloc(stride);
    const currRow = Buffer.alloc(stride);

    for (let y = 0; y < height; y++) {
        const rowOffset = y * (stride + 1);
        const filterType = raw[rowOffset];
        const rowStart = rowOffset + 1;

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
            const [r, g, b, a] = readPixel(currRow, px * bpp);
            const outIdx = (y * width + px) * 4;
            pixels[outIdx] = r;
            pixels[outIdx + 1] = g;
            pixels[outIdx + 2] = b;
            pixels[outIdx + 3] = a;
        }

        currRow.copy(prevRow);
    }

    return { width, height, pixels };
}

/** 128-bit block-mean hash; must stay in sync with ballsData.ts */
function computeBallHash({ width, height, pixels }: DecodedPNG): string {
    const grid: number[][] = [];

    for (let gy = 0; gy < 9; gy++) {
        const row: number[] = [];
        const y0 = Math.floor(gy * height / 9);
        const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / 9));

        for (let gx = 0; gx < 9; gx++) {
            const x0 = Math.floor(gx * width / 9);
            const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / 9));
            let sum = 0, count = 0;
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const idx = (y * width + x) * 4;
                    const a = pixels[idx + 3] / 255;
                    const r = pixels[idx] * a + 255 * (1 - a);
                    const g = pixels[idx + 1] * a + 255 * (1 - a);
                    const b = pixels[idx + 2] * a + 255 * (1 - a);
                    sum += r * 0.299 + g * 0.587 + b * 0.114;
                    count++;
                }
            }
            row.push(sum / count);
        }
        grid.push(row);
    }

    let hash = "";
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y][x + 1] ? "1" : "0";
        }
    }
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y + 1][x] ? "1" : "0";
        }
    }

    let hex = "";
    for (let i = 0; i < 128; i += 4) {
        hex += parseInt(hash.slice(i, i + 4), 2).toString(16);
    }
    return hex;
}

function hammingDistance(h1: string, h2: string): number {
    let dist = 0;
    for (let i = 0; i < Math.min(h1.length, h2.length); i++) {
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
        const res = await safeFetch(imageUrl, {
            allowedHosts: ["cdn.discordapp.com", "discordapp.net"],
            signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) {
            return { success: false, error: `Failed to fetch image: status ${res.status}` };
        }

        const imageBuffer = await readCappedBuffer(res, MAX_IMAGE_BYTES);
        const decoded = await decodePNG(imageBuffer);
        const targetBin = hexToBin(computeBallHash(decoded));

        let best: { name: string; rarity: number; dist: number; } | null = null;
        let runnerUp = Infinity;

        for (const ball of BALLS_DATA) {
            const dist = hammingDistance(targetBin, hexToBin(ball.hash));
            if (dist < (best?.dist ?? Infinity)) {
                runnerUp = best?.dist ?? Infinity;
                best = { name: ball.name, rarity: ball.rarity, dist };
            } else if (dist < runnerUp) {
                runnerUp = dist;
            }
        }

        if (best) {
            return {
                success: true,
                name: best.name,
                rarity: best.rarity,
                distance: best.dist,
                runnerUp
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
