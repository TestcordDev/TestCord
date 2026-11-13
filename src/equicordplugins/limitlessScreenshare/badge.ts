/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Fake ("spoofed") stream badge, ported from the StreamEnhancer plugin (omaw / DavidHiFi fork).
// Only the *advertised* metadata is changed. Capture resolution, FPS and bitrate of the real
// stream are never touched, and with the feature off every function here is a pass-through.

export interface BadgeConfig {
    enabled: boolean;
    width: number;
    height: number;
    fps: number;
}

export const BADGE_RESOLUTION_PRESETS: readonly number[] = [144, 360, 480, 720, 1080, 1440, 2160, 4320, 8640, 17280, 34560, 69420];
export const BADGE_FPS_PRESETS: readonly number[] = [30, 60, 67, 120, 144, 240, 360, 1000];

export const MAX_BADGE_HEIGHT = 69420;
// Viewer testing in StreamEnhancer found that values above 1000 FPS are displayed as 0.
export const MAX_BADGE_FPS = 1000;
export const DEFAULT_BADGE_HEIGHT: number = 4320;
export const DEFAULT_BADGE_FPS: number = 360;

const MAX_INT32 = 2147483647;

// VideoResolutionType is a string enum ("fixed" / "source"). A number here is dropped by the
// voice gateway, which hides the badge for every viewer while the local tile keeps rendering.
const fixedResolutionType = (nativeType: unknown) =>
    typeof nativeType === "string" && nativeType !== "source" ? nativeType : "fixed";

type BadgeStream = {
    maxResolution?: { type?: unknown; } | null;
    maxFrameRate?: number;
};

const isBadgeStream = (stream: unknown): stream is BadgeStream =>
    stream != null && typeof stream === "object" && ("maxResolution" in stream || "maxFrameRate" in stream);

const clampInt = (value: unknown, fallback: number, max: number) =>
    typeof value === "number" && Number.isFinite(value)
        ? Math.min(max, Math.max(1, Math.round(value)))
        : fallback;

export const widthForHeight = (height: number) => Math.round(height * 16 / 9);

export function getBadgeConfig(source: {
    fakeBadgeEnabled?: unknown;
    fakeBadgeHeight?: unknown;
    fakeBadgeFps?: unknown;
}): BadgeConfig {
    const height = clampInt(source.fakeBadgeHeight, DEFAULT_BADGE_HEIGHT, MAX_BADGE_HEIGHT);
    return {
        enabled: source.fakeBadgeEnabled === true,
        height,
        width: widthForHeight(height),
        fps: clampInt(source.fakeBadgeFps, DEFAULT_BADGE_FPS, MAX_BADGE_FPS)
    };
}

// Viewer-facing badge: rewrites the stream entries sent to the voice gateway.
export function advertiseBadge(rtc: { context?: string; } | null | undefined, streams: unknown, config: BadgeConfig): unknown {
    if (!config.enabled || rtc?.context !== "stream" || !Array.isArray(streams)) return streams;

    return streams.map(stream => {
        if (!isBadgeStream(stream)) return stream;
        return {
            ...stream,
            maxResolution: {
                type: fixedResolutionType(stream.maxResolution?.type),
                width: config.width,
                height: config.height
            },
            maxPixelCount: Math.min(config.width * config.height, MAX_INT32),
            maxFrameRate: config.fps
        };
    });
}

// Local badge (your own stream tile).
export function applyBadgeFps<T>(fps: T, config: BadgeConfig): T | number {
    return config.enabled ? config.fps : fps;
}

export function applyBadgeResolution<T>(resolution: T, config: BadgeConfig): T {
    if (!config.enabled || resolution == null || typeof resolution !== "object") return resolution;

    return {
        ...(resolution as object),
        width: config.width,
        height: config.height,
        type: fixedResolutionType((resolution as { type?: unknown; }).type)
    } as T;
}
