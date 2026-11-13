/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mixToMono } from "./waveform";

// Decoding a long file into raw PCM can eat gigabytes of RAM and take the whole renderer down,
// so analysis is skipped above these limits and the user gets shapes + a manual duration instead.
export const MAX_ANALYZE_SECONDS = 780;
export const MAX_ANALYZE_BYTES = 24 * 1024 * 1024;

export type Analysis =
    | { status: "idle"; }
    | { status: "loading"; }
    | { status: "ready"; buffer: AudioBuffer; mono: Float32Array; duration: number; }
    | { status: "skipped"; duration: number | null; reason: string; }
    | { status: "error"; message: string; duration: number | null; };

/** Reads the length from file metadata without decoding the audio. */
export function probeDuration(blob: Blob, timeoutMs = 4000): Promise<number | null> {
    return new Promise(resolve => {
        const url = URL.createObjectURL(blob);
        const audio = document.createElement("audio");
        audio.preload = "metadata";

        let done = false;
        const finish = (value: number | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            audio.removeAttribute("src");
            audio.load();
            URL.revokeObjectURL(url);
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);

        audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
        audio.onerror = () => finish(null);
        audio.src = url;
    });
}

/** Decodes with an OfflineAudioContext, which never opens an audio device and can't leak. */
export async function decodeAudio(blob: Blob): Promise<AudioBuffer> {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    return ctx.decodeAudioData(await blob.arrayBuffer());
}

export async function analyzeBlob(blob: Blob): Promise<Analysis> {
    const probed = await probeDuration(blob);

    if (probed != null && probed > MAX_ANALYZE_SECONDS)
        return { status: "skipped", duration: probed, reason: "This audio is too long to analyze safely." };
    if (probed == null && blob.size > MAX_ANALYZE_BYTES)
        return { status: "skipped", duration: null, reason: "This file is too large to analyze safely." };

    try {
        const buffer = await decodeAudio(blob);
        const channels: Float32Array[] = [];
        for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));

        return { status: "ready", buffer, mono: mixToMono(channels), duration: buffer.duration };
    } catch (e) {
        return {
            status: "error",
            message: e instanceof Error ? e.message : "This audio format can't be decoded.",
            duration: probed
        };
    }
}
