/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { del, set } from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { PluginNative } from "@utils/types";
import { MediaEngineStore, useEffect, useRef, useState } from "@webpack/common";

import { NATIVE_GUARD_KEY, settings } from "../shared";
import { webmToOgg } from "./ogg";

const logger = new Logger("WaveForge");
const OGG_OPUS = "audio/ogg; codecs=opus";
const LEVEL_HISTORY = 240;
const NATIVE_START_TIMEOUT = 8000;

export type RecorderEngine = "browser" | "native";
export type RecorderState = "idle" | "starting" | "recording" | "paused" | "processing";

export interface RecorderOptions {
    engine: "browser" | "native" | "auto";
    maxSeconds: number;
    onAudio(blob: Blob): void;
    onError(message: string): void;
}

interface Session {
    engine: RecorderEngine;
    cancelled: boolean;
    startedAt: number;
    accumulatedMs: number;
    pausedAt: number | null;
    recorder?: MediaRecorder;
    stream?: MediaStream;
    audioContext?: AudioContext;
    chunks: Blob[];
    timers: ReturnType<typeof setInterval>[];
    startTimeout?: ReturnType<typeof setTimeout>;
    stopPromise?: Promise<void>;
}

function getNative() {
    const helpers = (globalThis as any).VencordNative?.pluginHelpers?.WaveForge;
    return helpers as PluginNative<typeof import("../native")> | undefined;
}

function engineOrder(pref: RecorderOptions["engine"]): RecorderEngine[] {
    if (!IS_DISCORD_DESKTOP) return ["browser"];
    if (pref === "native") return ["native"];
    if (pref === "auto") return ["browser", "native"];
    return ["browser"];
}

function friendlyError(e: unknown): string {
    if (e instanceof DOMException) {
        if (e.name === "NotAllowedError" || e.name === "SecurityError")
            return "Microphone access was denied. Allow it for Discord, or switch the recording engine to Auto or Native in the plugin settings.";
        if (e.name === "NotFoundError") return "No microphone was found. Check your input device in Discord's voice settings.";
        if (e.name === "NotReadableError") return "The microphone is busy or unavailable. Close other apps that use it and try again.";
    }
    return e instanceof Error ? e.message : "Recording failed.";
}

