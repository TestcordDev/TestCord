/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Offline audio processing on mono Float32 PCM: trimming, effects, silence detection and WAV export.
// Everything here is plain math so it runs the same in tests and in Discord.

export const SAMPLE_RATE = 48000;
export const MAX_FX_SECONDS = 300;
const MIN_SAMPLES = 2400;

export interface Effects {
    speed: number;
    gainDb: number;
    fadeIn: number;
    fadeOut: number;
    echo: number;
    normalize: boolean;
    reverse: boolean;
    robot: boolean;
    telephone: boolean;
    lofi: boolean;
    gate: boolean;
}

export const DEFAULT_EFFECTS: Effects = {
    speed: 1, gainDb: 0, fadeIn: 0, fadeOut: 0, echo: 0,
    normalize: false, reverse: false, robot: false, telephone: false, lofi: false, gate: false,
};

export const FX_PRESETS: { id: string; label: string; fx: Partial<Effects>; }[] = [
    { id: "none", label: "Original", fx: {} },
    { id: "chipmunk", label: "Chipmunk", fx: { speed: 1.4 } },
    { id: "deep", label: "Deep voice", fx: { speed: 0.78 } },
    { id: "robot", label: "Robot", fx: { robot: true, normalize: true } },
    { id: "telephone", label: "Telephone", fx: { telephone: true, normalize: true } },
    { id: "cave", label: "Cave", fx: { echo: 0.5 } },
    { id: "lofi", label: "Lo-fi", fx: { lofi: true, normalize: true } },
    { id: "clean", label: "Clean up", fx: { gate: true, normalize: true, fadeIn: 0.05, fadeOut: 0.15 } },
];

export function effectsActive(fx: Effects) {
    return fx.speed !== 1 || fx.gainDb !== 0 || fx.fadeIn > 0 || fx.fadeOut > 0 || fx.echo > 0
        || fx.normalize || fx.reverse || fx.robot || fx.telephone || fx.lofi || fx.gate;
}

export function resampleLinear(input: Float32Array, factor: number): Float32Array {
    if (factor === 1) return Float32Array.from(input);

    const length = Math.max(1, Math.floor(input.length / factor));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
        const pos = i * factor;
        const lo = Math.floor(pos);
        const hi = Math.min(input.length - 1, lo + 1);
        out[i] = input[lo] + (input[hi] - input[lo]) * (pos - lo);
    }
    return out;
}

function biquad(x: Float32Array, type: "lp" | "hp", fc: number, q: number, sr: number) {
    const w0 = 2 * Math.PI * Math.min(fc, sr / 2.2) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);

    const [b0, b1, b2] = type === "lp"
        ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2]
        : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    const a0 = 1 + alpha;
    const a1 = -2 * cos;
    const a2 = 1 - alpha;

    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
        const input = x[i];
        const y = (b0 * input + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1; x1 = input;
        y2 = y1; y1 = y;
        x[i] = y;
    }
}

function noiseGate(x: Float32Array, sr: number, thresholdDb = -45) {
    let peak = 0;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    const threshold = peak * 10 ** (thresholdDb / 20);

    const attack = 1 - Math.exp(-1 / (sr * 0.005));
    const release = 1 - Math.exp(-1 / (sr * 0.12));
    const hold = Math.exp(-1 / (sr * 0.08));

    let env = 0, gain = 0;
    for (let i = 0; i < x.length; i++) {
        env = Math.max(Math.abs(x[i]), env * hold);
        const target = env > threshold ? 1 : 0;
        gain += (target - gain) * (target > gain ? attack : release);
        x[i] *= gain;
    }
}

function softClip(x: Float32Array) {
    for (let i = 0; i < x.length; i++) {
        const v = x[i];
        const a = Math.abs(v);
        if (a > 0.9) x[i] = Math.sign(v) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
    }
}

export function trimSamples(input: Float32Array, sr: number, startSec: number, endSec: number) {
    const start = Math.max(0, Math.min(input.length - MIN_SAMPLES, Math.round(startSec * sr)));
    const end = Math.max(start + MIN_SAMPLES, Math.min(input.length, Math.round(endSec * sr)));
    return input.slice(start, Math.min(input.length, end));
}

