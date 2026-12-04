/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
import { DraftType } from "@vencord/discord-types/enums";
import { findLazy } from "@webpack";
import { showToast, UploadAttachmentStore } from "@webpack/common";

import { buildEncodingPlan, isCompressibleVideo, uploadLimitBytes } from "./compressionPlan";

type ManagedUpload = {
    item: { file: File; [key: string]: unknown; };
    filename: string;
    mimeType?: string;
    currentSize?: number;
    isVideo?: boolean;
    getSize?: () => number;
};
type CompressionState = {
    upload: ManagedUpload;
    originalFile: File;
    originalName: string;
    compressedFile?: File;
    status: "idle" | "compressing" | "done" | "failed";
    token: symbol;
    conversion?: { cancel(): Promise<void>; };
    error?: string;
};

const MEDIABUNNY_URL = "https://cdn.jsdelivr.net/npm/mediabunny@1.39.2/dist/bundles/mediabunny.mjs";
const MAX_COMPRESS_BYTES = 500 * 1024 * 1024;
const importFromUrl = new Function("url", "return import(url);") as (url: string) => Promise<any>;
const CloudUploadCtor = findLazy((m: any) => m.prototype?.trackUploadFinished) as new (item: any, channelId: string) => ManagedUpload;
const states = new WeakMap<ManagedUpload, CompressionState>();
const activeStates = new Set<CompressionState>();
let settings: () => { compressVideos: boolean; compressionLimitMiB: number; compressionPasses: number; } = () => ({ compressVideos: true, compressionLimitMiB: 10, compressionPasses: 2 });
let preSendListener: ReturnType<typeof addMessagePreSendListener> | undefined;
let generation = 0;
let modulePromise: Promise<any> | undefined;
let lastToastAt = 0;

export function setCompressionSettings(getSettings: typeof settings) {
    settings = getSettings;
}

function getMediabunny() {
    return modulePromise ??= importFromUrl(MEDIABUNNY_URL);
}

function getUploadsForChannel(channelId: string) {
    return UploadAttachmentStore.getUploads(channelId, DraftType.ChannelMessage) as ManagedUpload[];
}

function eligible(upload: ManagedUpload) {
    return Boolean(upload?.item?.file && (upload.isVideo || isCompressibleVideo(upload.item.file)));
}

function applyFile(state: CompressionState, file: File) {
    state.upload.item.file = file;
    state.upload.filename = file.name;
    state.upload.mimeType = file.type;
    state.upload.currentSize = file.size;
    state.upload.isVideo = true;
    state.upload.getSize = function () { return this.item?.file?.size ?? this.currentSize ?? 0; };
    state.upload.item.platform = state.upload.item.platform;
}

function ensureState(upload: ManagedUpload): CompressionState {
    let state = states.get(upload);
    if (!state) {
        state = { upload, originalFile: upload.item.file, originalName: upload.filename || upload.item.file.name, status: "idle", token: Symbol("compression") };
        states.set(upload, state);
        activeStates.add(state);
    }
    return state;
}

