/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, type IpcMainInvokeEvent } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import { basename, join, normalize } from "path";

export async function readRecording(_: IpcMainInvokeEvent, filePath: string) {
    if (typeof filePath !== "string" || !filePath) return null;
    filePath = normalize(filePath);
    const filename = basename(filePath);
    const discordBaseDir = normalize(app.getPath("userData") + "/");

    if (!/^\d*recording\.ogg$/.test(filename) || !filePath.startsWith(discordBaseDir)) {
        return null;
    }

    try {
        const content = await readFile(filePath);
        return new Uint8Array(content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength));
    } catch {
        return null;
    }
}

export async function saveRecording(_: IpcMainInvokeEvent, fileBuffer: ArrayBuffer, folder: string, filename: string) {
    const resolvedFolder = normalize((typeof folder === "string" && folder.trim()) || app.getPath("downloads"));
    const safeFilename = basename(normalize(filename));

    if (!fileBuffer || !resolvedFolder || !safeFilename) {
        throw new Error("Invalid path");
    }

    const destPath = join(resolvedFolder, safeFilename);
    await mkdir(resolvedFolder, { recursive: true });
    await writeFile(destPath, Buffer.from(fileBuffer));
    return destPath;
}
