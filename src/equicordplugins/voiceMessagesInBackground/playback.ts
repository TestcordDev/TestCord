/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { type AudioPlayerInterface, createAudioPlayer } from "@api/AudioPlayer";
import { FluxDispatcher, SelectedChannelStore, useEffect, useRef } from "@webpack/common";
import type { Dispatch, SetStateAction } from "react";

import { claim, emit, EMPTY_STATE, logger, type PlaybackSource, release } from "./core";
import { shouldSyncPlayback } from "./playbackGate";
import { settings } from "./settings";

type NativePlayingState = [boolean, Dispatch<SetStateAction<boolean>>];

interface ActivePlayback {
    attached: boolean;
    cacheKey?: string;
    channelId?: string;
    duration: number;
    paused: boolean;
    player: AudioPlayerInterface;
    position: number;
    setNativePlaying?: Dispatch<SetStateAction<boolean>>;
    setNativePosition?: Dispatch<SetStateAction<number>>;
    speed: number;
    src: string;
    updatedAt: number;
}

let active: ActivePlayback | undefined;
let lastCacheSync = 0;
let voicePlaybackSpeed = 1;
let syncTimer: ReturnType<typeof setInterval> | undefined;

const NATIVE_END_TOLERANCE = 0.05;

/** Used by the generic media engine so it doesn't double-track voice messages. */
export const isVoiceSrc = (src: string) => !!active && active.src === src;

function guard<T>(fn: () => T): T | undefined {
    try { return fn(); } catch (e) { logger.error(e); }
}

function playSafe(player: AudioPlayerInterface) {
    guard(() => {
        const result: any = player.play();
        result?.catch?.(() => { });
    });
}

function playbackPosition(current: ActivePlayback) {
    if (current.paused) return current.position;

    const position = current.position + (Date.now() - current.updatedAt) / 1000 * current.speed;
    return current.duration > 0 ? Math.min(position, current.duration) : position;
}

function updatePosition(current: ActivePlayback, position: number) {
    current.position = Math.max(0, position);
    current.updatedAt = Date.now();
}

/** Must NEVER be called while rendering: it dispatches Flux events. */
function syncPlaybackCache(current: ActivePlayback, force = false) {
    if (!current.cacheKey || current.duration <= 0) return;

    const now = Date.now();
    if (!force && now - lastCacheSync < 1000) return;
    lastCacheSync = now;
    FluxDispatcher.dispatch({
        type: "MEDIA_PLAYBACK_POSITION_UPDATE",
        cacheKey: current.cacheKey,
        position: playbackPosition(current),
        duration: current.duration
    });
}

function updateSyncTimer() {
    const shouldRun = shouldSyncPlayback(active, document.visibilityState === "hidden");
    if (shouldRun) {
        syncTimer ??= setInterval(() => {
            if (active && shouldSyncPlayback(active, document.visibilityState === "hidden")) {
                syncPlaybackCache(active);
            }
        }, 1000);
    } else if (syncTimer) {
        clearInterval(syncTimer);
        syncTimer = undefined;
    }
}

export function startPlaybackTracking() {
    document.addEventListener("visibilitychange", updateSyncTimer);
}

export function stopPlaybackTracking() {
    document.removeEventListener("visibilitychange", updateSyncTimer);
    if (syncTimer) {
        clearInterval(syncTimer);
        syncTimer = undefined;
    }
}

export function stopPlayback() {
    const current = active;
    if (!current) return;

    active = undefined;
    updateSyncTimer();

    guard(() => current.setNativePlaying?.(false));
    guard(() => current.setNativePosition?.(0));
    guard(() => current.player.delete());
    if (current.cacheKey) {
        guard(() => FluxDispatcher.dispatch({
            type: "MEDIA_PLAYBACK_POSITION_UPDATE",
            cacheKey: current.cacheKey,
            position: 0,
            duration: Math.max(current.duration, 1)
        }));
    }
    release(voiceSource);
}

function createBackgroundPlayback(src: string, cacheKey: string | undefined, position: number) {
    stopPlayback();

    const player = createAudioPlayer(src, {
        persistent: true,
        preload: true,
        speed: voicePlaybackSpeed,
        onEnded: () => {
            if (active?.player === player) stopPlayback();
        },
        onError: () => {
            if (active?.player === player) stopPlayback();
        }
    });
    const current: ActivePlayback = active = {
        attached: true,
        cacheKey,
        channelId: SelectedChannelStore.getChannelId(),
        duration: 0,
        paused: false,
        player,
        position,
        speed: voicePlaybackSpeed,
        src,
        updatedAt: Date.now()
    };
    guard(() => player.mute());
    guard(() => player.seek(position));

    const { duration } = player;
    if (duration) {
        void duration.then(value => {
            if (active !== current || !Number.isFinite(value)) return;

            current.duration = value;
            if (current.paused && value > 0 && current.position >= value - NATIVE_END_TOLERANCE) stopPlayback();
            else emit();
        }).catch(() => {
            if (active === current) stopPlayback();
        });
    }

    lastCacheSync = 0;
    updateSyncTimer();

    claim(voiceSource);
    return current;
}

function playFromNative(
    src: string,
    cacheKey: string | undefined,
    position: number,
    setNativePlaying: Dispatch<SetStateAction<boolean>>,
    setNativePosition: Dispatch<SetStateAction<number>>
) {
    if (!settings.store.voiceMessages) return;

    const current = active?.src === src
        ? active
        : createBackgroundPlayback(src, cacheKey, position);

    current.attached = true;
    current.cacheKey = cacheKey;
    current.paused = false;
    current.setNativePlaying = setNativePlaying;
    current.setNativePosition = setNativePosition;
    updatePosition(current, position);
    updateSyncTimer();
    guard(() => current.player.mute());
    guard(() => current.player.pause());
    syncPlaybackCache(current, true);
    emit();
}