export function useVoiceRecorder(options: RecorderOptions) {
    const [state, setState] = useState<RecorderState>("idle");
    const [elapsed, setElapsed] = useState(0);
    const levels = useRef<number[]>([]);
    const session = useRef<Session | null>(null);
    const optionsRef = useRef(options);
    const mounted = useRef(true);
    // timers and native callbacks outlive the render they were created in, so they read the state from a ref
    const stateRef = useRef<RecorderState>("idle");
    optionsRef.current = options;

    const safeSetState = (s: RecorderState) => {
        stateRef.current = s;
        if (mounted.current) setState(s);
    };
    const activeMs = (s: Session) => s.accumulatedMs + (s.pausedAt == null ? performance.now() - s.startedAt : 0);

    function clearTimers(s: Session) {
        s.timers.forEach(clearInterval);
        s.timers = [];
        clearTimeout(s.startTimeout);
        s.startTimeout = undefined;
    }

    function releaseMedia(s: Session) {
        s.stream?.getTracks().forEach(track => track.stop());
        s.audioContext?.close().catch(() => { });
        s.stream = undefined;
        s.audioContext = undefined;
    }

    async function clearGuard() {
        try { await del(NATIVE_GUARD_KEY); } catch { /* ignore */ }
    }

    function discardNative(s: Session): Promise<void> {
        if (s.stopPromise) return s.stopPromise;
        const native = getNative();
        const voice = DiscordNative.nativeModules.requireModule("discord_voice");
        const promise = new Promise<void>((resolve, reject) => {
            try {
                voice.stopLocalAudioRecording(async (filePath: string) => {
                    try {
                        if (filePath && native) await native.readRecording(filePath);
                        await clearGuard();
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                });
            } catch (error) {
                reject(error);
            }
        });
        s.stopPromise = promise;
        void promise.catch(error => logger.error("Failed to discard native recording", error)).finally(() => {
            s.stopPromise = undefined;
        });
        return promise;
    }

    function startTimers(s: Session) {
        s.timers.push(setInterval(() => {
            const ms = activeMs(s);
            if (mounted.current) setElapsed(Math.floor(ms / 1000));
            if (ms / 1000 >= optionsRef.current.maxSeconds && s.pausedAt == null) stop();
        }, 200));
    }

    async function startBrowser(s: Session) {
        const { echoCancellation, noiseSuppression } = settings.store;
        let deviceId: string | undefined;
        try { deviceId = MediaEngineStore.getInputDeviceId(); } catch { /* use default */ }

        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation,
                noiseSuppression,
                ...(deviceId && deviceId !== "default" ? { deviceId: { ideal: deviceId } } : {})
            }
        });

        // the permission prompt can resolve after the modal has been closed
        if (s.cancelled) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }
        s.stream = stream;

        const mimeType = [OGG_OPUS, "audio/webm; codecs=opus", "audio/webm"].find(t => MediaRecorder.isTypeSupported(t));
        if (!mimeType) throw new Error("This browser can't record audio.");

        const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 96000 });
        s.recorder = recorder;

        recorder.addEventListener("dataavailable", e => { if (e.data.size) s.chunks.push(e.data); });
        recorder.addEventListener("stop", async () => {
            clearTimers(s);
            releaseMedia(s);
            if (s.cancelled) return;

            try {
                const blob = new Blob(s.chunks, { type: recorder.mimeType });
                let result = blob;
                if (blob.type.startsWith("audio/webm")) {
                    try {
                        result = webmToOgg(await blob.arrayBuffer());
                    } catch (e) {
                        // the converter in the modal can still re-encode it, so keep the WebM
                        logger.error("Failed to remux WebM to Ogg, keeping WebM", e);
                    }
                }
                if (!result.size) throw new Error("The recording is empty.");
                optionsRef.current.onAudio(result);
            } catch (e) {
                logger.error("Failed to finish recording", e);
                optionsRef.current.onError(friendlyError(e));
            } finally {
                session.current = null;
                safeSetState("idle");
            }
        }, { once: true });

        // live level meter
        try {
            const ctx = new AudioContext();
            s.audioContext = ctx;
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 1024;
            ctx.createMediaStreamSource(stream).connect(analyser);

            const buffer = new Float32Array(analyser.fftSize);
            s.timers.push(setInterval(() => {
                if (s.pausedAt != null) return;
                analyser.getFloatTimeDomainData(buffer);
                let sum = 0;
                for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
                levels.current.push(Math.min(1, Math.sqrt(sum / buffer.length) * 5));
                if (levels.current.length > LEVEL_HISTORY) levels.current.splice(0, levels.current.length - LEVEL_HISTORY);
            }, 60));
        } catch (e) {
            logger.warn("Level meter unavailable", e);
        }

        recorder.start(1000);
    }

    async function startNative(s: Session) {
        const native = getNative();
        const voice = DiscordNative.nativeModules.requireModule("discord_voice");
        if (!native || !voice?.startLocalAudioRecording) throw new Error("Native recording isn't available in this Discord build.");

        // If the native recorder takes the whole client down, this flag survives and the plugin
        // switches itself to the browser engine on the next launch.
        await set(NATIVE_GUARD_KEY, Date.now());
        if (s.cancelled || !mounted.current) return;

        await new Promise<void>((resolve, reject) => {
            s.startTimeout = setTimeout(() => {
                s.cancelled = true;
                void discardNative(s).catch(() => undefined);
                reject(new Error("Native recorder didn't respond."));
            }, NATIVE_START_TIMEOUT);
            voice.startLocalAudioRecording({
                echoCancellation: settings.store.echoCancellation,
                noiseCancellation: settings.store.noiseSuppression,
                deviceId: MediaEngineStore.getInputDeviceId(),
            }, (success: boolean) => {
                clearTimeout(s.startTimeout);
                s.startTimeout = undefined;
                if (success && (s.cancelled || !mounted.current || session.current !== s)) {
                    void discardNative(s).catch(() => undefined);
                    resolve();
                } else if (success) {
                    resolve();
                } else {
                    void clearGuard();
                    reject(new Error("Native recorder failed to start."));
                }
            });
        });

        // the native recorder can finish starting after the modal was closed
        if (s.cancelled) {
            await discardNative(s);
        }
    }

    async function start() {
        if (session.current || stateRef.current !== "idle") return;

        safeSetState("starting");
        levels.current = [];
        setElapsed(0);

        let lastError: unknown;
        for (const engine of engineOrder(optionsRef.current.engine)) {
            const s: Session = { engine, cancelled: false, startedAt: 0, accumulatedMs: 0, pausedAt: null, chunks: [], timers: [] };
            session.current = s;

            try {
                if (engine === "browser") await startBrowser(s);
                else await startNative(s);

                if (s.cancelled) return;
                s.startedAt = performance.now();
                startTimers(s);
                safeSetState("recording");
                return;
            } catch (e) {
                logger.error(`Failed to start ${engine} recording`, e);
                s.cancelled = true;
                releaseMedia(s);
                clearTimers(s);
                if (session.current === s) session.current = null;
                lastError = e;
            }
        }

        safeSetState("idle");
        if (mounted.current) optionsRef.current.onError(friendlyError(lastError));
    }

    function stop() {
        const s = session.current;
        if (!s || (stateRef.current !== "recording" && stateRef.current !== "paused")) return;

        if (s.pausedAt != null) s.pausedAt = null;
        safeSetState("processing");

        if (s.engine === "browser") {
            if (s.recorder && s.recorder.state !== "inactive") s.recorder.stop();
            else {
                clearTimers(s);
                releaseMedia(s);
                session.current = null;
                safeSetState("idle");
            }
            return;
        }

        clearTimers(s);
        const native = getNative();
        const voice = DiscordNative.nativeModules.requireModule("discord_voice");
        try {
            voice.stopLocalAudioRecording(async (filePath: string) => {
                try {
                    const buf = filePath && native ? await native.readRecording(filePath) : null;
                    if (!s.cancelled && mounted.current) {
                        if (buf) optionsRef.current.onAudio(new Blob([new Uint8Array(buf)], { type: OGG_OPUS }));
                        else optionsRef.current.onError("Failed to finish the native recording.");
                    }
                } catch (e) {
                    logger.error("Failed to read the native recording", e);
                    optionsRef.current.onError("Failed to finish the native recording.");
                } finally {
                    await clearGuard();
                    session.current = null;
                    safeSetState("idle");
                }
            });
        } catch (e) {
            logger.error("Failed to stop the native recording", e);
            clearGuard();
            session.current = null;
            safeSetState("idle");
            optionsRef.current.onError("Failed to stop the native recording.");
        }
    }

    function pause() {
        const s = session.current;
        if (!s || s.engine !== "browser" || stateRef.current !== "recording" || !s.recorder) return;
        s.accumulatedMs += performance.now() - s.startedAt;
        s.pausedAt = performance.now();
        s.recorder.pause();
        safeSetState("paused");
    }

    function resume() {
        const s = session.current;
        if (!s || s.engine !== "browser" || stateRef.current !== "paused" || !s.recorder) return;
        s.startedAt = performance.now();
        s.pausedAt = null;
        s.recorder.resume();
        safeSetState("recording");
    }

    // discard everything if the modal closes mid-recording
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            const s = session.current;
            if (!s) return;
            s.cancelled = true;
            clearTimers(s);

            if (s.engine === "browser") {
                if (s.recorder && s.recorder.state !== "inactive") s.recorder.stop();
                releaseMedia(s);
            } else {
                void discardNative(s).catch(() => undefined);
            }
            session.current = null;
        };
    }, []);

    return {
        state,
        elapsed,
        levels,
        canPause: !!session.current && session.current.engine === "browser",
        start,
        stop,
        pause,
        resume,
    };
}
