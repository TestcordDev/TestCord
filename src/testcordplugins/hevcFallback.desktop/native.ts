/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { assertSafeUrl } from "@main/utils/safeFetch";
import { execFile, spawn } from "child_process";
import { createHash } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import * as fsp from "fs/promises";
import os from "os";
import path from "path";

// Chromium in Electron >= 43 ships no H.265 decoder, so Discord's inline player
// buffers HEVC attachments to the end but never decodes a single frame. ffmpeg is
// used to convert them to H.264, which plays natively.

const MAX_INPUT_BYTES = 400 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 200 * 1024 * 1024;
const HEVC_CODECS = ["hevc", "h265", "hev1", "hvc1"];
const ALLOWED_MEDIA_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

export type TranscodeResult =
    | { status: "supported"; }
    | { status: "transcoded"; data: ArrayBuffer; }
    | { status: "noffmpeg"; }
    | { status: "error"; message: string; };

let workdirPromise: Promise<string> | null = null;
const getWorkdir = () => (workdirPromise ??= fsp.mkdtemp(path.join(os.tmpdir(), "testcord-hevc-")));

function isEnabled(): boolean {
    return (RendererSettings.store.plugins as Record<string, { enabled?: boolean }> | undefined)?.HEVCFallback?.enabled === true;
}

function execFileAsync(cmd: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, err => (err ? reject(err) : resolve()));
    });
}

let ffmpegAvailablePromise: Promise<boolean> | null = null;
function hasFfmpeg(): Promise<boolean> {
    ffmpegAvailablePromise ??= Promise.all([
        execFileAsync("ffmpeg", ["-version"]),
        execFileAsync("ffprobe", ["-version"])
    ]).then(() => true, () => false);
    return ffmpegAvailablePromise;
}

function exec(cmd: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args);
        let out = "";
        let err = "";
        child.stdout.on("data", d => (out += d));
        child.stderr.on("data", d => (err += d));
        child.on("error", reject);
        child.on("close", code => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `${cmd} exited with code ${code}`))));
    });
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

async function probeCodec(input: string, isRemoteUrl: boolean): Promise<string> {
    const args = [
        "-v", "error",
        ...(isRemoteUrl ? ["-protocol_whitelist", "https,tls,tcp,crypto"] : ["-protocol_whitelist", "file,pipe"]),
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name",
        "-of", "default=nw=1:nk=1",
        "--",
        input
    ];
    const out = await exec("ffprobe", args);
    return out.trim().toLowerCase();
}

export async function makePlayable(
    _: IpcMainInvokeEvent,
    url: string,
    buffer: ArrayBuffer | null
): Promise<TranscodeResult> {
    if (!isEnabled()) return { status: "error", message: "plugin disabled" };
    let localInput: string | null = null;
    try {
        if (!(await hasFfmpeg())) return { status: "noffmpeg" };

        const dir = await getWorkdir();
        const key = createHash("sha1").update(`${url}\0${buffer?.byteLength ?? 0}`).digest("hex").slice(0, 16);
        const output = path.join(dir, `${key}.mp4`);
        try {
            const cached = await fsp.readFile(output);
            return { status: "transcoded", data: toArrayBuffer(cached) };
        } catch { /* cache miss */ }

        let input: string;
        const isRemoteUrl = !buffer;
        if (buffer) {
            if (buffer.byteLength > MAX_INPUT_BYTES) return { status: "error", message: "video is too large to convert" };
            localInput = path.join(dir, `${key}.src`);
            await fsp.writeFile(localInput, Buffer.from(buffer));
            input = localInput;
        } else {
            if (typeof url !== "string" || url.startsWith("-")) {
                return { status: "error", message: "invalid media URL" };
            }
            const safeUrl = await assertSafeUrl(url);
            if (!ALLOWED_MEDIA_HOSTS.has(safeUrl.hostname)) throw new Error(`Host ${safeUrl.hostname} is not allowed`);
            input = safeUrl.toString();
        }

        const codec = await probeCodec(input, isRemoteUrl);
        if (!HEVC_CODECS.includes(codec)) return { status: "supported" };

        await exec("ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            ...(isRemoteUrl ? ["-protocol_whitelist", "https,tls,tcp,crypto"] : ["-protocol_whitelist", "file,pipe"]),
            "-i", input,
            "-map", "0:v:0", "-map", "0:a:0?",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "25",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            output
        ]);

        const stat = await fsp.stat(output).catch(() => null);
        if (!stat) return { status: "error", message: "ffmpeg produced no output" };
        if (stat.size > MAX_OUTPUT_BYTES) {
            await fsp.unlink(output).catch(() => { });
            return { status: "error", message: "converted video is too large" };
        }

        return { status: "transcoded", data: toArrayBuffer(await fsp.readFile(output)) };
    } catch (e) {
        return { status: "error", message: e instanceof Error ? e.message : String(e) };
    } finally {
        if (localInput) {
            await fsp.unlink(localInput).catch(() => { });
        }
    }
}

export async function clearCache(_?: IpcMainInvokeEvent) {
    if (!workdirPromise) return;
    const dir = await workdirPromise.catch(() => null);
    workdirPromise = null;
    if (dir) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => { });
    }
}
