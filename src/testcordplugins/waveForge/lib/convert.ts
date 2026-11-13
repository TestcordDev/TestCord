/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { buildOgg, getOpusSampleCount, makeOpusHead, OpusPacket } from "./ogg";

// Converts any decodable audio into OggOpus with WebCodecs, faster than real time,
// so mp3/wav/m4a files become proper voice messages that also play on iOS.

const SAMPLE_RATE = 48000;
const CHUNK_FRAMES = 4800;
const PRE_SKIP = 312;

const globals = globalThis as any;

export async function canConvertToOpus() {
    try {
        if (!globals.AudioEncoder || !globals.AudioData) return false;
        const res = await globals.AudioEncoder.isConfigSupported({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: 96000 });
        return !!res?.supported;
    } catch {
        return false;
    }
}

function resampleLinear(input: Float32Array, from: number, to: number) {
    if (from === to) return input;
    const length = Math.max(1, Math.round(input.length * to / from));
    const out = new Float32Array(length);
    const step = (input.length - 1) / Math.max(1, length - 1);
    for (let i = 0; i < length; i++) {
        const pos = i * step;
        const lo = Math.floor(pos);
        const hi = Math.min(input.length - 1, lo + 1);
        out[i] = input[lo] + (input[hi] - input[lo]) * (pos - lo);
    }
    return out;
}

export async function encodeOggOpus(mono: Float32Array, sourceSampleRate: number, bitrate = 96000, onProgress?: (fraction: number) => void) {
    if (!(await canConvertToOpus())) throw new Error("This Discord build can't encode Opus (WebCodecs missing)");

    const samples = resampleLinear(mono, sourceSampleRate, SAMPLE_RATE);
    const packets: OpusPacket[] = [];
    let failure: unknown;

    const encoder = new globals.AudioEncoder({
        output: (chunk: any) => {
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            if (data.length) packets.push({ data, samples: getOpusSampleCount(data) });
        },
        error: (e: unknown) => { failure = e; }
    });

    try {
        encoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate });

        for (let offset = 0; offset < samples.length; offset += CHUNK_FRAMES) {
            if (failure) throw failure;

            // keep memory flat: don't queue more than a few chunks ahead of the encoder
            while (encoder.encodeQueueSize > 8) {
                await new Promise(resolve => setTimeout(resolve, 4));
                if (failure) throw failure;
            }

            const slice = samples.slice(offset, offset + CHUNK_FRAMES);
            const data = new globals.AudioData({
                format: "f32",
                sampleRate: SAMPLE_RATE,
                numberOfFrames: slice.length,
                numberOfChannels: 1,
                timestamp: Math.round(offset / SAMPLE_RATE * 1e6),
                data: slice
            });
            encoder.encode(data);
            data.close();

            onProgress?.(Math.min(1, (offset + CHUNK_FRAMES) / samples.length));
        }

        await encoder.flush();
        if (failure) throw failure;
    } finally {
        try { encoder.close(); } catch { /* already closed */ }
    }

    return buildOgg(makeOpusHead(1, PRE_SKIP, SAMPLE_RATE), packets);
}
