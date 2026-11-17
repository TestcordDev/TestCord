/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Pure helpers for building, editing and encoding Discord voice-message waveforms.
// A waveform is a byte array (one byte per bar, 0 = lowest, 255 = tallest) sent base64-encoded.

export const MIN_BINS = 32;
export const MAX_BINS = 256;
export const BINS_PER_SECOND = 10;
export const BIN_CHOICES = [32, 64, 100, 128, 192, 256] as const;
export const MIN_DURATION = 0.1;
export const MAX_DURATION = 86399;

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function autoBinCount(durationSeconds: number | null | undefined) {
    const d = durationSeconds && Number.isFinite(durationSeconds) ? durationSeconds : 10;
    return clamp(Math.round(d * BINS_PER_SECOND), MIN_BINS, MAX_BINS);
}

/* ------------------------------------------------------------------ */
/* Analysis of real audio                                              */
/* ------------------------------------------------------------------ */

export function mixToMono(channels: Float32Array[]): Float32Array {
    if (channels.length === 1) return channels[0];

    const out = new Float32Array(channels[0].length);
    for (const channel of channels)
        for (let i = 0; i < out.length; i++) out[i] += channel[i];

    const inv = 1 / channels.length;
    for (let i = 0; i < out.length; i++) out[i] *= inv;

    return out;
}

/** RMS level of each bin, 0..1. Expensive for long audio, so cache the result per bin count. */
export function computeRms(samples: ArrayLike<number>, binCount: number): Float32Array {
    const out = new Float32Array(binCount);
    const len = samples.length;
    if (!len) return out;

    for (let b = 0; b < binCount; b++) {
        const start = Math.floor((b * len) / binCount);
        let end = Math.floor(((b + 1) * len) / binCount);
        if (end <= start) end = Math.min(len, start + 1);

        let sum = 0;
        for (let i = start; i < end; i++) {
            const s = samples[i];
            sum += s * s;
        }
        out[b] = Math.sqrt(sum / (end - start));
    }

    return out;
}

/** Same loudness curve Discord's own clients use: quiet clips stay modest, loud clips fill the height. */
export function rmsToBins(rms: Float32Array, gain = 1): Uint8Array {
    let peak = 0;
    for (const v of rms) if (v > peak) peak = v;

    const bins = new Uint8Array(rms.length);
    if (peak <= 0) return bins;

    const easing = Math.min(1, 100 * peak ** 3);
    const ratio = 1 + (1 / peak - 1) * easing;
    for (let i = 0; i < rms.length; i++)
        bins[i] = clamp(Math.round(rms[i] * ratio * gain * 255), 0, 255);

    return bins;
}

export function computeBins(samples: ArrayLike<number>, binCount: number, gain = 1) {
    return rmsToBins(computeRms(samples, binCount), gain);
}

/* ------------------------------------------------------------------ */
/* Generated shapes                                                    */
/* ------------------------------------------------------------------ */

export interface ShapeParams {
    /** 0..1, overall height */
    amp: number;
    /** how many times the pattern repeats */
    cycles: number;
    seed: number;
}

export interface ShapeDef {
    id: string;
    label: string;
    usesCycles: boolean;
    random: boolean;
    make(n: number, p: ShapeParams): Float32Array;
}

function rng(seed: number) {
    let a = (seed * 2654435761) >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const frac = (v: number) => v - Math.floor(v);
const gauss = (x: number, mu: number, sigma: number) => {
    const d = (x - mu) / sigma;
    return Math.exp(-0.5 * d * d);
};

function fill(n: number, fn: (x: number, i: number) => number) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = clamp(fn((i + 0.5) / n, i), 0, 1);
    return out;
}

function smoothFloat(values: Float32Array, radius: number) {
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i++) {
        let sum = 0, count = 0;
        for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
            sum += values[j];
            count++;
        }
        out[i] = sum / count;
    }
    return out;
}

