/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { showToast, Toasts } from "@webpack/common";

import { getConfig, type PreviewConfig, setSetting } from "./settings";
import { getSavedPreview, imageFileToStreamPreview, savePreview } from "./utilities";

const logger = new Logger("CustomStreamPreviewPlus");

/** Where the full-size chosen image lives. A Blob, not a data URL: it can be many MB. */
const SOURCE_FILE_KEY = "CustomStreamPreviewPlus_sourceImage";
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
/** Same upper bound StreamEnhancer uses for a preview upload. */
const MAX_PAYLOAD_BYTES = 200 * 1024;
const URL_LOAD_TIMEOUT_MS = 20_000;

// The original plugin's output size, used only to describe a legacy payload.
const LEGACY_WIDTH = 454;
const LEGACY_HEIGHT = 256;

// ── Source image (file in DataStore, or URL) ──────────────────────────────────
interface LoadedSource {
    id: string;
    image: HTMLImageElement;
}

let fileVersion = 0;
let loaded: LoadedSource | null = null;
let warnedUrl = "";

const decodeImage = (src: string, crossOrigin: boolean): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
        const image = new Image();

        const timeout = setTimeout(() => {
            image.onload = null;
            image.onerror = null;
            reject(new Error("Image load timed out."));
        }, URL_LOAD_TIMEOUT_MS);

        image.onload = () => {
            clearTimeout(timeout);
            if (image.naturalWidth > 0 && image.naturalHeight > 0) resolve(image);
            else reject(new Error("Image has no size."));
        };
        image.onerror = () => {
            clearTimeout(timeout);
            reject(new Error("Image failed to load."));
        };

        // Needed so a cross-origin image does not taint the canvas (toDataURL would throw).
        if (crossOrigin) image.crossOrigin = "anonymous";
        image.src = src;
    });

export async function saveSourceFile(file: Blob): Promise<void> {
    if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
    if (file.size > MAX_SOURCE_BYTES) throw new Error("Image is larger than 25 MB.");

    await DataStore.set(SOURCE_FILE_KEY, file);
    fileVersion++;
    loaded = null;
}

export async function clearSourceFile(): Promise<void> {
    await DataStore.del(SOURCE_FILE_KEY);
    fileVersion++;
    loaded = null;
}

/** File first, then URL (the same priority StreamEnhancer uses). Null when neither loads. */
async function loadSourceImage(cfg: PreviewConfig): Promise<LoadedSource | null> {
    if (cfg.sourceFileName) {
        const id = `file:${fileVersion}`;
        if (loaded?.id === id) return loaded;

        const blob = await DataStore.get<Blob>(SOURCE_FILE_KEY);
        if (blob) {
            const objectUrl = URL.createObjectURL(blob);
            try {
                const image = await decodeImage(objectUrl, false);
                loaded = { id, image };
                return loaded;
            } catch (error) {
                logger.warn("The saved preview image file could not be decoded.", error);
            } finally {
                // Safe once decoding finished: the element keeps its own decoded copy.
                URL.revokeObjectURL(objectUrl);
            }
        }
    }

    if (cfg.sourceUrl) {
        const url = cfg.sourceUrl;
        const id = `url:${url}`;
        if (loaded?.id === id) return loaded;

        try {
            const image = await decodeImage(url, !url.startsWith("data:"));
            loaded = { id, image };
            return loaded;
        } catch (error) {
            logger.warn("Custom preview image URL failed to load:", url, error);
            // Most hosts that block cross-origin loads do so silently. Say so once per URL.
            if (!url.startsWith("data:") && warnedUrl !== url) {
                warnedUrl = url;
                showToast("The preview image URL did not load. Its host may block cross-origin images; choose the image file instead.", Toasts.Type.FAILURE);
            }
        }
    }

    return null;
}

// ── Renderer ──────────────────────────────────────────────────────────────────
interface RenderResult {
    dataUrl: string;
    width: number;
    height: number;
    bytes: number;
}

export const dataUrlBytes = (dataUrl: string): number => {
    const comma = dataUrl.indexOf(",");
    const padding = dataUrl.endsWith("==") ? 2 : dataUrl.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((dataUrl.length - comma - 1) * 3 / 4) - padding);
};

const createCanvas = (width: number, height: number): HTMLCanvasElement => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
};

const scaleCanvas = (source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to get canvas context.");

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, width, height);
    return canvas;
};

