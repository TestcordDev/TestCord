/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import { OptionType } from "@utils/types";

const logger = new Logger("CustomStreamPreviewPlus");

export type FitMode = "cover" | "stretch" | "contain";

/** Defaults for the StreamEnhancer preview tools. Also used by "Reset" in the right-click menu. */
export const DEFAULTS = {
    fitMode: "cover" as FitMode, // crop to 16:9 like the original plugin
    flipX: false,
    flipY: false,
    uploadWidth: 1920,
    uploadHeight: 1080,
    jpegQuality: 92,
    filterEnabled: false,
    filterContrast: 112,
    refreshIntervalSec: 60,
    retryIntervalSec: 15,
    stretchThumbnails: false
};

// ── Change notifications ──────────────────────────────────────────────────────
// Option `onChange` callbacks fire when the settings page saves a value; the right-click menu
// writes through setSetting() below, which fires the same notification. index.tsx registers the
// handler, so this file never has to import the sender (no import cycles).
type ChangeHandler = (key: string, value: unknown) => void;
let changeHandler: ChangeHandler | null = null;

export const setSettingsChangeHandler = (handler: ChangeHandler | null) => {
    changeHandler = handler;
};

const notify = (key: string, value: unknown) => {
    try {
        changeHandler?.(key, value);
    } catch (error) {
        logger.error(`Settings change handler failed for "${key}".`, error);
    }
};

const onChange = (key: string) => (value: unknown) => notify(key, value);

// ── Settings ──────────────────────────────────────────────────────────────────
export const settings = definePluginSettings({
    useCustomImage: {
        type: OptionType.BOOLEAN,
        description: "Use my custom image as the stream preview. Turn this off to keep your real stream frame as the preview instead (it is then only upgraded to maximum quality, if \"Maximum quality\" below is on).",
        default: true,
        onChange: onChange("useCustomImage")
    },
    maxQuality: {
        type: OptionType.BOOLEAN,
        description: "Maximum quality: encode the preview at the best quality that fits Discord's 200 KB preview limit (the largest frame that can still be saved at ≥85% JPEG quality, then the quality is raised as far as the limit allows). Works for any custom image, and: with \"Use my custom image\" off: for the real frame of your stream. Ignores the resolution and JPEG quality options below. Needs a client reload (Ctrl+R) once after the plugin is updated.",
        default: false,
        onChange: onChange("maxQuality")
    },
    enhancedPipeline: {
        type: OptionType.BOOLEAN,
        description: "Enhanced pipeline: render your image with the StreamEnhancer preview tools below. Turn this off to use the original Custom Stream Preview format (454×256, 10% JPEG, resent every 5 min) exactly as before.",
        default: true,
        onChange: onChange("enhancedPipeline")
    },
    interceptNativeUploads: {
        type: OptionType.BOOLEAN,
        description: "Keep your preview on screen: while this plugin is sending a preview, Discord's own periodic preview upload (a real frame of your stream) is replaced with your custom preview instead of overwriting it. Needs a client reload (Ctrl+R) once after the plugin is enabled or updated.",
        default: true,
        onChange: onChange("interceptNativeUploads")
    },
    alwaysShowButton: {
        type: OptionType.BOOLEAN,
        description: "Show the panel button even when you are not streaming, so you can pick an image and change settings in advance.",
        default: false,
        onChange: onChange("alwaysShowButton")
    },
    sourceUrl: {
        type: OptionType.STRING,
        description: "Image URL used as the preview source when no image file is chosen (https://…, http://… or data:image/…). A chosen file always wins. Some hosts block cross-origin loads: a file always works.",
        default: "",
        onChange: onChange("sourceUrl")
    },
    sourceFileName: {
        type: OptionType.STRING,
        description: "Name of the chosen image file (the file itself is stored in DataStore).",
        default: "",
        hidden: true
    },
    fitMode: {
        type: OptionType.SELECT,
        description: "How the image is fitted into the upload frame.",
        options: [
            { label: "Crop to fill (original behaviour)", value: "cover", default: true },
            { label: "Stretch to fill", value: "stretch" },
            { label: "Fit inside (black bars)", value: "contain" }
        ],
        onChange: onChange("fitMode")
    },
    flipX: {
        type: OptionType.BOOLEAN,
        description: "Flip the preview horizontally.",
        default: DEFAULTS.flipX,
        onChange: onChange("flipX")
    },
    flipY: {
        type: OptionType.BOOLEAN,
        description: "Flip the preview vertically.",
        default: DEFAULTS.flipY,
        onChange: onChange("flipY")
    },
    uploadWidth: {
        type: OptionType.NUMBER,
        description: "Upload width in pixels (320-3840).",
        default: DEFAULTS.uploadWidth,
        onChange: onChange("uploadWidth")
    },
    uploadHeight: {
        type: OptionType.NUMBER,
        description: "Upload height in pixels (180-2160).",
        default: DEFAULTS.uploadHeight,
        onChange: onChange("uploadHeight")
    },
    jpegQuality: {
        type: OptionType.SLIDER,
        description: "JPEG quality (%). The result is always kept under 200 KB: quality, then size, is lowered automatically if needed.",
        markers: [10, 25, 40, 55, 70, 85, 92, 100],
        default: DEFAULTS.jpegQuality,
        stickToMarkers: false,
        onChange: onChange("jpegQuality")
    },
    filterEnabled: {
        type: OptionType.BOOLEAN,
        description: "Boost contrast and saturation of the uploaded preview.",
        default: DEFAULTS.filterEnabled,
        onChange: onChange("filterEnabled")
    },
    filterContrast: {
        type: OptionType.SLIDER,
        description: "Contrast (%) used by the boost above.",
        markers: [50, 75, 100, 112, 125, 150, 175, 200],
        default: DEFAULTS.filterContrast,
        stickToMarkers: false,
        onChange: onChange("filterContrast")
    },
    refreshIntervalSec: {
        type: OptionType.SLIDER,
        description: "How often the preview is re-sent while streaming (seconds, 30-300). Only used by the enhanced pipeline.",
        markers: [30, 60, 120, 180, 300],
        default: DEFAULTS.refreshIntervalSec,
        stickToMarkers: false,
        onChange: onChange("refreshIntervalSec")
    },
    retryIntervalSec: {
        type: OptionType.SLIDER,
        description: "How long to wait before retrying after a failed upload (seconds, 3-120). Discord's own rate-limit hint always wins.",
        markers: [3, 5, 15, 30, 60, 120],
        default: DEFAULTS.retryIntervalSec,
        stickToMarkers: false,
        onChange: onChange("retryIntervalSec")
    },
    stretchThumbnails: {
        type: OptionType.BOOLEAN,
        description: "Viewer side: stretch stream preview thumbnails to fill their tile instead of letterboxing them.",
        default: DEFAULTS.stretchThumbnails,
        onChange: onChange("stretchThumbnails")
    }
});