export const SHAPES: ShapeDef[] = [
    {
        id: "speech", label: "Speech", usesCycles: false, random: true,
        make(n, p) {
            const r = rng(p.seed);
            let env = 0.5;
            const raw = new Float32Array(n);
            for (let i = 0; i < n; i++) {
                if (r() < 0.07) env = r() < 0.3 ? 0.06 : 0.3 + 0.7 * r();
                raw[i] = clamp(env * (0.45 + 0.55 * r()), 0, 1);
            }
            return smoothFloat(raw, 1);
        }
    },
    {
        id: "ecg", label: "Heartbeat", usesCycles: true, random: false,
        make(n, p) {
            const cycles = Math.max(1, p.cycles);
            const minSigma = 0.8 / (n / cycles);
            const s = (sigma: number) => Math.max(sigma, minSigma);
            return fill(n, x => {
                const t = frac(x * cycles);
                return 0.1
                    + 0.14 * gauss(t, 0.16, s(0.03))
                    - 0.08 * gauss(t, 0.34, s(0.012))
                    + 0.98 * gauss(t, 0.4, s(0.012))
                    - 0.06 * gauss(t, 0.46, s(0.012))
                    + 0.22 * gauss(t, 0.68, s(0.05));
            });
        }
    },
    { id: "sine", label: "Sine", usesCycles: true, random: false, make: (n, p) => fill(n, x => 0.5 - 0.5 * Math.cos(2 * Math.PI * x * Math.max(1, p.cycles))) },
    { id: "saw", label: "Sawtooth", usesCycles: true, random: false, make: (n, p) => fill(n, x => frac(x * Math.max(1, p.cycles))) },
    { id: "pulse", label: "Pulse", usesCycles: true, random: false, make: (n, p) => fill(n, x => (frac(x * Math.max(1, p.cycles)) < 0.5 ? 1 : 0.12)) },
    { id: "mountain", label: "Mountain", usesCycles: false, random: false, make: n => fill(n, x => Math.sin(Math.PI * x) ** 1.6) },
    { id: "twin", label: "Twin peaks", usesCycles: false, random: false, make: n => fill(n, x => Math.abs(Math.sin(2 * Math.PI * x)) ** 0.8) },
    { id: "rampUp", label: "Ramp up", usesCycles: false, random: false, make: n => fill(n, x => x) },
    { id: "rampDown", label: "Ramp down", usesCycles: false, random: false, make: n => fill(n, x => 1 - x) },
    {
        id: "stairs", label: "Stairs", usesCycles: true, random: false,
        make: (n, p) => {
            const steps = Math.max(2, Math.round(p.cycles));
            return fill(n, x => Math.floor(x * steps) / (steps - 1));
        }
    },
    {
        id: "noise", label: "Noise", usesCycles: false, random: true,
        make(n, p) {
            const r = rng(p.seed);
            return fill(n, () => 0.1 + 0.9 * r());
        }
    },
    { id: "whisper", label: "Whisper", usesCycles: false, random: false, make: n => fill(n, () => 0.07) },
    { id: "max", label: "Maximum", usesCycles: false, random: false, make: n => fill(n, () => 1) },
];

export function generateShape(id: string, binCount: number, params: ShapeParams): Uint8Array {
    const def = SHAPES.find(s => s.id === id) ?? SHAPES[0];
    const values = def.make(binCount, params);
    const bins = new Uint8Array(binCount);
    for (let i = 0; i < binCount; i++) bins[i] = clamp(Math.round(values[i] * params.amp * 255), 0, 255);
    return bins;
}

/* ------------------------------------------------------------------ */
/* Morse                                                               */
/* ------------------------------------------------------------------ */

const MORSE: Record<string, string> = {
    A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
    K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
    U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
    0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-", 5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.",
    А: ".-", Б: "-...", В: ".--", Г: "--.", Д: "-..", Е: ".", Ё: ".", Ж: "...-", З: "--..", И: "..", Й: ".---",
    К: "-.-", Л: ".-..", М: "--", Н: "-.", О: "---", П: ".--.", Р: ".-.", С: "...", Т: "-", У: "..-",
    Ф: "..-.", Х: "....", Ц: "-.-.", Ч: "---.", Ш: "----", Щ: "--.-", Ъ: "--.--", Ы: "-.--", Ь: "-..-",
    Э: "..-..", Ю: "..--", Я: ".-.-",
    ".": ".-.-.-", ",": "--..--", "?": "..--..", "!": "-.-.--", "-": "-....-", "/": "-..-.",
};

export function textToMorse(text: string): string[][] {
    return text
        .toUpperCase()
        .split(/\s+/)
        .filter(Boolean)
        .map(word => [...word].map(ch => MORSE[ch]).filter(Boolean))
        .filter(word => word.length > 0);
}

export function morseBins(text: string, binCount: number, onValue = 255, offValue = 10) {
    const words = textToMorse(text);
    const units: boolean[] = [];

    words.forEach((word, wi) => {
        if (wi > 0) units.push(false, false, false, false, false, false, false);
        word.forEach((letter, li) => {
            if (li > 0) units.push(false, false, false);
            [...letter].forEach((symbol, si) => {
                if (si > 0) units.push(false);
                const length = symbol === "-" ? 3 : 1;
                for (let k = 0; k < length; k++) units.push(true);
            });
        });
    });

    const truncated = units.length > binCount;
    const used = truncated ? units.slice(0, binCount) : units;
    const width = used.length ? Math.max(1, Math.floor(binCount / used.length)) : 1;
    const offset = Math.max(0, Math.floor((binCount - used.length * width) / 2));

    const bins = new Uint8Array(binCount).fill(offValue);
    used.forEach((on, i) => {
        if (!on) return;
        for (let k = 0; k < width; k++) {
            const idx = offset + i * width + k;
            if (idx < binCount) bins[idx] = onValue;
        }
    });

    const code = words.map(w => w.join(" ")).join(" / ");
    return { bins, truncated, code };
}

/* ------------------------------------------------------------------ */
/* Editing tools                                                       */
/* ------------------------------------------------------------------ */

