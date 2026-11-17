/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { classNameFactory } from "@utils/css";
import { OptionType } from "@utils/types";
import { ComponentType } from "react";

export const cl = classNameFactory("vc-wf-");

/** DataStore key that is set while the native recorder runs. If it's still there on startup, Discord died mid-recording. */
export const NATIVE_GUARD_KEY = "WaveForge_nativeRecording";

/** Discord's own voice message player, captured by the patch in index.tsx. */
export const previewHolder: { Component: ComponentType<{ src: string; waveform: string; durationSecs?: number; }> | null; } = { Component: null };

export const settings = definePluginSettings({
    engine: {
        type: OptionType.SELECT,
        description: "Recording engine",
        options: [
            { label: "Browser (recommended)", value: "browser", default: true },
            { label: "Auto (browser first, native as fallback)", value: "auto" },
            { label: "Native (Discord's own recorder)", value: "native" },
        ],
    },
    hideNativeRecorder: {
        type: OptionType.BOOLEAN,
        description: "Hide Discord's built-in \"Record Voice Message\" button (its recorder can crash Discord)",
        default: true,
    },
    noiseSuppression: {
        type: OptionType.BOOLEAN,
        description: "Noise Suppression",
        default: true,
    },
    echoCancellation: {
        type: OptionType.BOOLEAN,
        description: "Echo Cancellation",
        default: true,
    },
    autoConvert: {
        type: OptionType.BOOLEAN,
        description: "Convert uploaded audio to OggOpus automatically (needed for iOS)",
        default: true,
    },
    convertBitrate: {
        type: OptionType.SELECT,
        description: "Bitrate used when converting",
        options: [
            { label: "64 kbps", value: 64 },
            { label: "96 kbps", value: 96, default: true },
            { label: "128 kbps", value: 128 },
        ],
    },
    maxRecordingMinutes: {
        type: OptionType.NUMBER,
        description: "Stop recording automatically after this many minutes (1-20)",
        default: 10,
    },
    defaultBins: {
        type: OptionType.SELECT,
        description: "Number of waveform bars",
        options: [
            { label: "Auto (by length)", value: 0, default: true },
            { label: "64", value: 64 },
            { label: "100", value: 100 },
            { label: "128", value: 128 },
            { label: "256", value: 256 },
        ],
    },
});