function drawFitted(ctx: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, fit: PreviewConfig["fit"]): void {
    const iw = image.naturalWidth;
    const ih = image.naturalHeight;

    if (fit === "stretch") {
        ctx.drawImage(image, 0, 0, iw, ih, 0, 0, width, height);
        return;
    }

    if (fit === "contain") {
        const scale = Math.min(width / iw, height / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.drawImage(image, 0, 0, iw, ih, (width - dw) / 2, (height - dh) / 2, dw, dh);
        return;
    }

    // cover: centre-crop to the frame's aspect ratio (what the original plugin does for 16:9)
    const scale = Math.max(width / iw, height / ih);
    const sw = width / scale;
    const sh = height / scale;
    ctx.drawImage(image, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, width, height);
}

/**
 * Encode as JPEG within MAX_PAYLOAD_BYTES: first lower the quality (down to 35%, or the
 * requested quality if that is lower), then shrink the frame by 15% and try again.
 */
function encodeWithinLimit(source: HTMLCanvasElement, requestedQuality: number): RenderResult {
    const floorQuality = Math.min(requestedQuality, 0.35);
    let current = source;
    let quality = requestedQuality;

    for (; ;) {
        for (let q = quality; q >= floorQuality - 1e-6; q -= 0.1) {
            const dataUrl = current.toDataURL("image/jpeg", Number(Math.max(q, 0.1).toFixed(2)));
            const bytes = dataUrlBytes(dataUrl);
            if (bytes <= MAX_PAYLOAD_BYTES) return { dataUrl, width: current.width, height: current.height, bytes };
        }

        const nextWidth = Math.round(current.width * 0.85);
        const nextHeight = Math.round(current.height * 0.85);
        if (nextWidth < 160 || nextHeight < 90) break;

        current = scaleCanvas(source, nextWidth, nextHeight);
        quality = Math.min(quality, 0.7);
    }

    const dataUrl = current.toDataURL("image/jpeg", Math.max(floorQuality, 0.1));
    return { dataUrl, width: current.width, height: current.height, bytes: dataUrlBytes(dataUrl) };
}

// ── Maximum quality ───────────────────────────────────────────────────────────
// "Best possible" under the size limit means: keep as many pixels as can be stored at a near-lossless
// JPEG quality, then spend whatever room is left on quality. (More pixels at poor quality, or fewer
// pixels at 100 %, both look worse than this balance.)
const MAX_MODE_TARGET_QUALITY = 0.85;
const MAX_MODE_MIN_WIDTH = 640;
const MAX_MODE_MAX_WIDTH = 2560;
const FRAME_ASPECT = 16 / 9;

const encodeAt = (canvas: HTMLCanvasElement, quality: number) => {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    return { dataUrl, bytes: dataUrlBytes(dataUrl) };
};

/** `fitting` is a result at `from` that is known to fit; look for a higher quality that still does. */
function raiseQuality(canvas: HTMLCanvasElement, fitting: { dataUrl: string; bytes: number; }, from: number): RenderResult {
    let best = fitting;

    const top = encodeAt(canvas, 1);
    if (top.bytes <= MAX_PAYLOAD_BYTES) {
        best = top;
    } else {
        let low = from;
        let high = 1;
        for (let i = 0; i < 4; i++) {
            const middle = (low + high) / 2;
            const probe = encodeAt(canvas, middle);
            if (probe.bytes <= MAX_PAYLOAD_BYTES) {
                best = probe;
                low = middle;
            } else {
                high = middle;
            }
        }
    }

    return { dataUrl: best.dataUrl, width: canvas.width, height: canvas.height, bytes: best.bytes };
}

function encodeMaxQuality(source: HTMLCanvasElement): RenderResult {
    let current = source;

    for (let attempt = 0; attempt < 8; attempt++) {
        const probe = encodeAt(current, MAX_MODE_TARGET_QUALITY);
        if (probe.bytes <= MAX_PAYLOAD_BYTES) return raiseQuality(current, probe, MAX_MODE_TARGET_QUALITY);

        // Too big even at 85 %: shrink the frame. File size grows roughly with the pixel count, so aim
        // for the size that should land just under the limit (always at least 8 % smaller, so this ends).
        const ratio = Math.min(Math.sqrt(MAX_PAYLOAD_BYTES / probe.bytes) * 0.97, 0.92);
        const width = Math.floor(current.width * ratio);
        const height = Math.floor(current.height * ratio);
        if (width < MAX_MODE_MIN_WIDTH || height < Math.round(MAX_MODE_MIN_WIDTH / FRAME_ASPECT)) break;

        current = scaleCanvas(source, width, height);
    }

    // A very detailed frame that won't reach 85 % above 640 px: best effort, lower quality then size.
    return encodeWithinLimit(current, MAX_MODE_TARGET_QUALITY);
}

/** Largest useful frame for a source image: its own resolution (never upscaled), capped. */
function maxModeFrameSize(image: HTMLImageElement, fit: PreviewConfig["fit"]): { width: number; height: number; } {
    const iw = image.naturalWidth;
    const ih = image.naturalHeight;
    const natural = fit === "cover" ? Math.min(iw, ih * FRAME_ASPECT)
        : fit === "contain" ? Math.max(iw, ih * FRAME_ASPECT)
            : iw;

    const width = Math.min(MAX_MODE_MAX_WIDTH, Math.max(MAX_MODE_MIN_WIDTH, Math.round(natural)));
    const even = width - (width % 2);
    return { width: even, height: Math.round(even / FRAME_ASPECT) };
}

/** Re-encode an existing canvas (Discord's own captured frame) at maximum quality. */
export const encodeCanvasMaxQuality = (canvas: HTMLCanvasElement): { dataUrl: string; width: number; height: number; bytes: number; } =>
    encodeMaxQuality(canvas);

function renderPreview(image: HTMLImageElement, cfg: PreviewConfig): RenderResult {
    const { width, height } = cfg.maxQuality ? maxModeFrameSize(image, cfg.fit) : cfg;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to get canvas context.");

    // JPEG has no alpha: paint black first so transparent PNGs look the same as in the original.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, height);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.filter = cfg.filterEnabled ? `contrast(${cfg.contrast}%) saturate(112%)` : "none";

    ctx.save();
    ctx.translate(cfg.flipX ? width : 0, cfg.flipY ? height : 0);
    ctx.scale(cfg.flipX ? -1 : 1, cfg.flipY ? -1 : 1);
    drawFitted(ctx, image, width, height, cfg.fit);
    ctx.restore();

    return cfg.maxQuality ? encodeMaxQuality(canvas) : encodeWithinLimit(canvas, cfg.quality);
}

const renderKey = (cfg: PreviewConfig) =>
    cfg.maxQuality
        ? ["max", cfg.fit, cfg.flipX, cfg.flipY, cfg.filterEnabled ? cfg.contrast : "off"].join("|")
        : [cfg.width, cfg.height, cfg.quality, cfg.fit, cfg.flipX, cfg.flipY, cfg.filterEnabled ? cfg.contrast : "off"].join("|");

// ── Payload selection ─────────────────────────────────────────────────────────
export interface PreviewPayload {
    dataUrl: string;
    /** "legacy" = the original 454×256 / 10% JPEG that CustomStreamPreview saves. */
    kind: "enhanced" | "legacy";
    width: number;
    height: number;
    bytes: number;
}

let payloadCache: { key: string; payload: PreviewPayload; } | null = null;

/**
 * Picks what to upload. With `legacyOnly`, or whenever the enhanced pipeline is off, has no
 * source image, or fails for any reason, this returns exactly what the original plugin would
 * send, so the original behaviour is always the safety net.
 */
export async function getPayload(legacyOnly = false): Promise<PreviewPayload | null> {
    const cfg = getConfig();

    if (!legacyOnly && cfg.enhanced) {
        try {
            const source = await loadSourceImage(cfg);
            if (source) {
                const key = `${source.id}|${renderKey(cfg)}`;
                if (payloadCache?.key === key) return payloadCache.payload;

                const result = renderPreview(source.image, cfg);
                const payload: PreviewPayload = { kind: "enhanced", ...result };
                payloadCache = { key, payload };
                return payload;
            }
        } catch (error) {
            logger.warn("Enhanced preview could not be rendered; using the original preview format.", error);
        }
    }

    const legacy = await getSavedPreview();
    if (!legacy) return null;
    return { dataUrl: legacy, kind: "legacy", width: LEGACY_WIDTH, height: LEGACY_HEIGHT, bytes: dataUrlBytes(legacy) };
}

/**
 * Cheap check (no rendering): is there a custom preview that should be sent?
 * `ignoreToggle` skips the "Use my custom image" switch (used right while that switch is being flipped).
 */
export async function hasAnyPreview(ignoreToggle = false): Promise<boolean> {
    const cfg = getConfig();
    if (!cfg.useCustom && !ignoreToggle) return false;
    if (cfg.enhanced && (cfg.sourceFileName || cfg.sourceUrl)) return true;
    return (await getSavedPreview()) != null;
}

export const describePayload = (payload: PreviewPayload): string =>
    `${payload.width}×${payload.height} · ${Math.max(1, Math.round(payload.bytes / 1024))} KB${payload.kind === "legacy" ? " · original format" : ""}`;

/**
 * Called when the user picks an image. Does both things:
 *  1. runs the ORIGINAL conversion and saves it under the original key (exactly what
 *     CustomStreamPreview does; it stays the fallback and what "enhanced off" sends);
 *  2. keeps the full-size image so the enhanced pipeline can re-render it with other settings.
 * Throws only if step 1 fails, matching the original plugin's failure behaviour.
 */
export async function applyChosenImage(file: File): Promise<void> {
    const legacy = await imageFileToStreamPreview(file);
    await savePreview(legacy);

    try {
        await saveSourceFile(file);
        setSetting("sourceFileName", file.name || "image");
    } catch (error) {
        logger.warn("Could not keep the full-size image; the original preview format will be used.", error);
        await clearSourceFile().catch(() => { });
        setSetting("sourceFileName", "");
        showToast("Saved in the original preview format only (the full-size copy could not be kept).", Toasts.Type.MESSAGE);
    }
}

export function releasePipeline(): void {
    loaded = null;
    payloadCache = null;
}