export const invertBins = (bins: Uint8Array) => bins.map(v => 255 - v);
export const reverseBins = (bins: Uint8Array) => Uint8Array.from(bins).reverse();

export function smoothBins(bins: Uint8Array, radius = 1) {
    const out = new Uint8Array(bins.length);
    for (let i = 0; i < bins.length; i++) {
        let sum = 0, count = 0;
        for (let j = Math.max(0, i - radius); j <= Math.min(bins.length - 1, i + radius); j++) {
            sum += bins[j];
            count++;
        }
        out[i] = Math.round(sum / count);
    }
    return out;
}

export function normalizeBins(bins: Uint8Array) {
    let max = 0;
    for (const v of bins) if (v > max) max = v;
    if (!max) return Uint8Array.from(bins);

    const ratio = 255 / max;
    return bins.map(v => clamp(Math.round(v * ratio), 0, 255));
}

export function jitterBins(bins: Uint8Array, amount = 0.2, seed = Date.now() & 0xFFFF) {
    const r = rng(seed);
    return bins.map(v => clamp(Math.round(v * (1 + (r() * 2 - 1) * amount)), 0, 255));
}

export function mirrorBins(bins: Uint8Array) {
    const out = Uint8Array.from(bins);
    const half = Math.ceil(bins.length / 2);
    for (let i = 0; i < half; i++) out[bins.length - 1 - i] = bins[i];
    return out;
}

export function fadeBins(bins: Uint8Array, direction: "in" | "out") {
    const n = bins.length;
    return bins.map((v, i) => Math.round(v * (direction === "in" ? (i + 1) / n : (n - i) / n)));
}

export function quantizeBins(bins: Uint8Array, levels = 6) {
    const step = 255 / Math.max(1, levels - 1);
    return bins.map(v => clamp(Math.round(Math.round(v / step) * step), 0, 255));
}

export function shiftBins(bins: Uint8Array, amount: number) {
    const n = bins.length;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[(i + amount % n + n) % n] = bins[i];
    return out;
}

export function resampleBins(bins: Uint8Array, count: number) {
    if (bins.length === count) return Uint8Array.from(bins);
    const out = new Uint8Array(count);
    if (!bins.length) return out;

    for (let i = 0; i < count; i++) {
        const pos = (i / Math.max(1, count - 1)) * (bins.length - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(bins.length - 1, lo + 1);
        out[i] = Math.round(bins[lo] + (bins[hi] - bins[lo]) * (pos - lo));
    }
    return out;
}

/** Paints a line between two points, `radius` extra bars to each side. Returns a new array. */
export function paintBins(bins: Uint8Array, fromIdx: number, fromVal: number, toIdx: number, toVal: number, radius = 0) {
    const out = Uint8Array.from(bins);
    const last = out.length - 1;
    const a = clamp(fromIdx, 0, last);
    const b = clamp(toIdx, 0, last);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);

    for (let i = lo; i <= hi; i++) {
        const t = hi === lo ? 1 : (i - a) / (b - a);
        const value = clamp(Math.round(fromVal + (toVal - fromVal) * t), 0, 255);
        for (let k = -radius; k <= radius; k++) {
            const idx = i + k;
            if (idx >= 0 && idx <= last) out[idx] = value;
        }
    }
    return out;
}

/* ------------------------------------------------------------------ */
/* Encoding & durations                                                */
/* ------------------------------------------------------------------ */

export function encodeWaveform(bins: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bins.length; i++) binary += String.fromCharCode(bins[i]);
    return btoa(binary);
}

export function decodeWaveform(encoded: string): Uint8Array {
    const binary = atob(encoded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
}

/** Accepts "83", "1:23", "1:02:03", "1.5" and "1h2m3s". Returns seconds or null. */
export function parseDuration(input: string): number | null {
    const s = input.trim().toLowerCase().replace(",", ".");
    if (!s) return null;

    let seconds: number | null = null;
    if (/^\d+(\.\d+)?$/.test(s)) {
        seconds = parseFloat(s);
    } else if (/^\d+(:\d{1,2}(\.\d+)?){1,2}$/.test(s)) {
        seconds = s.split(":").map(parseFloat).reduce((acc, part) => acc * 60 + part, 0);
    } else {
        const m = s.match(/^(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m)?\s*(?:(\d+(?:\.\d+)?)s)?$/);
        if (m && (m[1] || m[2] || m[3]))
            seconds = (parseFloat(m[1] ?? "0") * 3600) + (parseFloat(m[2] ?? "0") * 60) + parseFloat(m[3] ?? "0");
    }

    if (seconds == null || !Number.isFinite(seconds) || seconds < MIN_DURATION || seconds > MAX_DURATION) return null;
    return seconds;
}

export function formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds)) return "?:??";
    if (seconds < 1) return `${seconds.toFixed(1)}s`;

    const total = Math.round(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = s.toString().padStart(2, "0");
    return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
