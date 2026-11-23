/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { execFileSync, spawn } from "child_process";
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

let activeController: AbortController | null = null;

let ffmpegAvailable: boolean | null = null;
function hasFfmpeg(): boolean {
    if (ffmpegAvailable !== null) return ffmpegAvailable;
    try {
        execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 5000, windowsHide: true });
        execFileSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 5000, windowsHide: true });
        return (ffmpegAvailable = true);
    } catch {
        return (ffmpegAvailable = false);
    }
}

function exec(cmd: string, args: string[], signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        const stop = () => child.kill();
        const timer = setTimeout(stop, 10 * 60 * 1000);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        child.stdout.on("data", (data: Buffer) => {
            if (out.length + data.length > 64 * 1024) stop();
            else out += data.toString();
        });
        child.on("error", reject);
        child.on("close", code => {
            clearTimeout(timer);
            signal.removeEventListener("abort", stop);
            if (code === 0 && !signal.aborted) resolve(out);
            else reject(new Error("Video conversion failed or timed out."));
        });
    });
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

async function probeCodec(input: string, signal: AbortSignal): Promise<string> {
    const out = await exec("ffprobe", [
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name",
        "-of", "default=nw=1:nk=1",
        "-protocol_whitelist", "file",
        "-format_whitelist", "mov,matroska,webm",
        input
    ], signal);
    return out.trim().toLowerCase();
}

export async function makePlayable(
    _: IpcMainInvokeEvent,
    url: unknown,
    buffer: unknown
): Promise<TranscodeResult> {
    if (typeof url !== "string" || url.length > 16384 || (buffer !== null && !(buffer instanceof ArrayBuffer))) {
        return { status: "error", message: "Invalid video input." };
    }
    if (buffer instanceof ArrayBuffer && (buffer.byteLength === 0 || buffer.byteLength > MAX_INPUT_BYTES)) {
        return { status: "error", message: "Video is empty or too large to convert." };
    }
    if (activeController) return { status: "error", message: "Another video is already being converted." };
    const controller = new AbortController();
    activeController = controller;
    const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000);
    let dir: string | null = null;
    try {
        if (!hasFfmpeg()) return { status: "noffmpeg" };

        dir = fs.mkdtempSync(path.join(os.tmpdir(), "testcord-hevc-"));
        const input = path.join(dir, "input.src");
        const output = path.join(dir, "output.mp4");

        if (buffer instanceof ArrayBuffer) {
            fs.writeFileSync(input, Buffer.from(buffer));
        } else {
            const response = await safeFetch(url, {
                allowedHosts: ["cdn.discordapp.com", "media.discordapp.net"],
                signal: controller.signal
            });
            if (!response.ok || !response.body) throw new Error("Could not download video.");
            if (Number(response.headers.get("content-length")) > MAX_INPUT_BYTES) {
                await response.body.cancel();
                throw new Error("Video is too large.");
            }
            const reader = response.body.getReader();
            const fd = fs.openSync(input, "wx");
            let bytes = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    bytes += value.byteLength;
                    if (bytes > MAX_INPUT_BYTES) throw new Error("Video is too large.");
                    fs.writeSync(fd, value);
                }
            } finally {
                await reader.cancel().catch(() => {});
                fs.closeSync(fd);
            }
        }

        controller.signal.throwIfAborted();
        const codec = await probeCodec(input, controller.signal);
        if (!HEVC_CODECS.includes(codec)) return { status: "supported" };

        await exec("ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            "-protocol_whitelist", "file",
            "-format_whitelist", "mov,matroska,webm",
            "-i", input,
            "-map", "0:v:0", "-map", "0:a:0?",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "25",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            "-fs", String(MAX_OUTPUT_BYTES + 1),
            output
        ], controller.signal);

        if (!fs.existsSync(output)) return { status: "error", message: "ffmpeg produced no output" };
        if (fs.statSync(output).size > MAX_OUTPUT_BYTES) {
            fs.unlinkSync(output);
            return { status: "error", message: "converted video is too large" };
        }

        return { status: "transcoded", data: toArrayBuffer(fs.readFileSync(output)) };
    } catch {
        return { status: "error", message: "Could not convert this video. Check its size and format, and your ffmpeg installation." };
    } finally {
        clearTimeout(timer);
        if (activeController === controller) activeController = null;
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
}

export function clearCache(_?: IpcMainInvokeEvent) {
    activeController?.abort();
}
