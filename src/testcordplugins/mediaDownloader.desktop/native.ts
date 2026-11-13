/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { DATA_DIR } from "@main/utils/constants";
import { assertSafeUrl } from "@main/utils/safeFetch";
import { ChildProcessWithoutNullStreams, execFile, spawn } from "child_process";
import { IpcMainInvokeEvent } from "electron";
import * as fs from "fs";
import os from "os";
import path from "path";

const FALLBACK_DIR = path.join(DATA_DIR, "MediaDownloader");

function isPluginEnabled() {
    return RendererSettings.store.plugins?.MediaDownloader?.enabled === true;
}

function execFileAsync(file: string, args: string[], timeoutMs = 15_000): Promise<string> {
    return new Promise((resolvePromise, reject) => {
        execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
            if (err) reject(err);
            else resolvePromise(stdout.toString());
        });
    });
}

async function validateDownloadUrl(rawUrl: unknown): Promise<string> {
    if (typeof rawUrl !== "string") throw new Error("Invalid URL.");
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("-") || /[\0\r\n]/.test(trimmed)) {
        throw new Error("Invalid URL.");
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error("Invalid URL.");
    }

    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname) {
        throw new Error("Only http and https URLs are allowed.");
    }

    const probeUrl = new URL(parsed.toString());
    probeUrl.protocol = "https:";
    await assertSafeUrl(probeUrl.toString());

    return parsed.toString();
}

type Format = "video" | "audio" | "gif";
type DownloadOptions = {
    url: string;
    format?: Format;
    gifQuality?: 1 | 2 | 3 | 4 | 5;
    ytdlpArgs?: string[];
    ffmpegArgs?: string[];
    maxFileSize?: number;
};

let workdir: string | null = null;
let stdout_global: string = "";
let logs_global: string = "";

let ytdlpAvailable = false;
let ffmpegAvailable = false;

let ytdlpProcess: ChildProcessWithoutNullStreams | null = null;
let ffmpegProcess: ChildProcessWithoutNullStreams | null = null;

const MAX_DOWNLOAD_DURATION_SECONDS = 30 * 60;
const MAX_GIF_DURATION_SECONDS = 30;
const MAX_RETURN_BYTES = 500 * 1024 * 1024;

// Custom renderer-supplied args must never reach exec-capable or
// path-capable flags of yt-dlp/ffmpeg
const BLOCKED_YTDLP_ARGS = [
    /^--exec/,
    /^-o$/,
    /^--output/,
    /^-P/,
    /^--paths/,
    /^--postprocessor-args/,
    /^--ppa/,
    /^--downloader-args/,
    /^--external-downloader/,
    /^-a$/,
    /^--batch-file/,
    /^--config/,
    /^--plugin-director/
];
const looksLikePath = (arg: string) => arg.includes("/") || arg.includes("\\") || arg.startsWith("..") || /^[A-Za-z]:[\\/]/.test(arg);

function validateCustomArgs(tool: string, args: string[] | undefined) {
    for (const arg of args ?? []) {
        if (tool === "yt-dlp" && BLOCKED_YTDLP_ARGS.some(re => re.test(arg)))
            throw new Error(`"${arg}" is not allowed in custom yt-dlp arguments`);
        if (looksLikePath(arg))
            throw new Error(`"${arg}" is not allowed in custom ${tool} arguments`);
    }
}

const getdir = () => {
    if (workdir) return workdir;
    fs.mkdirSync(FALLBACK_DIR, { recursive: true });
    return FALLBACK_DIR;
};
const p = (file: string) => path.join(getdir(), file);
const cleanVideoFiles = () => {
    const dir = workdir ?? (fs.existsSync(FALLBACK_DIR) ? FALLBACK_DIR : null);
    if (!dir) return;
    fs.readdirSync(dir)
        .filter(f => f.startsWith("download.") || f.startsWith("remux."))
        .forEach(f => fs.unlinkSync(path.join(dir, f)));
};
const appendOut = (data: string) => ( // Makes carriage return (\r) work
    (stdout_global += data), (stdout_global = stdout_global.replace(/^.*\r([^\n])/gm, "$1")));
const log = (...data: string[]) => (console.log(`[Plugin:MediaDownloader] ${data.join(" ")}`), logs_global += `[Plugin:MediaDownloader] ${data.join(" ")}\n`);
const error = (...data: string[]) => console.error(`[Plugin:MediaDownloader] [ERROR] ${data.join(" ")}`);

