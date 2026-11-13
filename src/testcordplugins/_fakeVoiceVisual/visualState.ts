/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Shared helpers that make Discord's OWN UI show the fake voice state.
//
// Fake voice plugins only spoof the outgoing voice-state payload, so other
// clients see you as deafened/muted while Discord's UI still reads your real
// state from MediaEngineStore and shows no confirmation. These helpers wrap
// that store's self-state getters so every native UI surface (deafen/mute
// buttons, member-list icons, "Voice Deafened" indicators) reports the fake
// state, and emit store changes so the UI re-renders when it toggles.
//
// PONytail ceiling: modules that destructure the store at import time keep
// the original getters. Upgrade path: patch Discord's render modules instead
// of the store — much bigger diff for the same visible result.
import { MediaEngineStore, VoiceStateStore } from "@webpack/common";

export interface FakeVisualState {
    mute: boolean;
    deaf: boolean;
    video: boolean;
}

let current: FakeVisualState = { mute: false, deaf: false, video: false };
let originals: Record<string, unknown> | null = null;
let installCount = 0;

// Getter names Discord's UI reads for self mute/deafen/video. Some clients
// alias isMute===isSelfMute in the same object; each name is captured before
// ANY of them is wrapped, so aliasing can't cause a double-wrap.
const GETTERS = {
    isSelfMute: "mute",
    isMute: "mute",
    isSelfDeaf: "deaf",
    isDeaf: "deaf",
    isVideoEnabled: "video"
} as const;

function emitStoreChanges() {
    try { (MediaEngineStore as any)?.emitChange?.(); } catch { }
    try { (VoiceStateStore as any)?.emitChange?.(); } catch { }
}

export function installFakeVoiceVisual() {
    installCount++;
    if (originals || !MediaEngineStore) return;

    const captured: Record<string, unknown> = {};
    for (const prop of Object.keys(GETTERS)) {
        const fn = (MediaEngineStore as any)[prop];
        if (typeof fn === "function") captured[prop] = fn;
    }

    for (const [prop, fn] of Object.entries(captured)) {
        const kind = GETTERS[prop as keyof typeof GETTERS];
        const original = fn as (...args: any[]) => unknown;
        (MediaEngineStore as any)[prop] = function (this: unknown, ...args: any[]) {
            return current[kind] || original.apply(this, args);
        };
    }

    originals = captured;
    emitStoreChanges();
}

export function setFakeVoiceVisual(next: FakeVisualState) {
    if (!originals) return;
    if (next.mute === current.mute && next.deaf === current.deaf && next.video === current.video) return;
    current = { ...next };
    emitStoreChanges();
}

export function isRealSelfMute(): boolean {
    const raw = originals?.isSelfMute as ((this: unknown) => unknown) | undefined;
    return raw ? Boolean(raw.call(MediaEngineStore)) : Boolean(MediaEngineStore?.isSelfMute?.());
}

export function isRealSelfDeaf(): boolean {
    const raw = originals?.isSelfDeaf as ((this: unknown) => unknown) | undefined;
    return raw ? Boolean(raw.call(MediaEngineStore)) : Boolean(MediaEngineStore?.isSelfDeaf?.());
}

export function uninstallFakeVoiceVisual() {
    installCount = Math.max(0, installCount - 1);
    if (installCount > 0 || !originals) return;

    for (const [prop, fn] of Object.entries(originals)) {
        try { (MediaEngineStore as any)[prop] = fn; } catch { }
    }
    originals = null;
    current = { mute: false, deaf: false, video: false };
    emitStoreChanges();
}
