/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFileSync, spawn } from "child_process";
import { createHash } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import * as fs from "fs";
import os from "os";
import path from "path";

// Chromium in Electron >= 43 ships no H.265 decoder, so Discord's inline player
// buffers HEVC attachments to the end but never decodes a single frame. ffmpeg is
// used to convert them to H.264, which plays natively.

const MAX_INPUT_BYTES = 400 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 200 * 1024 * 1024;
const HEVC_CODECS = ["hevc", "h265", "hev1", "hvc1"];

export type TranscodeResult =
    | { status: "supported"; }
    | { status: "transcoded"; data: ArrayBuffer; }
    | { status: "noffmpeg"; }
    | { status: "error"; message: string; };

let workdir: string | null = null;
const getWorkdir = () => (workdir ??= fs.mkdtempSync(path.join(os.tmpdir(), "testcord-hevc-")));

let ffmpegAvailable: boolean | null = null;
function hasFfmpeg(): boolean {
    if (ffmpegAvailable !== null) return ffmpegAvailable;
    try {
        execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
        execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
        return (ffmpegAvailable = true);
    } catch {
        return (ffmpegAvailable = false);
    }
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

async function probeCodec(input: string): Promise<string> {
    const out = await exec("ffprobe", [
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name",
        "-of", "default=nw=1:nk=1",
        input
    ]);
    return out.trim().toLowerCase();
}

export async function makePlayable(
    _: IpcMainInvokeEvent,
    url: string,
    buffer: ArrayBuffer | null
): Promise<TranscodeResult> {
    let input: string | null = null;
    try {
        if (!hasFfmpeg()) return { status: "noffmpeg" };

        const dir = getWorkdir();
        const key = createHash("sha1").update(`${url}\0${buffer?.byteLength ?? 0}`).digest("hex").slice(0, 16);
        const output = path.join(dir, `${key}.mp4`);
        if (fs.existsSync(output))
            return { status: "transcoded", data: toArrayBuffer(fs.readFileSync(output)) };

        if (buffer) {
            if (buffer.byteLength > MAX_INPUT_BYTES) return { status: "error", message: "video is too large to convert" };
            input = path.join(dir, `${key}.src`);
            fs.writeFileSync(input, Buffer.from(buffer));
        } else {
            input = url;
        }

        const codec = await probeCodec(input);
        if (!HEVC_CODECS.includes(codec)) return { status: "supported" };

        await exec("ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            "-i", input,
            "-map", "0:v:0", "-map", "0:a:0?",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "25",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            output
        ]);

        if (!fs.existsSync(output)) return { status: "error", message: "ffmpeg produced no output" };
        if (fs.statSync(output).size > MAX_OUTPUT_BYTES) {
            fs.unlinkSync(output);
            return { status: "error", message: "converted video is too large" };
        }

        return { status: "transcoded", data: toArrayBuffer(fs.readFileSync(output)) };
    } catch (e) {
        return { status: "error", message: e instanceof Error ? e.message : String(e) };
    } finally {
        if (input && input.startsWith(getWorkdir()) && input.endsWith(".src")) {
            try { fs.unlinkSync(input); } catch { }
        }
    }
}

export function clearCache(_?: IpcMainInvokeEvent) {
    if (!workdir) return;
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch { }
    workdir = null;
}