export function processAudio(
    source: Float32Array,
    sr: number,
    trim: { start: number; end: number; } | null,
    fx: Effects
): Float32Array {
    let x: Float32Array = trim ? trimSamples(source, sr, trim.start, trim.end) : Float32Array.from(source);

    if (fx.gate) noiseGate(x, sr);
    if (fx.speed !== 1) x = resampleLinear(x, fx.speed);

    if (fx.telephone) {
        biquad(x, "hp", 300, 0.9, sr);
        biquad(x, "hp", 300, 0.9, sr);
        biquad(x, "lp", 3400, 0.9, sr);
        biquad(x, "lp", 3400, 0.9, sr);
    }

    if (fx.lofi) {
        const hold = 6;
        for (let i = 0; i < x.length; i++) {
            const held = x[i - (i % hold)];
            x[i] = Math.round(held * 48) / 48;
        }
        biquad(x, "lp", 4200, 0.7, sr);
    }

    if (fx.robot) {
        const step = 2 * Math.PI * 40 / sr;
        for (let i = 0; i < x.length; i++) x[i] *= Math.sin(i * step);
    }

    if (fx.echo > 0) {
        const delay = Math.round(0.26 * sr);
        const feedback = 0.45;
        const out = new Float32Array(x.length + delay * 5);
        const taps = new Float32Array(out.length);
        for (let i = 0; i < out.length; i++) {
            if (i >= delay) taps[i] = (i - delay < x.length ? x[i - delay] : 0) + feedback * taps[i - delay];
            out[i] = (i < x.length ? x[i] : 0) + fx.echo * taps[i];
        }
        x = out;
    }

    if (fx.reverse) x.reverse();

    if (fx.fadeIn > 0) {
        const n = Math.min(x.length, Math.round(fx.fadeIn * sr));
        for (let i = 0; i < n; i++) x[i] *= i / n;
    }
    if (fx.fadeOut > 0) {
        const n = Math.min(x.length, Math.round(fx.fadeOut * sr));
        for (let i = 0; i < n; i++) x[x.length - 1 - i] *= i / n;
    }

    if (fx.gainDb !== 0) {
        const gain = 10 ** (fx.gainDb / 20);
        for (let i = 0; i < x.length; i++) x[i] *= gain;
    }

    if (fx.normalize) {
        let peak = 0;
        for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
        if (peak > 0) {
            const ratio = 0.95 / peak;
            for (let i = 0; i < x.length; i++) x[i] *= ratio;
        }
    }

    softClip(x);
    return x;
}

/** Start and end (seconds) of the audible part, with a little breathing room. */
export function findSilenceBounds(x: Float32Array, sr: number, relativeDb = -32, padSec = 0.15) {
    const frame = Math.round(sr * 0.02);
    const frames = Math.floor(x.length / frame);
    const levels = new Float32Array(frames);
    let loudest = 0;

    for (let f = 0; f < frames; f++) {
        let sum = 0;
        for (let i = f * frame; i < (f + 1) * frame; i++) sum += x[i] * x[i];
        levels[f] = Math.sqrt(sum / frame);
        if (levels[f] > loudest) loudest = levels[f];
    }

    const duration = x.length / sr;
    const threshold = Math.max(0.002, loudest * 10 ** (relativeDb / 20));
    let first = -1, last = -1;
    for (let f = 0; f < frames; f++) {
        if (levels[f] >= threshold) {
            if (first < 0) first = f;
            last = f;
        }
    }

    if (first < 0) return { start: 0, end: duration };
    return {
        start: Math.max(0, (first * frame) / sr - padSec),
        end: Math.min(duration, ((last + 1) * frame) / sr + padSec),
    };
}

export function encodeWav(samples: Float32Array, sr = SAMPLE_RATE) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };

    write(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, samples.length * 2, true);

    for (let i = 0; i < samples.length; i++) {
        const v = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
    }

    return new Blob([buffer], { type: "audio/wav" });
}