async function encode(upload: ManagedUpload, state: CompressionState, token: symbol, runGeneration: number) {
    if (state.originalFile.size > MAX_COMPRESS_BYTES) throw new Error("Video exceeds the 500 MiB in-memory compression limit.");
    const config = settings();
    const targetBytes = uploadLimitBytes(config.compressionLimitMiB);
    const mediabunny = await getMediabunny();
    if (state.token !== token || generation !== runGeneration) return;

    const createInput = () => new mediabunny.Input({ formats: mediabunny.ALL_FORMATS, source: new mediabunny.BlobSource(state.originalFile) });
    const metadataInput = createInput();
    try {
        const duration = Math.max(await metadataInput.computeDuration(), 0.1);
        const videoTrack = await metadataInput.getPrimaryVideoTrack();
        if (!videoTrack) throw new Error("No video track was found in this file.");
        const audioTracks = await metadataInput.getAudioTracks();
        const audioTrack = audioTracks[0];
        const constraints = { width: videoTrack.displayWidth || 1280, height: videoTrack.displayHeight || 720, sampleRate: audioTrack?.sampleRate };
        const format = new mediabunny.Mp4OutputFormat({});
        const videoCodecs = format.getSupportedVideoCodecs();
        const preferredVideo = (config as any).videoCodec || "avc";
        const videoCodec = videoCodecs.includes(preferredVideo) && await mediabunny.canEncodeVideo(preferredVideo, constraints)
            ? preferredVideo
            : await mediabunny.getFirstEncodableVideoCodec(videoCodecs, constraints);
        if (!videoCodec) throw new Error("No supported video encoder is available in this client.");
        const audioCodecs = format.getSupportedAudioCodecs();
        const preferredAudio = (config as any).audioCodec || "aac";
        const audioCodec = audioTracks.length
            ? audioCodecs.includes(preferredAudio) && await mediabunny.canEncodeAudio(preferredAudio, constraints.sampleRate ? { sampleRate: constraints.sampleRate } : undefined)
                ? preferredAudio
                : await mediabunny.getFirstEncodableAudioCodec(audioCodecs, constraints.sampleRate ? { sampleRate: constraints.sampleRate } : undefined)
            : null;
        const passes = Math.max(1, Math.min(3, Math.floor(config.compressionPasses || 1)));
        let passTarget = targetBytes;
        let smallest: File | undefined;

        for (let pass = 0; pass < passes; pass++) {
            if (state.token !== token || generation !== runGeneration) return;
            const plan = buildEncodingPlan({
                duration,
                width: constraints.width,
                height: constraints.height,
                originalBytes: state.originalFile.size,
                targetBytes: passTarget,
            });
            const input = createInput();
            const outputTarget = new mediabunny.BufferTarget();
            const outputFormat = format;
            const output = new mediabunny.Output({ format: outputFormat, target: outputTarget });
            try {
                const conversion = await mediabunny.Conversion.init({
                    input,
                    output,
                    video: (track: any) => ({
                        discard: track.number > 1,
                        codec: videoCodec,
                        bitrate: plan.videoBitrate,
                        width: plan.width,
                        height: plan.height,
                        fit: "contain",
                        forceTranscode: true,
                    }),
                    audio: audioTracks.length ? (_track: any, index: number) => index > 0 ? { discard: true } : {
                        codec: audioCodec ?? undefined,
                        bitrate: plan.audioBitrate,
                        forceTranscode: true,
                    } : undefined,
                    tags: {},
                });
                if (!conversion.isValid) throw new Error(`MediaBunny cannot encode this file: ${conversion.discardedTracks?.map((track: any) => track.reason).join(", ") || "unsupported codec"}`);
                state.conversion = conversion;
                await conversion.execute();
                if (state.token !== token || generation !== runGeneration) return;
                const file = new File([outputTarget.buffer], state.originalName.replace(/\.[^.]+$/, ".mp4"), { type: "video/mp4", lastModified: Date.now() });
                if (!smallest || file.size < smallest.size) smallest = file;
                if (file.size <= targetBytes) break;
                passTarget = Math.max(targetBytes * 0.72, targetBytes * targetBytes / file.size * 0.9);
            } finally {
                state.conversion = undefined;
                input[Symbol.dispose]?.();
            }
        }

        if (!smallest || smallest.size > targetBytes) throw new Error(`Compression did not reach the ${config.compressionLimitMiB} MiB target.`);
        if (state.token !== token || generation !== runGeneration) return;
        state.compressedFile = smallest;
        state.status = "done";
        applyFile(state, smallest);
    } finally {
        metadataInput[Symbol.dispose]?.();
    }
}

function queueCompression(upload: ManagedUpload) {
    if (!eligible(upload) || !settings().compressVideos) return;
    const config = settings();
    if (upload.item.file.size <= uploadLimitBytes(config.compressionLimitMiB)) return;
    const state = ensureState(upload);
    if (state.status === "done" || state.status === "compressing") return;
    state.status = "compressing";
    state.error = undefined;
    const token = Symbol("compression-job");
    const runGeneration = generation;
    state.token = token;
    void encode(upload, state, token, runGeneration).catch(error => {
        if (state.token !== token || generation !== runGeneration) return;
        state.status = "failed";
        state.error = error instanceof Error ? error.message : String(error);
        applyFile(state, state.originalFile);
    });
}

/** Compress one picked/dropped video so it can be sent through Discord's own uploader. */
export async function compressVideoFile(file: File) {
    const upload: ManagedUpload = { item: { file }, filename: file.name };
    const state = ensureState(upload);
    const token = Symbol("compression-direct");
    state.token = token;
    try {
        await encode(upload, state, token, generation);
    } catch (error) {
        state.status = "failed";
        state.error = error instanceof Error ? error.message : String(error);
        throw error;
    }
    if (!state.compressedFile) throw new Error("Compression produced no file.");
    return state.compressedFile;
}

function notifyBlocked(message: string) {
    if (Date.now() - lastToastAt < 1500) return;
    lastToastAt = Date.now();
    showToast({ text: message, variant: "critical" });
}

export function startCompressionInterception() {
    generation++;
    preSendListener = addMessagePreSendListener(async (channelId, _message, options) => {
        if (!settings().compressVideos) return;
        const uploads = (options.uploads as ManagedUpload[] | undefined) ?? getUploadsForChannel(channelId);
        const candidates = uploads.filter(upload => eligible(upload) && upload.item.file.size > uploadLimitBytes(settings().compressionLimitMiB));
        if (!candidates.length) return;
        for (const upload of candidates) {
            const state = ensureState(upload);
            if (state.status === "failed") {
                notifyBlocked(`Video compression failed: ${state.error ?? "retry or remove the file before sending."}`);
                return { cancel: true };
            }
            if (state.status !== "done") {
                queueCompression(upload);
                notifyBlocked("Video compression is running. Send again after it completes.");
                return { cancel: true };
            }
        }
    });
}

export function stopCompressionInterception() {
    generation++;
    if (preSendListener) removeMessagePreSendListener(preSendListener);
    preSendListener = undefined;
    for (const state of activeStates) {
        state.token = Symbol("compression-stopped");
        void state.conversion?.cancel().catch(() => {});
        applyFile(state, state.originalFile);
    }
    activeStates.clear();
}