function pauseFromNative(src: string, position: number) {
    const current = active;
    if (!current || current.src !== src || !current.attached) return;

    const latestPosition = Math.max(position, playbackPosition(current));
    if (current.duration > 0 && latestPosition >= current.duration - NATIVE_END_TOLERANCE) {
        stopPlayback();
        return;
    }

    updatePosition(current, latestPosition);
    current.paused = true;
    updateSyncTimer();
    guard(() => current.player.pause());
    syncPlaybackCache(current, true);
    emit();
}

/** Injected into Discord's voice message component by the patch in index.tsx. */
export function useBackgroundPlayback(
    nativeState: NativePlayingState,
    nativePosition: number,
    src: string,
    cacheKey: string | undefined,
    setNativePosition: Dispatch<SetStateAction<number>>
) {
    const [nativePlaying, setNativePlaying] = nativeState;
    const nativePlayingRef = useRef(nativePlaying);
    const nativePositionRef = useRef(nativePosition);
    nativePlayingRef.current = nativePlaying;
    nativePositionRef.current = nativePosition;

    // attach on mount / detach on unmount
    useEffect(() => {
        guard(() => {
            const current = active;
            if (current?.src === src && !current.attached) {
                const position = playbackPosition(current);
                const playing = !current.paused;
                updatePosition(current, position);
                current.attached = true;
                current.setNativePlaying = setNativePlaying;
                current.setNativePosition = setNativePosition;
                updateSyncTimer();
                current.player.mute();
                current.player.pause();
                current.player.seek(position);
                nativePlayingRef.current = playing;
                nativePositionRef.current = position;
                setNativePosition(position);
                setNativePlaying(playing);
                syncPlaybackCache(current, true);
                emit();
            }
        });

        return () => {
            guard(() => {
                const current = active;
                if (!current || current.src !== src || current.setNativePlaying !== setNativePlaying) return;

                updatePosition(current, nativePositionRef.current);
                current.attached = false;
                current.paused = !nativePlayingRef.current;
                current.setNativePlaying = undefined;
                current.setNativePosition = undefined;
                updateSyncTimer();
                current.player.seek(current.position);
                current.player.unmute();
                if (current.paused) current.player.pause();
                else playSafe(current.player);
                syncPlaybackCache(current, true);
                emit();
            });
        };
    }, [setNativePlaying, setNativePosition, src]);

    // native play/pause -> background player
    useEffect(() => {
        guard(() => {
            if (nativePlayingRef.current) playFromNative(src, cacheKey, nativePositionRef.current, setNativePlaying, setNativePosition);
            else pauseFromNative(src, nativePositionRef.current);
        });
    }, [cacheKey, nativePlaying, setNativePlaying, setNativePosition, src]);

    // native position -> background player (throttled cache sync)
    useEffect(() => {
        guard(() => {
            const current = active;
            if (!current || current.src !== src || current.setNativePosition !== setNativePosition) return;

            updatePosition(current, nativePositionRef.current);
            syncPlaybackCache(current);
        });
    }, [nativePosition, setNativePosition, src]);

    return nativeState;
}

export function togglePlayback() {
    const current = active;
    if (!current) return;

    if (current.attached && current.setNativePlaying) {
        current.setNativePlaying(current.paused);
        return;
    }

    updatePosition(current, playbackPosition(current));
    current.paused = !current.paused;
    updateSyncTimer();
    if (current.paused) guard(() => current.player.pause());
    else playSafe(current.player);
    syncPlaybackCache(current, true);
    emit();
}

export function seekPlayback(position: number) {
    const current = active;
    if (!current || !Number.isFinite(position)) return;

    const target = Math.max(0, Math.min(position, current.duration || position));
    updatePosition(current, target);
    guard(() => current.player.seek(target));
    current.setNativePosition?.(target);
    syncPlaybackCache(current, true);
    emit();
}

export function setPlaybackSpeed(speed: number) {
    const current = active;
    if (!current) return;

    updatePosition(current, playbackPosition(current));
    current.speed = speed;
    voicePlaybackSpeed = speed;
    guard(() => { current.player.speed = speed; });
    FluxDispatcher.dispatch({
        type: "MEDIA_PLAYBACK_RATE_UPDATE",
        playbackType: "voice_message",
        rate: speed
    });
    emit();
}

export function handlePlaybackRateUpdate(speed: number) {
    voicePlaybackSpeed = speed;
    const current = active;
    if (!current || current.speed === speed) return;

    updatePosition(current, playbackPosition(current));
    current.speed = speed;
    guard(() => { current.player.speed = speed; });
    emit();
}

const voiceSource: PlaybackSource = {
    kind: "voice",
    get key() { return active?.src ?? "voice"; },
    title: "Voice message",
    get channelId() { return active?.channelId; },
    canVolume: false,
    isVisible(selectedChannelId) {
        const current = active;
        if (!current || !settings.store.voiceMessages) return false;
        // detached (e.g. message scrolled out of view) must be visible even in the same channel
        return !current.attached || current.channelId !== selectedChannelId || settings.store.showInOriginChannel;
    },
    read() {
        const current = active;
        if (!current) return EMPTY_STATE;
        return { position: playbackPosition(current), duration: current.duration, paused: current.paused, speed: current.speed, volume: 1, muted: false };
    },
    toggle: togglePlayback,
    seek: seekPlayback,
    setSpeed: setPlaybackSpeed,
    setVolume() { },
    toggleMute() { },
    stop: stopPlayback
};
