/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { safeFetch } from "@main/utils/safeFetch";
import { exec, execFile } from "child_process";
import { type IpcMainInvokeEvent, shell } from "electron";
import { existsSync, mkdirSync } from "fs";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "fs/promises";
import { extname, join, resolve, sep } from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

function getUserModulesDir(): string {
    const dir = join(DATA_DIR, "PanelLayout", "usermodules");
    if (!existsSync(dir)) {
        try {
            mkdirSync(dir, { recursive: true });
        } catch { }
    }
    return dir;
}

function sanitizeId(id: string): string {
    return id.replace(/[^a-zA-Z0-9_-]/g, "");
}

function getSafeFilePath(id: string, baseDir: string): string | null {
    const safeId = sanitizeId(id);
    if (!safeId) return null;
    const normalizedBase = resolve(baseDir);
    const resolvedPath = resolve(normalizedBase, `${safeId}.json`);
    if (!resolvedPath.startsWith(normalizedBase + sep)) {
        return null;
    }
    return resolvedPath;
}

export async function saveUserModule(
    _: IpcMainInvokeEvent,
    moduleData: any
): Promise<{ success: boolean; error?: string; }> {
    try {
        if (!moduleData || typeof moduleData !== "object" || !moduleData.id) {
            return { success: false, error: "Invalid module data" };
        }

        const baseDir = getUserModulesDir();
        await mkdir(baseDir, { recursive: true });

        const filePath = getSafeFilePath(String(moduleData.id), baseDir);
        if (!filePath) {
            return { success: false, error: "Invalid module path" };
        }

        const content = JSON.stringify(moduleData, null, 2);
        await writeFile(filePath, content, "utf8");
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e?.message || "Failed to save user module file" };
    }
}

export async function deleteUserModule(
    _: IpcMainInvokeEvent,
    id: string
): Promise<{ success: boolean; error?: string; }> {
    try {
        if (typeof id !== "string" || !id.trim()) {
            return { success: false, error: "Invalid module id" };
        }

        const baseDir = getUserModulesDir();
        const filePath = getSafeFilePath(id.trim(), baseDir);
        if (!filePath) {
            return { success: false, error: "Invalid module path" };
        }

        if (existsSync(filePath)) {
            await unlink(filePath);
        }
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e?.message || "Failed to delete user module file" };
    }
}

export async function loadUserModules(
    _: IpcMainInvokeEvent
): Promise<{ success: boolean; modules: any[]; error?: string; }> {
    try {
        const baseDir = getUserModulesDir();
        if (!existsSync(baseDir)) {
            return { success: true, modules: [] };
        }

        const files = await readdir(baseDir);
        const modules: any[] = [];

        for (const file of files) {
            if (!file.endsWith(".json")) continue;
            const fullPath = join(baseDir, file);
            try {
                const text = await readFile(fullPath, "utf8");
                const parsed = JSON.parse(text);
                if (parsed && typeof parsed === "object" && parsed.id) {
                    modules.push(parsed);
                }
            } catch {
                // Ignore corrupt single file
            }
        }

        return { success: true, modules };
    } catch (e: any) {
        return { success: false, modules: [], error: e?.message || "Failed to load user modules from disk" };
    }
}

export async function openUserModulesFolder(
    _: IpcMainInvokeEvent
): Promise<{ success: boolean; error?: string; }> {
    try {
        const baseDir = getUserModulesDir();
        await mkdir(baseDir, { recursive: true });
        const openError = await shell.openPath(baseDir);
        if (openError) {
            return { success: false, error: openError };
        }
        return { success: true };
    } catch (e: any) {
        return { success: false, error: e?.message || "Failed to open user modules folder" };
    }
}

let cachedStrawberryBinary: string | null = null;

function findStrawberryBinary(): string | null {
    if (cachedStrawberryBinary && (cachedStrawberryBinary === "strawberry.exe" || existsSync(cachedStrawberryBinary))) {
        return cachedStrawberryBinary;
    }

    if (process.platform === "win32") {
        const programFiles = process.env.ProgramFiles || "C:\\Program Files";
        const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
        const localAppData = process.env.LOCALAPPDATA || "";
        const candidates = [
            join(programFiles, "Strawberry Music Player", "strawberry.exe"),
            join(programFilesX86, "Strawberry Music Player", "strawberry.exe"),
            join(localAppData, "Programs", "Strawberry Music Player", "strawberry.exe"),
            join(programFiles, "Strawberry", "strawberry.exe"),
            "strawberry.exe"
        ];
        for (const candidate of candidates) {
            if (candidate === "strawberry.exe" || existsSync(candidate)) {
                cachedStrawberryBinary = candidate;
                return candidate;
            }
        }
    }
    return null;
}