function killActiveProcesses() {
    ytdlpProcess?.kill();
    ffmpegProcess?.kill();
}

function ytdlp(args: string[]): Promise<string> {
    log(`Executing yt-dlp with args: ["${args.map(a => a.replace('"', '\\"')).join('", "')}"]`);
    let errorMsg = "";

    return new Promise<string>((resolve, reject) => {
        let settled = false;
        const proc = spawn("yt-dlp", args, {
            cwd: getdir(),
        });
        ytdlpProcess = proc;

        proc.stdout.on("data", data => appendOut(data));
        proc.stderr.on("data", data => {
            appendOut(data);
            error(`yt-dlp encountered an error: ${data}`);
            errorMsg += data;
        });
        proc.on("error", err => {
            if (ytdlpProcess === proc) ytdlpProcess = null;
            if (!settled) {
                settled = true;
                reject(err);
            }
        });
        proc.on("exit", code => {
            if (ytdlpProcess === proc) ytdlpProcess = null;
            if (!settled) {
                settled = true;
                code === 0 ? resolve(stdout_global) : reject(new Error(errorMsg || `yt-dlp exited with code ${code}`));
            }
        });
    });
}
function ffmpeg(args: string[]): Promise<string> {
    log(`Executing ffmpeg with args: ["${args.map(a => a.replace('"', '\\"')).join('", "')}"]`);
    let errorMsg = "";

    return new Promise<string>((resolve, reject) => {
        let settled = false;
        const proc = spawn("ffmpeg", args, {
            cwd: getdir(),
        });
        ffmpegProcess = proc;

        proc.stdout.on("data", data => appendOut(data));
        proc.stderr.on("data", data => {
            appendOut(data);
            error(`ffmpeg encountered an error: ${data}`);
            errorMsg += data;
        });
        proc.on("error", err => {
            if (ffmpegProcess === proc) ffmpegProcess = null;
            if (!settled) {
                settled = true;
                reject(err);
            }
        });
        proc.on("exit", code => {
            if (ffmpegProcess === proc) ffmpegProcess = null;
            if (!settled) {
                settled = true;
                code === 0 ? resolve(stdout_global) : reject(new Error(errorMsg || `ffmpeg exited with code ${code}`));
            }
        });
    });

}

export async function start(_: IpcMainInvokeEvent) {
    if (!isPluginEnabled()) return "";
    // Always a fresh dir under tmpdir: this path is rmSync'd in stop(),
    // so it must never be renderer- or user-controllable
    workdir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "vencord_mediaDownloader_"));
    log("Using workdir: ", workdir);
    return workdir;
}
export async function stop(_: IpcMainInvokeEvent) {
    killActiveProcesses();
    if (workdir) {
        log("Cleaning up workdir");
        await fs.promises.rm(workdir, { recursive: true, force: true });
        workdir = null;
    }
}

async function metadata(options: DownloadOptions, safeUrl: string) {
    stdout_global = "";
    const output = await ytdlp(["-J", "--no-warnings", "--", safeUrl]);
    const metadata = JSON.parse(output);

    if (metadata.is_live) throw new Error("Live streams are not supported.");
    if (typeof metadata.duration === "number" && metadata.duration > MAX_DOWNLOAD_DURATION_SECONDS) {
        throw new Error("Media is too long to download safely.");
    }

    stdout_global = "";
    return { videoTitle: `${metadata.title || "video"} (${metadata.id})` };
}

