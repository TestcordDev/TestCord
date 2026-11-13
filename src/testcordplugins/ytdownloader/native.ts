/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { ChildProcessWithoutNullStreams, execFile, spawn } from "child_process";
import { IpcMainInvokeEvent } from "electron";
import * as fsp from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

type Format = "video" | "audio";
type DownloadOptions = {
    url: string;
    format: Format;
    quality?: string;
    maxFileSize?: number;
};

type RunContext = {
    jobDir: string;
    stdout: string;
    logs: string;
};

let ytdlpAvailable = false;
let denoAvailable = false;
let ffmpegAvailable = false;

const activeProcesses = new Set<ChildProcessWithoutNullStreams>();
const activeJobDirs = new Set<string>();
let latestProgressStdout = "";

const MAX_DOWNLOAD_DURATION_SECONDS = 30 * 60;
const MAX_RETURN_BYTES = 500 * 1024 * 1024;

function validateUrl(rawUrl: string): string {
    if (typeof rawUrl !== "string") throw new Error("Invalid URL.");
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("-")) {
        throw new Error("Invalid URL.");
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error("Invalid URL.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Only http and https URLs are supported.");
    }
    return parsed.toString();
}

async function resolveBaseDir(): Promise<string> {
    const raw = RendererSettings.store.plugins?.YTdownloader?.downloadFolder;
    const configured = typeof raw === "string" ? raw.trim() : "";
    if (configured && path.isAbsolute(configured)) {
        try {
            const st = await fsp.stat(configured);
            if (st.isDirectory()) return configured;
        } catch {
            // Fall back to system temp directory if configured path is unavailable
        }
    }
    return os.tmpdir();
}

const appendProgress = (ctx: RunContext, data: string) => {
    ctx.stdout += data;
    ctx.stdout = ctx.stdout.replace(/^.*\r([^\n])/gm, "$1");
    latestProgressStdout = ctx.stdout;
};

const log = (ctx: RunContext, ...data: string[]) => {
    console.log(`[Plugin:YTdownloader] ${data.join(" ")}`);
    ctx.logs += `[Plugin:YTdownloader] ${data.join(" ")}\n`;
};

const error = (...data: string[]) => console.error(`[Plugin:YTdownloader] [ERROR] ${data.join(" ")}`);

function killYtdlp() {
    for (const proc of activeProcesses) {
        try {
            proc.kill();
        } catch { }
    }
    activeProcesses.clear();
}

function ytdlp(ctx: RunContext, args: string[], trackProgress = true): Promise<string> {
    log(ctx, `Executing yt-dlp with args: ["${args.map(a => a.replaceAll('"', '\\"')).join('", "')}"]`);
    let stdout = "";
    let errorMsg = "";

    return new Promise<string>((resolve, reject) => {
        const proc = spawn("yt-dlp", args, {
            cwd: ctx.jobDir,
        });
        activeProcesses.add(proc);

        proc.stdout.on("data", data => {
            const chunk = data.toString();
            stdout += chunk;
            if (trackProgress) appendProgress(ctx, chunk);
        });
        proc.stderr.on("data", data => {
            const chunk = data.toString();
            if (trackProgress) appendProgress(ctx, chunk);
            error(`yt-dlp encountered an error: ${chunk}`);
            errorMsg += chunk;
        });
        proc.on("error", err => {
            activeProcesses.delete(proc);
            reject(err instanceof Error ? err : new Error(String(err)));
        });
        proc.on("close", code => {
            activeProcesses.delete(proc);
            code === 0 ? resolve(stdout) : reject(new Error(errorMsg || `yt-dlp exited with code ${code}`));
        });
    });
}

function ffmpeg(ctx: RunContext, args: string[]): Promise<string> {
    log(ctx, `Executing ffmpeg with args: ["${args.map(a => a.replaceAll('"', '\\"')).join('", "')}"]`);
    let stdout = "";
    let errorMsg = "";

    return new Promise<string>((resolve, reject) => {
        const proc = spawn("ffmpeg", args, {
            cwd: ctx.jobDir,
        });
        activeProcesses.add(proc);

        proc.stdout.on("data", data => {
            const chunk = data.toString();
            stdout += chunk;
            appendProgress(ctx, chunk);
        });
        proc.stderr.on("data", data => {
            const chunk = data.toString();
            appendProgress(ctx, chunk);
            error(`ffmpeg encountered an error: ${chunk}`);
            errorMsg += chunk;
        });
        proc.on("error", err => {
            activeProcesses.delete(proc);
            reject(err instanceof Error ? err : new Error(String(err)));
        });
        proc.on("close", code => {
            activeProcesses.delete(proc);
            code === 0 ? resolve(stdout) : reject(new Error(errorMsg || `ffmpeg exited with code ${code}`));
        });
    });
}