const ALLOWED_ART_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".avif": "image/avif",
};
const MAX_ART_BYTES = 5 * 1024 * 1024;
let cachedArtDataUrl: { path: string; mtimeMs: number; size: number; dataUrl: string; } | null = null;

async function resolveSafeArtUrl(rawArtUrl: string | null): Promise<string | null> {
    if (!rawArtUrl) return null;
    if (/^https?:\/\//i.test(rawArtUrl)) return rawArtUrl;
    if (!rawArtUrl.startsWith("file://")) return null;

    try {
        const localPath = fileURLToPath(rawArtUrl);
        const mime = ALLOWED_ART_MIME[extname(localPath).toLowerCase()];
        if (!mime) return null;

        const st = await stat(localPath);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_ART_BYTES) return null;

        if (
            cachedArtDataUrl &&
            cachedArtDataUrl.path === localPath &&
            cachedArtDataUrl.mtimeMs === st.mtimeMs &&
            cachedArtDataUrl.size === st.size
        ) {
            return cachedArtDataUrl.dataUrl;
        }

        const buffer = await readFile(localPath);
        if (buffer.byteLength > MAX_ART_BYTES) return null;

        const dataUrl = `data:${mime};base64,${buffer.toString("base64")}`;
        cachedArtDataUrl = { path: localPath, mtimeMs: st.mtimeMs, size: st.size, dataUrl };
        return dataUrl;
    } catch {
        return null;
    }
}

export interface StrawberryNativeState {
    running: boolean;
    isPlaying: boolean;
    track: {
        id: string;
        name: string;
        artist: string;
        album: string;
        imageSrc: string | null;
        songDuration: number;
        elapsedSeconds: number;
        url?: string | null;
    } | null;
    position: number;
    volume: number;
}

const PLAYERCTL_SEP = "\x1f";
const PLAYERCTL_FORMAT = [
    "{{status}}",
    "{{position}}",
    "{{mpris:length}}",
    "{{volume}}",
    "{{mpris:artUrl}}",
    "{{xesam:title}}",
    "{{xesam:artist}}",
    "{{xesam:album}}",
].join(PLAYERCTL_SEP);

export async function getStrawberryState(
    _: IpcMainInvokeEvent
): Promise<StrawberryNativeState> {
    const defaultState: StrawberryNativeState = {
        running: false,
        isPlaying: false,
        track: null,
        position: 0,
        volume: 100,
    };

    try {
        if (process.platform === "linux") {
            try {
                const { stdout } = await execFileAsync(
                    "playerctl",
                    ["-p", "strawberry", "metadata", "--format", PLAYERCTL_FORMAT],
                    { timeout: 3000 }
                );
                const line = stdout.replace(/\r?\n$/, "");
                if (!line) return defaultState;
                const parts = line.split(PLAYERCTL_SEP);
                if (parts.length >= 8) {
                    const status = parts[0]?.trim() || "";
                    const positionMicros = parseInt(parts[1] || "0", 10);
                    const lengthMicros = parseInt(parts[2] || "0", 10);
                    const volFloat = parseFloat(parts[3] || "1");
                    const rawArtUrl = parts[4]?.trim() || null;
                    const title = parts[5]?.trim() || "";
                    const artist = parts[6]?.trim() || "";
                    const album = parts[7]?.trim() || "";

                    const isStopped = status.toLowerCase() === "stopped" && !title;
                    if (isStopped) {
                        return {
                            running: true,
                            isPlaying: false,
                            track: null,
                            position: 0,
                            volume: Number.isFinite(volFloat) ? Math.round(volFloat * 100) : 100,
                        };
                    }

                    const artUrl = await resolveSafeArtUrl(rawArtUrl);
                    const resolvedTitle = title || "Unknown Title";
                    const resolvedArtist = artist || "Unknown Artist";
                    const isPlaying = status.toLowerCase() === "playing";
                    const durationSec = lengthMicros > 0 ? Math.round(lengthMicros / 1000000) : 0;
                    const elapsedSec = positionMicros > 0 ? Math.round(positionMicros / 1000000) : 0;

                    return {
                        running: true,
                        isPlaying,
                        track: {
                            id: `${resolvedTitle}-${resolvedArtist}`,
                            name: resolvedTitle,
                            artist: resolvedArtist,
                            album,
                            imageSrc: artUrl,
                            songDuration: durationSec,
                            elapsedSeconds: elapsedSec,
                            url: null,
                        },
                        position: elapsedSec * 1000,
                        volume: Number.isFinite(volFloat) ? Math.round(volFloat * 100) : 100,
                    };
                }
            } catch { }
        } else if (process.platform === "win32") {
            try {
                const { stdout } = await execAsync(
                    "powershell -NoProfile -Command \"Get-Process strawberry -ErrorAction SilentlyContinue | Select-Object -ExpandProperty MainWindowTitle\"",
                    { timeout: 3000 }
                );
                const rawTitle = stdout.trim();
                if (rawTitle) {
                    if (rawTitle.toLowerCase() === "strawberry music player" || rawTitle.toLowerCase() === "strawberry") {
                        return {
                            running: true,
                            isPlaying: false,
                            track: null,
                            position: 0,
                            volume: 100,
                        };
                    }

                    const cleaned = rawTitle
                        .replace(/\s*-\s*Strawberry Music Player\s*$/i, "")
                        .replace(/\s*-\s*Strawberry\s*$/i, "")
                        .trim();

                    const segments = cleaned.split(" - ");
                    let artist = "Strawberry Music Player";
                    let title = cleaned;
                    if (segments.length >= 2) {
                        artist = segments[0].trim();
                        title = segments.slice(1).join(" - ").trim();
                    }

                    return {
                        running: true,
                        isPlaying: true,
                        track: {
                            id: `${title}-${artist}`,
                            name: title,
                            artist,
                            album: "",
                            imageSrc: null,
                            songDuration: 0,
                            elapsedSeconds: 0,
                            url: null,
                        },
                        position: 0,
                        volume: 100,
                    };
                }
            } catch { }
        }

        return defaultState;
    } catch {
        return defaultState;
    }
}