function genFormat({ videoTitle }: { videoTitle: string; }, { maxFileSize, format }: DownloadOptions) {
    const HAS_LIMIT = !!maxFileSize;
    const MAX_VIDEO_SIZE = HAS_LIMIT ? maxFileSize * 0.8 : 0;
    const MAX_AUDIO_SIZE = HAS_LIMIT ? maxFileSize * 0.2 : 0;

    const audio = {
        noFfmpeg: "ba[ext=mp3]{TOT_SIZE}/wa[ext=mp3]{TOT_SIZE}",
        ffmpeg: "ba*{TOT_SIZE}/ba{TOT_SIZE}/wa*{TOT_SIZE}/ba*"
    };
    const video = {
        noFfmpeg: "b{TOT_SIZE}{HEIGHT}[ext=webm]/b{TOT_SIZE}{HEIGHT}[ext=mp4]/w{HEIGHT}{TOT_SIZE}",
        ffmpeg: "b*{VID_SIZE}{HEIGHT}+ba{AUD_SIZE}/b{TOT_SIZE}{HEIGHT}/b*{HEIGHT}+ba",
    };
    const gif = {
        ffmpeg: "bv{TOT_SIZE}/wv{TOT_SIZE}"
    };

    let format_group: { noFfmpeg?: string; ffmpeg: string; };
    switch (format) {
        case "audio":
            format_group = audio;
            break;
        case "gif":
            format_group = gif;
            break;
        case "video":
        default:
            format_group = video;
            break;
    }

    const format_string = (ffmpegAvailable ? format_group.ffmpeg : format_group.noFfmpeg)
        ?.replaceAll("{TOT_SIZE}", HAS_LIMIT ? `[filesize<${maxFileSize}]` : "")
        .replaceAll("{VID_SIZE}", HAS_LIMIT ? `[filesize<${MAX_VIDEO_SIZE}]` : "")
        .replaceAll("{AUD_SIZE}", HAS_LIMIT ? `[filesize<${MAX_AUDIO_SIZE}]` : "")
        .replaceAll("{HEIGHT}", "[height<=1080]");
    if (!format_string) throw "Gif format is only supported with ffmpeg.";
    log("Video formated calculated as ", format_string);
    log(`Based on: format=${format}, maxFileSize=${maxFileSize}, ffmpegAvailable=${ffmpegAvailable}`);
    return { format: format_string, videoTitle };
}
async function download({ format, videoTitle }: { format: string; videoTitle: string; }, { ytdlpArgs, format: usrFormat }: DownloadOptions, safeUrl: string) {
    cleanVideoFiles();
    validateCustomArgs("yt-dlp", ytdlpArgs);
    const baseArgs = ["-f", format, "-o", "download.%(ext)s", "--force-overwrites", "-I", "1"];
    const remuxArgs = ffmpegAvailable
        ? usrFormat === "video"
            ? ["--remux-video", "webm>webm/mp4"]
            : usrFormat === "audio"
                ? ["--extract-audio", "--audio-format", "mp3"]
                : []
        : [];
    const customArgs = ytdlpArgs?.filter(Boolean) || [];
    try {
        await ytdlp([...baseArgs, ...remuxArgs, ...customArgs, "--", safeUrl]);
    } catch (err) {
        console.error("Error during yt-dlp execution:", err);
    }
    const files = await fs.promises.readdir(getdir());
    const file = files.find(f => f.startsWith("download."));
    if (!file) throw "No video file was found!";
    return { file, videoTitle };
}
async function remux({ file, videoTitle }: { file: string; videoTitle: string; }, { ffmpegArgs, format, maxFileSize, gifQuality }: DownloadOptions) {
    const sourceExtension = file.split(".").pop();
    if (!ffmpegAvailable) return log("Skipping remux, ffmpeg is unavailable."), { file, videoTitle, extension: sourceExtension };

    // We only really need to remux if
    // 1. The file is too big
    // 2. The file is in a format not supported by discord
    // 3. The user provided custom ffmpeg arguments
    // 4. The target format is gif
    const acceptableFormats = ["mp3", "mp4", "webm"];
    const fileSize = (await fs.promises.stat(p(file))).size;
    const customArgs = ffmpegArgs?.filter(Boolean) || [];
    validateCustomArgs("ffmpeg", customArgs);

    const isFormatAcceptable = acceptableFormats.includes(sourceExtension ?? "");
    const isFileSizeAcceptable = (!maxFileSize || fileSize <= maxFileSize);
    const hasCustomArgs = customArgs.length > 0;
    const isGif = format === "gif";
    const isAudio = format === "audio";
    if (isFormatAcceptable && isFileSizeAcceptable && !hasCustomArgs && !isGif && !isAudio)
        return log("Skipping remux, file type and size are good, and no ffmpeg arguments were specified."), { file, videoTitle, extension: sourceExtension };

    const durationOut = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", "--", p(file)]);
    const duration = parseFloat(durationOut);
    if (isNaN(duration)) throw "Failed to get video duration.";
    if (format === "gif" && duration > MAX_GIF_DURATION_SECONDS) throw "Media is too long to convert to GIF safely.";
    // ffmpeg tends to go above the target size, so I'm setting it to 7/8
    const targetBits = maxFileSize ? (maxFileSize * 7) / duration : 9999999;
    const kilobits = ~~(targetBits / 1024);

    let baseArgs: string[];
    let ext: string;
    switch (format) {
        case "audio":
            const audioKilobits = Math.max(kilobits, 320);
            baseArgs = ["-i", p(file), "-b:a", `${audioKilobits}k`, "-maxrate", `${audioKilobits}k`, "-bufsize", "1M", "-y"];
            ext = "mp3";
            break;
        case "video":
        default:
            // Default to 1080p
            const height = 1080;
            baseArgs = ["-i", p(file), "-b:v", `${~~(kilobits * 0.8)}k`, "-b:a", `${~~(kilobits * 0.2)}k`, "-maxrate", `${kilobits}k`, "-bufsize", "1M", "-y", "-filter:v", `scale=-1:${height}`];
            ext = "mp4";
            break;
        case "gif":
            let fps: number, width: number, colors: number, bayer_scale: number;
            // WARNING: these parameters have been arbitrarily chosen, optimization is welcome!
            switch (gifQuality) {
                case 1:
                    fps = 5, width = 360, colors = 24, bayer_scale = 5;
                    break;
                case 2:
                    fps = 10, width = 420, colors = 32, bayer_scale = 5;
                    break;
                default:
                case 3:
                    fps = 15, width = 480, colors = 64, bayer_scale = 4;
                    break;
                case 4:
                    fps = 20, width = 540, colors = 64, bayer_scale = 3;
                    break;
                case 5:
                    fps = 30, width = 720, colors = 128, bayer_scale = 1;
                    break;
            }

            baseArgs = ["-i", p(file), "-vf", `fps=${fps},scale=w=${width}:h=-1:flags=lanczos,mpdecimate,split[s0][s1];[s0]palettegen=max_colors=${colors}[p];[s1][p]paletteuse=dither=bayer:bayer_scale=${bayer_scale}`, "-loop", "0", "-bufsize", "1M", "-y"];
            ext = "gif";
            break;
    }

    await ffmpeg([...baseArgs, ...customArgs, `remux.${ext}`]);
    return { file: `remux.${ext}`, videoTitle, extension: ext };
}
async function upload({ file, videoTitle, extension }: { file: string; videoTitle: string; extension: string | undefined; }, maxFileSize?: number) {
    if (!extension) throw "Invalid extension.";
    const filePath = p(file);
    const fileSize = (await fs.promises.stat(filePath)).size;
    const sizeLimit = Math.min(typeof maxFileSize === "number" && maxFileSize > 0 ? maxFileSize : MAX_RETURN_BYTES, MAX_RETURN_BYTES);
    if (fileSize > sizeLimit) throw "Downloaded file is too large to return safely.";

    const buffer = await fs.promises.readFile(filePath);
    if (buffer.byteLength > sizeLimit) throw "Downloaded file is too large to return safely.";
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
    if (!isPluginEnabled()) return { error: "MediaDownloader plugin is disabled.", logs: "" };
    logs_global = "";
    try {
        const safeUrl = await validateDownloadUrl(opt?.url);
        const videoMetadata = await metadata(opt, safeUrl);
        const videoFormat = genFormat(videoMetadata, opt);
        const videoDownload = await download(videoFormat, opt, safeUrl);
        const videoRemux = await remux(videoDownload, opt);
        const videoUpload = await upload(videoRemux, opt.maxFileSize);
        return { logs: logs_global, ...videoUpload };
    } catch (e: any) {
        return { error: e.toString(), logs: logs_global };
    }
}

export async function checkffmpeg(_?: IpcMainInvokeEvent) {
    if (!isPluginEnabled()) return false;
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
    if (!isPluginEnabled()) return false;
    try {
        await execFileAsync("yt-dlp", ["--version"]);
        ytdlpAvailable = true;
        return true;
    } catch {
        ytdlpAvailable = false;
        return false;
    }
}

export async function interrupt(_: IpcMainInvokeEvent) {
    if (!isPluginEnabled()) return;
    log("Interrupting...");
    killActiveProcesses();
    cleanVideoFiles();
}

export const getStdout = () => (isPluginEnabled() ? stdout_global : "");
export const isYtdlpAvailable = () => (isPluginEnabled() ? ytdlpAvailable : false);
export const isFfmpegAvailable = () => (isPluginEnabled() ? ffmpegAvailable : false);
