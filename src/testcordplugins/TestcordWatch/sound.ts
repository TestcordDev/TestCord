/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

let ctx: any = null;
let gestureHooked = false;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function resumeOnGesture() {
    if (gestureHooked || typeof document === "undefined") return;
    gestureHooked = true;
    const handler = () => {
        document.removeEventListener("pointerdown", handler, true);
        document.removeEventListener("keydown", handler, true);
        gestureHooked = false;
        try { void ctx?.resume?.(); } catch { /* ignore */ }
    };
    document.addEventListener("pointerdown", handler, true);
    document.addEventListener("keydown", handler, true);
}

function tone(freq: number, start: number, dur: number, volume: number) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume * 0.35), start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
        try { osc.disconnect(); gain.disconnect(); } catch { /* ignore */ }
    };
    osc.start(start);
    osc.stop(start + dur + 0.03);
}

/** @param volumePercent 0..100. Returns false when nothing could be scheduled. */
export function playAlertSound(volumePercent: number): boolean {
    const volume = clamp(Number(volumePercent) / 100, 0, 1);
    if (!(volume > 0)) return false;
    try {
        const AC = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
        if (!AC) return false;
        if (!ctx || ctx.state === "closed") ctx = new AC();

        if (ctx.state !== "running") {
            Promise.resolve(ctx.resume?.())
                .then(() => { if (ctx && ctx.state !== "running") resumeOnGesture(); })
                .catch(() => resumeOnGesture());
        }

        const t0 = ctx.currentTime + 0.02;
        tone(880, t0, 0.14, volume);
        tone(1318.5, t0 + 0.17, 0.22, volume);
        return true;
    } catch (e) {
        console.error("[TestcordWatch] sound failed", e);
        return false;
    }
}

export function disposeSound() {
    try { void ctx?.close?.(); } catch { /* ignore */ }
    ctx = null;
}
