/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Generic engine for audio attachments (mp3, wav, ogg, flac, m4a, ...).
 *
 * It doesn't patch Discord internals. It watches `play` events (capture phase) on <audio>/<video>
 * elements in the page. When Discord unmounts such an element (channel switch / virtualized scroll),
 * the browser pauses it per spec; we notice that pause on a detached element and resume it.
 */

import { SelectedChannelStore } from "@webpack/common";

import { claim, emit, EMPTY_STATE, type PlaybackSource, release } from "./core";
import { isVoiceSrc } from "./playback";
import { settings } from "./settings";

const EVENTS = ["play", "pause", "ended", "error", "emptied", "ratechange", "volumechange", "durationchange", "loadedmetadata", "seeked"];

let el: HTMLMediaElement | undefined;
let abort: AbortController | undefined;
let meta = { title: "Audio", channelId: undefined as string | undefined, messageId: undefined as string | undefined };
let pausedByUs = false;
let resumeAttempts: number[] = [];
let installed = false;

const noop = () => { };

function fileName(src: string) {
    try {
        const name = decodeURIComponent(new URL(src).pathname.split("/").pop() || "");
        return name || "Audio";
    } catch {
        return "Audio";
    }
}

function deriveMeta(target: HTMLMediaElement) {
    const holder = target.closest<HTMLElement>('[id^="chat-messages-"]');
    let channelId = SelectedChannelStore.getChannelId() as string | undefined;
    let messageId: string | undefined;

    const pair = holder?.id.match(/(\d{15,})-(\d{15,})$/);
    if (pair) {
        channelId = pair[1];
        messageId = pair[2];
    } else {
        messageId = holder?.id.match(/(\d{15,})$/)?.[1];
    }
    return { title: fileName(target.currentSrc), channelId, messageId };
}

function drop(pause: boolean) {
    const target = el;
    if (!target) return;

    el = undefined;
    abort?.abort();
    abort = undefined;
    resumeAttempts = [];
    pausedByUs = false;
    if (pause) { try { target.pause(); } catch { /* ignore */ } }
    release(mediaSource);
}

/** The browser paused a detached element (spec behaviour on removal). Bring it back, with a loop guard. */
function resume() {
    const target = el;
    if (!target) return;

    const now = Date.now();
    resumeAttempts = resumeAttempts.filter(t => now - t < 3000);
    if (resumeAttempts.push(now) > 3) {
        drop(false);
        return;
    }
    target.play().catch(() => { if (el === target) drop(false); });
}

function onElementEvent(e: Event) {
    const target = el;
    if (!target || e.target !== target) return;

    switch (e.type) {
        case "play":
            pausedByUs = false;
            break;
        case "pause":
            if (!target.isConnected && !target.ended && !pausedByUs) resume();
            break;
        case "ended":
            drop(false);
            return;
        case "error":
        case "emptied":
            if (!target.isConnected) {
                drop(false);
                return;
            }
            break;
    }
    emit();
}

function track(target: HTMLMediaElement) {
    if (el === target) return;
    if (el) drop(!el.isConnected);

    el = target;
    pausedByUs = false;
    resumeAttempts = [];
    meta = deriveMeta(target);
    abort = new AbortController();
    for (const type of EVENTS) target.addEventListener(type, onElementEvent, { signal: abort.signal });
    claim(mediaSource);
}

function onPlay(e: Event) {
    const { target } = e;
    if (!(target instanceof HTMLMediaElement) || target === el) return;
    if (!settings.store.audioFiles) return;
    if (target instanceof HTMLVideoElement && (!settings.store.videoFiles || target.muted || target.loop)) return;
    // ignore detached elements (sound effects), live streams / calls (srcObject) and non-http sources
    if (!target.isConnected || target.srcObject || !/^(https?|blob):/.test(target.currentSrc)) return;
    if (isVoiceSrc(target.currentSrc)) return;

    track(target);
}

export function installMediaEngine() {
    if (installed) return;
    installed = true;
    document.addEventListener("play", onPlay, true);
}

export function uninstallMediaEngine() {
    if (!installed) return;
    installed = false;
    document.removeEventListener("play", onPlay, true);
    drop(true);
}

export function stopMedia() {
    drop(true);
}

const mediaSource: PlaybackSource = {
    kind: "media",
    get key() { return el?.currentSrc || "media"; },
    get title() { return meta.title; },
    get channelId() { return meta.channelId; },
    get messageId() { return meta.messageId; },
    canVolume: true,
    isVisible() {
        return !!el && (!el.isConnected || settings.store.showInOriginChannel);
    },
    read() {
        const target = el;
        if (!target) return EMPTY_STATE;
        return {
            position: target.currentTime || 0,
            duration: Number.isFinite(target.duration) ? target.duration : 0,
            paused: target.paused,
            speed: target.playbackRate,
            volume: target.volume,
            muted: target.muted
        };
    },
    toggle() {
        const target = el;
        if (!target) return;
        if (target.paused) {
            pausedByUs = false;
            target.play().catch(noop);
        } else {
            pausedByUs = true;
            target.pause();
        }
    },
    seek(position) {
        const target = el;
        if (!target || !Number.isFinite(position)) return;
        const max = Number.isFinite(target.duration) ? target.duration : position;
        target.currentTime = Math.max(0, Math.min(position, max));
    },
    setSpeed(speed) {
        if (el) el.playbackRate = speed;
    },
    setVolume(volume) {
        if (!el) return;
        el.volume = Math.max(0, Math.min(1, volume));
        if (volume > 0) el.muted = false;
    },
    toggleMute() {
        if (el) el.muted = !el.muted;
    },
    stop() {
        drop(true);
    }
};