export async function sendStrawberryCommand(
    _: IpcMainInvokeEvent,
    action: string,
    arg?: any
): Promise<{ success: boolean; error?: string; }> {
    try {
        if (process.platform === "linux") {
            const actionMap: Record<string, string> = {
                play: "play",
                pause: "pause",
                toggle: "play-pause",
                stop: "stop",
                next: "next",
                previous: "previous",
            };

            if (actionMap[action]) {
                await execFileAsync("playerctl", ["-p", "strawberry", actionMap[action]], { timeout: 3000 });
                return { success: true };
            }
            if (action === "seek" && typeof arg === "number" && Number.isFinite(arg)) {
                await execFileAsync("playerctl", ["-p", "strawberry", "position", String(Math.max(0, arg))], { timeout: 3000 });
                return { success: true };
            }
            if (action === "volume" && typeof arg === "number" && Number.isFinite(arg)) {
                const clamped = Math.max(0, Math.min(1, arg / 100));
                await execFileAsync("playerctl", ["-p", "strawberry", "volume", String(clamped)], { timeout: 3000 });
                return { success: true };
            }
            return { success: false, error: `Unsupported action: ${action}` };
        }

        const binary = findStrawberryBinary();
        if (!binary) {
            return { success: false, error: "Strawberry executable not found" };
        }

        let cliArgs: string[] = [];
        switch (action) {
            case "play":
                cliArgs = ["-p"];
                break;
            case "pause":
                cliArgs = ["-u"];
                break;
            case "toggle":
                cliArgs = ["-t"];
                break;
            case "stop":
                cliArgs = ["-s"];
                break;
            case "next":
                cliArgs = ["-f"];
                break;
            case "previous":
                cliArgs = ["-r"];
                break;
            case "seek":
                if (typeof arg === "number" && Number.isFinite(arg)) {
                    cliArgs = ["--seek-to", String(Math.max(0, Math.round(arg)))];
                }
                break;
            case "volume":
                if (typeof arg === "number" && Number.isFinite(arg)) {
                    cliArgs = ["-v", String(Math.max(0, Math.min(100, Math.round(arg))))];
                }
                break;
            default:
                return { success: false, error: `Unknown action: ${action}` };
        }

        if (cliArgs.length > 0) {
            await execFileAsync(binary, cliArgs, { timeout: 3000 });
            return { success: true };
        }

        return { success: false, error: "No arguments to execute" };
    } catch (e: any) {
        return { success: false, error: e?.message || "Failed to execute Strawberry command" };
    }
}

export async function fetchSpicyLyrics(
    _: IpcMainInvokeEvent,
    trackId: string,
    apiKey: string
): Promise<{ status: number; data?: any; error?: string; }> {
    try {
        const id = encodeURIComponent(trackId.trim());
        const key = apiKey.trim();
        const auth = key.startsWith("Bearer ") ? key : `Bearer ${key}`;
        const response = await safeFetch(`https://api.spicylyrics.org/v1/lyrics/${id}`, {
            method: "GET",
            headers: {
                Authorization: auth,
                Accept: "application/json",
                Origin: "https://discord.com"
            }
        });

        if (!response.ok) {
            const errBody = await response.json().catch(() => null);
            return {
                status: response.status,
                error: errBody?.Body?.error ?? errBody?.Body?.message ?? response.statusText
            };
        }

        const data = await response.json();
        return {
            status: response.status,
            data
        };
    } catch (e: any) {
        return {
            status: 500,
            error: e?.message || "Failed to fetch Spicy Lyrics"
        };
    }
}
