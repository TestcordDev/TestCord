/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { PluginNative } from "@utils/types";

import { normalizeOptions, Preset, PresetOptions, replaceExtension } from "./presets";

export interface ConvertProgress {
    ratio: number | null;
    seconds: number;
}

export interface ConvertOptions {
    presetOptions?: Partial<PresetOptions>;
    onProgress?(p: ConvertProgress): void;
    signal?: AbortSignal;
}

export class ConversionError extends Error {
    constructor(message: string, readonly logTail: string[] = []) {
        super(message);
        this.name = "ConversionError";
    }
}

export class AbortError extends Error {
    constructor() {
        super("Conversion cancelled");
        this.name = "AbortError";
    }
}

export function nativeHelpers() {
    const native = typeof VencordNative === "undefined" ? undefined : VencordNative.pluginHelpers?.FileConverter as PluginNative<typeof import("../native")> | undefined;
    if (!native?.convert) throw new Error("FileConverter requires a desktop client and FFmpeg installed on your system PATH. Browser clients are not supported.");
    return native;
}

export class FFmpegService {
    private queue: Promise<unknown> = Promise.resolve();
    private active: AbortController | null = null;
    private generation = 0;
    private stopped = false;

    resume() {
        this.stopped = false;
    }

    async load() {
        if (this.stopped) throw new AbortError();
        await nativeHelpers().checkAvailable();
    }

    convert(input: Blob, filename: string, preset: Preset, opts: ConvertOptions = {}): Promise<File> {
        const generation = this.generation;
        const job = this.queue.then(() => {
            if (this.stopped || generation !== this.generation || opts.signal?.aborted) throw new AbortError();
            return this.runJob(input, filename, preset, opts);
        });
        this.queue = job.catch(() => {});
        return job;
    }

    private async runJob(input: Blob, filename: string, preset: Preset, { presetOptions, onProgress, signal }: ConvertOptions) {
        const native = nativeHelpers();
        const id = crypto.randomUUID();
        const controller = this.active = new AbortController();
        const abort = () => controller.abort();
        const cancel = () => { void native.cancel(id).catch(() => {}); };
        signal?.addEventListener("abort", abort, { once: true });
        controller.signal.addEventListener("abort", cancel, { once: true });
        let timer: ReturnType<typeof setTimeout> | undefined;
        let finished = false;
        const poll = async () => {
            try {
                const progress = await native.progress(id);
                if (progress && !finished && !controller.signal.aborted) onProgress?.(progress);
            } catch { /* Progress is best-effort; conversion errors are returned separately. */ }
            if (!finished && !controller.signal.aborted) timer = setTimeout(poll, 500);
        };
        try {
            const data = new Uint8Array(await input.arrayBuffer());
            if (signal?.aborted || controller.signal.aborted) throw new AbortError();
            onProgress?.({ ratio: null, seconds: 0 });
            const resultPromise = native.convert(id, data, filename, preset.id, normalizeOptions(presetOptions));
            timer = setTimeout(poll, 500);
            const result = await resultPromise;
            if (controller.signal.aborted) throw new AbortError();
            if ("error" in result) throw new ConversionError(result.error, result.log);
            onProgress?.({ ratio: 1, seconds: 0 });
            return new File([result.data as BlobPart], replaceExtension(filename, preset.ext), { type: preset.mime });
        } finally {
            finished = true;
            if (timer) clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            controller.signal.removeEventListener("abort", cancel);
            if (this.active === controller) this.active = null;
        }
    }

    dispose() {
        this.stopped = true;
        this.generation++;
        this.active?.abort();
    }
}