export async function start(_: IpcMainInvokeEvent) {
    return resolveBaseDir();
}

export async function stop(_: IpcMainInvokeEvent) {
    killYtdlp();
    const dirs = [...activeJobDirs];
    activeJobDirs.clear();
    await Promise.all(dirs.map(dir => fsp.rm(dir, { recursive: true, force: true }).catch(() => { })));
}

async function metadata(ctx: RunContext, options: DownloadOptions) {
    const validatedUrl = validateUrl(options.url);
    const output = await ytdlp(ctx, ["-J", "--no-warnings", "--", validatedUrl], false);
    const parsed = JSON.parse(output);

    if (parsed.is_live) throw new Error("Live streams are not supported.");
    if (typeof parsed.duration === "number" && parsed.duration > MAX_DOWNLOAD_DURATION_SECONDS) {
        throw new Error("Media is too long to download safely.");
    }

    return { videoTitle: parsed.title || "video" };
}

function genFormat(ctx: RunContext, { videoTitle }: { videoTitle: string; }, { format, quality }: DownloadOptions) {
    let format_string = "";

    const videoHeight = quality && !isNaN(parseInt(quality)) ? parseInt(quality) : 1080;
    const audioBitrate = quality && !isNaN(parseInt(quality)) ? parseInt(quality) : 320;

    if (format === "audio") {
        format_string = "bestaudio[abr>=320]/bestaudio[abr>=256]/bestaudio[abr>=192]/bestaudio[abr>=128]/bestaudio/best";
        log(ctx, `Audio format selected. Target bitrate: ${audioBitrate}k`);
    } else {
        if (ffmpegAvailable) {
            format_string = `bestvideo[height<=${videoHeight}]+bestaudio/best[height<=${videoHeight}]`;
        } else {
            format_string = `best[height<=${videoHeight}][ext=mp4]/best[height<=${videoHeight}]`;
        }
        log(ctx, `Video format selected. Max height: ${videoHeight}p`);
    }

    log(ctx, "Format string calculated as ", format_string);
    return { format: format_string, videoTitle, audioBitrate, videoHeight };
}

async function download(ctx: RunContext, { format, videoTitle }: { format: string; videoTitle: string; }, { url, format: usrFormat, audioBitrate }: DownloadOptions & { audioBitrate?: number; }) {
    const validatedUrl = validateUrl(url);
    const baseArgs = ["-f", format, "-o", "download.%(ext)s", "--force-overwrites", "-I", "1"];

    const customArgs: string[] = [];

    if (usrFormat === "audio") {
        if (ffmpegAvailable) {
            customArgs.push("--extract-audio", "--audio-format", "mp3", "--audio-quality", `${audioBitrate}K`);
        } else {
            log(ctx, "FFmpeg not available, downloading original audio format.");
        }
    }

    try {
        await ytdlp(ctx, [...baseArgs, ...customArgs, "--", validatedUrl]);
    } catch (err) {
        console.error("Error during yt-dlp execution:", err);
        throw err;
    }

    const entries = await fsp.readdir(ctx.jobDir);
    const file = entries.find(f => f.startsWith("download."));
    if (!file) throw new Error("No video file was found!");
    return { file, videoTitle };
}

