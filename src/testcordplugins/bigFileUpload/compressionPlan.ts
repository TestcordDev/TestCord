/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const MiB = 1024 * 1024;
const CONTAINER_OVERHEAD_BYTES = 160 * 1024;
const MIN_VIDEO_BITRATE = 72_000;
const MIN_TOTAL_BITRATE = 96_000;

export interface EncodingPlan {
    width: number;
    height: number;
    videoBitrate: number;
    audioBitrate: number;
    estimatedBytes: number;
}

export function buildEncodingPlan({
    duration,
    width,
    height,
    originalBytes,
    targetBytes,
}: {
    duration: number;
    width: number;
    height: number;
    originalBytes: number;
    targetBytes: number;
}): EncodingPlan {
    if (![duration, width, height, originalBytes, targetBytes].every(Number.isFinite)
        || duration <= 0 || width <= 0 || height <= 0 || originalBytes <= 0 || targetBytes <= CONTAINER_OVERHEAD_BYTES) {
        throw new Error("Video duration, dimensions, source size, and target size must be positive and finite.");
    }

    const totalBudget = Math.max(
        MIN_TOTAL_BITRATE,
        Math.min(
            Math.floor(originalBytes * 8 / duration * 0.96),
            Math.floor((targetBytes - CONTAINER_OVERHEAD_BYTES) * 8 / duration * 0.86)
        )
    );
    const audioBitrate = Math.min(96_000, Math.floor(totalBudget * 0.22));
    const videoBitrate = Math.max(MIN_VIDEO_BITRATE, totalBudget - audioBitrate - 24_000);
    const maxDimension = videoBitrate < 260_000 ? 360 : videoBitrate < 600_000 ? 480 : videoBitrate < 1_300_000 ? 720 : 1080;
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const even = (value: number) => Math.max(2, Math.floor(value * scale / 2) * 2);
    const outputWidth = even(width);
    const outputHeight = even(height);

    return {
        width: outputWidth,
        height: outputHeight,
        videoBitrate,
        audioBitrate,
        estimatedBytes: duration * (videoBitrate + audioBitrate) / 8 + CONTAINER_OVERHEAD_BYTES,
    };
}

export function isCompressibleVideo(file: File) {
    return file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|avi|ogv)$/i.test(file.name);
}

export function uploadLimitBytes(limitMiB: number) {
    if (!Number.isFinite(limitMiB) || limitMiB <= 0 || limitMiB > 500) throw new RangeError("Upload limit must be between 0 and 500 MiB.");
    return limitMiB * MiB;
}