/** Write a setting programmatically (right-click menu / modals) and fire the change notification. */
export function setSetting(key: string, value: unknown): void {
    (settings.store as Record<string, unknown>)[key] = value;
    notify(key, value);
}

/** Reset every preview tool to its default. Keeps the master switch and the image source untouched. */
export function resetPreviewTools(): void {
    const store = settings.store as Record<string, unknown>;
    for (const [key, value] of Object.entries(DEFAULTS)) store[key] = value;
    notify("reset", null);
}

// ── Normalized, clamped view of the settings ──────────────────────────────────
export interface PreviewConfig {
    /** Render the custom image with the enhanced pipeline (also implied by `maxQuality`). */
    enhanced: boolean;
    /** Send the custom image at all. Off = leave the real stream frame in place. */
    useCustom: boolean;
    /** Best quality that fits the size limit. */
    maxQuality: boolean;
    interceptNative: boolean;
    sourceUrl: string;
    sourceFileName: string;
    fit: FitMode;
    flipX: boolean;
    flipY: boolean;
    width: number;
    height: number;
    /** 0.1, 1 */
    quality: number;
    filterEnabled: boolean;
    contrast: number;
    refreshMs: number;
    retryMs: number;
    stretchThumbnails: boolean;
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
    if (value === "" || value == null) return fallback;
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** Accepts http(s) URLs and data:image URIs; anything else becomes "". */
export function sanitizeSourceUrl(value: unknown): string {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("data:image/")) return trimmed;

    try {
        const url = new URL(trimmed);
        if (url.protocol !== "https:" && url.protocol !== "http:") return "";
        return url.toString();
    } catch {
        return "";
    }
}

/**
 * Every value is re-validated on read, because the settings page accepts free-form numbers.
 * Never read `settings.store` directly for these options.
 */
export function getConfig(): PreviewConfig {
    const s = settings.store;
    const fit: FitMode = s.fitMode === "stretch" || s.fitMode === "contain" ? s.fitMode : "cover";

    const maxQuality = Boolean(s.maxQuality);

    return {
        enhanced: Boolean(s.enhancedPipeline) || maxQuality,
        useCustom: s.useCustomImage !== false,
        maxQuality,
        interceptNative: s.interceptNativeUploads !== false,
        sourceUrl: sanitizeSourceUrl(s.sourceUrl),
        sourceFileName: typeof s.sourceFileName === "string" ? s.sourceFileName : "",
        fit,
        flipX: Boolean(s.flipX),
        flipY: Boolean(s.flipY),
        width: clampInt(s.uploadWidth, 320, 3840, DEFAULTS.uploadWidth),
        height: clampInt(s.uploadHeight, 180, 2160, DEFAULTS.uploadHeight),
        quality: clampInt(s.jpegQuality, 10, 100, DEFAULTS.jpegQuality) / 100,
        filterEnabled: Boolean(s.filterEnabled),
        contrast: clampInt(s.filterContrast, 50, 200, DEFAULTS.filterContrast),
        refreshMs: clampInt(s.refreshIntervalSec, 30, 300, DEFAULTS.refreshIntervalSec) * 1000,
        retryMs: clampInt(s.retryIntervalSec, 3, 120, DEFAULTS.retryIntervalSec) * 1000,
        stretchThumbnails: Boolean(s.stretchThumbnails)
    };
}
