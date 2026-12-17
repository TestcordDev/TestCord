/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { spawn } from "child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { explainFailure } from "./ffmpeg/errors";
import { detectMediaKind, extensionOf, getPreset, normalizeOptions, PresetOptions } from "./ffmpeg/presets";

const MAX_BYTES = 500 * 1024 * 1024;
const MAX_OUTPUT = 512 * 1024 * 1024;
const HOSTS = /^(cdn\.discordapp\.com|media\.discordapp\.net|images-ext-\d+\.discordapp\.net)$/;
// Exclude playlists, image sequences and concat: media must not open other files or URLs.
const FORMATS = "mov,matroska,webm,avi,flv,asf,mpegts,mpeg,ogg,mp3,wav,flac,aac,aiff,gif";
const jobs = new Map<string, { controller: AbortController; ratio: number | null; seconds: number; }>();

export type ConvertResult = { data: Uint8Array; } | { error: string; log: string[]; };

function run(args: string[], signal?: AbortSignal, onText?: (text: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let timedOut = false;
        const kill = () => { child.kill("SIGKILL"); };
        const timer = setTimeout(() => { timedOut = true; kill(); }, 10 * 60 * 1000);
        signal?.addEventListener("abort", kill, { once: true });
        if (signal?.aborted) kill();
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", kill); };
        child.stdout.on("data", data => onText?.(data.toString()));
        child.stderr.on("data", data => onText?.(data.toString()));
        child.once("error", error => { cleanup(); reject(new Error(`FFmpeg could not start (${error.message}). Install FFmpeg with libx264, libmp3lame and libvpx on your system PATH.`)); });
        child.once("close", code => {
            cleanup();
            if (signal?.aborted) reject(new Error("Conversion cancelled"));
            else if (timedOut) reject(new Error("FFmpeg exceeded the 10 minute conversion limit."));
            else if (code !== 0) reject(new Error(`FFmpeg exited with code ${code}.`));
            else resolve();
        });
    });
}

export async function checkAvailable(_: unknown): Promise<void> {
    await run(["-version"]);
}

export function cancel(_: unknown, id: string): void {
    jobs.get(id)?.controller.abort();
}

export function progress(_: unknown, id: string): { ratio: number | null; seconds: number; } | null {
    const job = jobs.get(id);
    return job ? { ratio: job.ratio, seconds: job.seconds } : null;
}

export async function convert(_: unknown, id: string, data: Uint8Array, filename: string, presetId: string, options: Partial<PresetOptions>): Promise<ConvertResult> {
    if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) || jobs.size)
        return { error: "Another conversion is running. Please wait or cancel it.", log: [] };
    const preset = getPreset(presetId);
    const kind = typeof filename === "string" ? detectMediaKind(filename) : null;
    if (!(data instanceof Uint8Array) || !data.byteLength || data.byteLength > MAX_BYTES || !preset || !kind || !preset.accepts.includes(kind))
        return { error: "Invalid file, preset, or file over the hard 500 MB limit.", log: [] };
    const job = { controller: new AbortController(), ratio: null as number | null, seconds: 0 };
    jobs.set(id, job);
    let dir: string | undefined;
    const log: string[] = [];
    let duration = 0;
    try {
        dir = await mkdtemp(join(tmpdir(), "testcord-file-converter-"));
        // Names and arguments are generated locally; never pass renderer filenames or arbitrary args to FFmpeg.
        const ext = extensionOf(filename);
        const input = join(dir, `input.${/^[a-z0-9]{1,8}$/.test(ext) ? ext : "bin"}`);
        const output = join(dir, `output.${preset.ext}`);
        await writeFile(input, data);
        job.controller.signal.throwIfAborted();
        const args = preset.args(input, output, normalizeOptions(options));
        args.pop();
        await run([
            "-hide_banner", "-nostdin", "-y", "-threads", "2", "-filter_threads", "1",
            "-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS,
            "-max_alloc", "268435456",
            ...args, "-fs", String(MAX_OUTPUT), "-progress", "pipe:1", output
        ], job.controller.signal, text => {
            log.push(...text.trim().split(/\r?\n/).map(line => line.slice(0, 1000)));
            if (log.length > 60) log.splice(0, log.length - 60);
            const match = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
            if (match) duration = +match[1] * 3600 + +match[2] * 60 + +match[3];
            const time = /out_time_us=(\d+)/.exec(text);
            if (time) {
                job.seconds = +time[1] / 1000000;
                job.ratio = duration > 0 ? Math.min(0.99, job.seconds / duration) : null;
            }
        });
        const { size } = await stat(output);
        if (!size || size >= MAX_OUTPUT) throw new Error("Output is empty or exceeds the 512 MB safety limit. Try stronger compression.");
        job.controller.signal.throwIfAborted();
        return { data: new Uint8Array(await readFile(output)) };
    } catch (error) {
        return { error: job.controller.signal.aborted ? "Conversion cancelled" : explainFailure(log) ?? String(error instanceof Error ? error.message : error), log };
    } finally {
        jobs.delete(id);
        if (dir) await rm(dir, { recursive: true, force: true });
    }
}

export async function fetchAttachment(_: unknown, url: string, maxBytes: number): Promise<Uint8Array> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || !HOSTS.test(parsed.hostname))
        throw new Error("Only Discord CDN/media attachments are allowed.");
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(maxBytes, MAX_BYTES) : MAX_BYTES;
    const res = await fetch(parsed, { redirect: "error", signal: AbortSignal.timeout(120000) });
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        if (Number(res.headers.get("content-length")) > limit) throw new Error("Attachment exceeds the input size limit.");
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > limit) throw new Error("Attachment exceeds the input size limit.");
            chunks.push(value);
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return data;
}
