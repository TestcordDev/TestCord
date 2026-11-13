/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { channelLabel, getCurrent, logger, subscribe } from "./core";
import { settings } from "./settings";

let unsubscribe: (() => void) | undefined;
let lastKey: string | undefined;

const ACTIONS = ["play", "pause", "stop", "seekbackward", "seekforward", "seekto"] as const;

function setHandler(action: (typeof ACTIONS)[number], handler: MediaSessionActionHandler | null) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
}

function skip(delta: number) {
    const source = getCurrent();
    if (!source) return;
    const { position, duration } = source.read();
    const target = position + delta;
    source.seek(Math.max(0, duration > 0 ? Math.min(target, duration) : target));
}

function update() {
    if (!settings.store.mediaSession) return;
    try {
        const ms = navigator.mediaSession;
        const source = getCurrent();
        if (!source) {
            lastKey = undefined;
            ms.metadata = null;
            ms.playbackState = "none";
            return;
        }

        const state = source.read();
        if (lastKey !== source.key) {
            lastKey = source.key;
            ms.metadata = new MediaMetadata({ title: source.title, artist: channelLabel(source.channelId), album: "Discord" });
        }
        ms.playbackState = state.paused ? "paused" : "playing";
        if (state.duration > 0 && Number.isFinite(state.duration)) {
            ms.setPositionState({
                duration: state.duration,
                position: Math.max(0, Math.min(state.position, state.duration)),
                playbackRate: state.speed || 1
            });
        }
    } catch (e) {
        logger.debug("media session update failed", e);
    }
}

export function startMediaSession() {
    if (!("mediaSession" in navigator)) return;

    setHandler("play", () => { const s = getCurrent(); if (s?.read().paused) s.toggle(); });
    setHandler("pause", () => { const s = getCurrent(); if (s && !s.read().paused) s.toggle(); });
    setHandler("stop", () => getCurrent()?.stop());
    setHandler("seekbackward", d => skip(-(d.seekOffset ?? settings.store.skipSeconds)));
    setHandler("seekforward", d => skip(d.seekOffset ?? settings.store.skipSeconds));
    setHandler("seekto", d => { if (d.seekTime != null) getCurrent()?.seek(d.seekTime); });
    unsubscribe = subscribe(update);
}

export function stopMediaSession() {
    unsubscribe?.();
    unsubscribe = undefined;
    lastKey = undefined;
    if (!("mediaSession" in navigator)) return;
    ACTIONS.forEach(a => setHandler(a, null));
    try { navigator.mediaSession.metadata = null; } catch { /* ignore */ }
}