async function remux(ctx: RunContext, { file, videoTitle }: { file: string; videoTitle: string; }, { format, maxFileSize }: DownloadOptions) {
    const sourceExtension = file.split(".").pop();
    if (!ffmpegAvailable) {
        log(ctx, "Skipping remux, ffmpeg is unavailable.");
        return { file, videoTitle, extension: sourceExtension };
    }

    const acceptableFormats = ["mp4", "webm", "mp3"];
    const filePath = path.join(ctx.jobDir, file);
    const fileSize = (await fsp.stat(filePath)).size;

    const isFormatAcceptable = acceptableFormats.includes(sourceExtension ?? "");
    const isFileSizeAcceptable = !maxFileSize || fileSize <= maxFileSize;

    if (isFormatAcceptable && isFileSizeAcceptable && format === "audio") {
        return { file, videoTitle, extension: sourceExtension };
    }

    if (format === "video" && (!isFormatAcceptable || !isFileSizeAcceptable)) {
        const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath]);
        const duration = parseFloat(stdout.toString());
        if (isNaN(duration)) throw new Error("Failed to get video duration.");

        const targetBits = maxFileSize ? (maxFileSize * 0.9) : 50000000;
        const kilobits = ~~(targetBits / duration);

        const ext = "mp4";
        const baseArgs = ["-i", filePath, "-c:v", "libx264", "-c:a", "aac", "-b:a", "192k", "-b:v", `${kilobits}k`, "-maxrate", `${kilobits}k`, "-bufsize", "1M", "-movflags", "+faststart", "-y", `remux.${ext}`];

        await ffmpeg(ctx, baseArgs);
        return { file: `remux.${ext}`, videoTitle, extension: ext };
    }

    return { file, videoTitle, extension: sourceExtension };
}

async function upload(ctx: RunContext, { file, videoTitle, extension }: { file: string; videoTitle: string; extension: string | undefined; }, maxFileSize?: number) {
    if (!extension) throw new Error("Invalid extension.");
    const filePath = path.join(ctx.jobDir, file);
    const fileSize = (await fsp.stat(filePath)).size;
    const sizeLimit = maxFileSize ?? MAX_RETURN_BYTES;
    if (fileSize > sizeLimit) throw new Error("Downloaded file is too large to return safely.");

    const buffer = await fsp.readFile(filePath);
    return { buffer, title: `${videoTitle}.${extension}` };
}

export async function execute(
    _: IpcMainInvokeEvent,
    opt: DownloadOptions
): Promise<{
    buffer: Buffer;
    title: string;
    logs: string;
} | {
    error: string;
    logs: string;
}> {
    const baseDir = await resolveBaseDir();
    const jobDir = await fsp.mkdtemp(path.join(baseDir, "vencord_YTdownloader_"));
    activeJobDirs.add(jobDir);
    const ctx: RunContext = { jobDir, stdout: "", logs: "" };
    latestProgressStdout = "";

    try {
        const videoMetadata = await metadata(ctx, opt);
        const videoFormat = genFormat(ctx, videoMetadata, opt);
        const videoDownload = await download(ctx, videoFormat, opt);
        const videoRemux = await remux(ctx, videoDownload, opt);
        const videoUpload = await upload(ctx, videoRemux, opt.maxFileSize);
        return { logs: ctx.logs, ...videoUpload };
    } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return { error: message, logs: ctx.logs };
    } finally {
        activeJobDirs.delete(jobDir);
        await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => { });
    }
}

export async function checkffmpeg(_?: IpcMainInvokeEvent) {
    try {
        await execFileAsync("ffmpeg", ["-version"]);
        await execFileAsync("ffprobe", ["-version"]);
        ffmpegAvailable = true;
        return true;
    } catch {
        ffmpegAvailable = false;
        return false;
    }
}

export async function checkytdlp(_?: IpcMainInvokeEvent) {
    try {
        await execFileAsync("yt-dlp", ["--version"]);
        ytdlpAvailable = true;
        return true;
    } catch {
        ytdlpAvailable = false;
        return false;
    }
}

export async function checkdeno(_?: IpcMainInvokeEvent) {
    try {
        await execFileAsync("deno", ["--version"]);
        denoAvailable = true;
        return true;
    } catch {
        denoAvailable = false;
        return false;
    }
}

export async function interrupt(_: IpcMainInvokeEvent) {
    console.log("[Plugin:YTdownloader] Interrupting...");
    killYtdlp();
}

export const getStdout = () => latestProgressStdout;
export const isYtdlpAvailable = () => ytdlpAvailable;
export const isFfmpegAvailable = () => ffmpegAvailable;
export const isDenoAvailable = () => denoAvailable;
