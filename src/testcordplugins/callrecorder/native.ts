/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { ensureSafePath } from "@main/utils/ensureSafePath";
import { app } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import { basename, isAbsolute, join, normalize, resolve } from "path";

const HAS_DOT_DOT_SEGMENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const SAFE_RECORDING_NAME = /^[\w.-]+\.(?:ogg|wav|webm)$/i;

export async function readRecording(_: any, filePath: string) {
    if (typeof filePath !== "string" || !filePath || filePath.includes("\0") || HAS_DOT_DOT_SEGMENT.test(filePath)) {
        return null;
    }

    const filename = basename(filePath);
    if (!/^\d*recording\.ogg$/.test(filename)) {
        return null;
    }

    const userDataDir = app.getPath("userData");
    const relFromUserData = normalize(filePath).slice(normalize(userDataDir + "/").length);
    const safePath = normalize(filePath).startsWith(normalize(userDataDir + "/"))
        ? ensureSafePath(userDataDir, relFromUserData)
        : null;

    if (!safePath) {
        return null;
    }

    try {
        const content = await readFile(safePath);
        return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    } catch {
        return null;
    }
}

function resolveAllowedRecordingFolder(rawFolder: string): string {
    const trimmed = typeof rawFolder === "string" ? rawFolder.trim() : "";
    if (!trimmed) {
        try {
            return app.getPath("downloads");
        } catch {
            return join(DATA_DIR, "recordings");
        }
    }

    if (trimmed.includes("\0") || HAS_DOT_DOT_SEGMENT.test(trimmed) || !isAbsolute(trimmed)) {
        throw new Error("Invalid output folder");
    }

    const resolvedFolder = resolve(trimmed);
    const safeDataDir = ensureSafePath(DATA_DIR, "recordings");
    if (safeDataDir && (resolvedFolder === safeDataDir || resolvedFolder.startsWith(normalize(DATA_DIR + "/")))) {
        return resolvedFolder;
    }

    const allowedUserRoots = ["downloads", "music", "documents", "desktop"] as const;
    for (const key of allowedUserRoots) {
        try {
            const root = resolve(app.getPath(key));
            const rootPrefix = normalize(root + "/");
            if (resolvedFolder === root || resolvedFolder.startsWith(rootPrefix)) {
                const sub = resolvedFolder.slice(root.length);
                if (!/[\\/]\.[^\\/]/.test(sub)) {
                    return resolvedFolder;
                }
            }
        } catch { }
    }

    try {
        const home = resolve(app.getPath("home"));
        const homePrefix = normalize(home + "/");
        if (resolvedFolder.startsWith(homePrefix)) {
            const rel = resolvedFolder.slice(homePrefix.length);
            const firstSeg = rel.split(/[\\/]/)[0]?.toLowerCase() ?? "";
            if (
                rel &&
                !rel.startsWith(".") &&
                !/[\\/]\.[^\\/]/.test(rel) &&
                firstSeg !== "appdata" &&
                firstSeg !== "library"
            ) {
                return resolvedFolder;
            }
        }
    } catch { }

    throw new Error("Output folder must be inside Downloads, Documents, Music, Desktop, DATA_DIR, or a non-hidden home subfolder");
}

export async function saveRecording(_: any, fileBuffer: ArrayBuffer | Uint8Array, folder: string, filename: string) {
    if (!fileBuffer || typeof filename !== "string" || filename.includes("\0") || HAS_DOT_DOT_SEGMENT.test(filename)) {
        throw new Error("Invalid recording parameters");
    }

    const safeFilename = basename(filename);
    if (!safeFilename || safeFilename !== filename || !SAFE_RECORDING_NAME.test(safeFilename)) {
        throw new Error("Invalid recording filename");
    }

    const allowedFolder = resolveAllowedRecordingFolder(folder);
    const destPath = ensureSafePath(allowedFolder, safeFilename);
    if (!destPath) {
        throw new Error("Invalid destination path");
    }

    const bytes = fileBuffer instanceof Uint8Array
        ? Buffer.from(fileBuffer.buffer, fileBuffer.byteOffset, fileBuffer.byteLength)
        : Buffer.from(fileBuffer);

    await mkdir(allowedFolder, { recursive: true });
    await writeFile(destPath, bytes, { flag: "wx" });
    return destPath;
}
