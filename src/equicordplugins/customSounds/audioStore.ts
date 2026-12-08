/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get, set } from "@api/DataStore";

const STORAGE_KEY = "ScattrdCustomSounds";

export interface StoredAudioFile {
    id: string;
    name: string;
    buffer: ArrayBuffer;
    type: string;
    dataUri?: string;
}

export interface ExportedAudioFile {
    id: string;
    name: string;
    type: string;
    dataUri: string;
}

export async function importAudioFiles(files: unknown[]): Promise<Map<string, string>> {
    const decoded = files.map(file => {
        if (!file || typeof file !== "object" || !("id" in file) || typeof file.id !== "string" || !file.id
            || !("name" in file) || typeof file.name !== "string" || !file.name
            || !("dataUri" in file) || typeof file.dataUri !== "string"
            || !("type" in file) || typeof file.type !== "string") {
            throw new Error("Invalid audio file in backup.");
        }
        const match = /^data:(?:audio\/[\w.+-]+|video\/(?:mp4|webm)|application\/(?:ogg|octet-stream));base64,([A-Za-z0-9+/]*={0,2})$/.exec(file.dataUri);
        if (!match) throw new Error("Invalid audio data in backup.");
        const binary = atob(match[1]);
        if (!binary.length) throw new Error("Empty audio file in backup.");
        const { buffer } = Uint8Array.from(binary, c => c.charCodeAt(0));
        return { oldId: file.id, name: file.name, type: file.type, dataUri: file.dataUri, buffer };
    });
    if (new Set(decoded.map(file => file.oldId)).size !== decoded.length) {
        throw new Error("Duplicate audio file IDs in backup.");
    }

    const imported = await Promise.all(decoded.map(async ({ oldId, ...file }) => {
        const digest = await crypto.subtle.digest("SHA-256", file.buffer);
        const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        return { oldId, file: { ...file, id } };
    }));
    const remap = new Map<string, string>();
    if (imported.length) {
        const current = { ...await getAllAudio() };
        for (const { oldId, file } of imported) {
            current[file.id] = file;
            remap.set(oldId, file.id);
        }
        await set(STORAGE_KEY, current);
    }
    return remap;
}

export async function saveAudio(file: File): Promise<string> {
    const id = crypto.randomUUID();
    const buffer = await file.arrayBuffer();

    const dataUri = await generateDataURI(buffer, file.type, file.name);

    const current = (await get(STORAGE_KEY)) ?? {};
    current[id] = {
        id,
        name: file.name,
        buffer,
        type: file.type,
        dataUri
    };
    await set(STORAGE_KEY, current);
    return id;
}

export async function getAllAudio(): Promise<Record<string, StoredAudioFile>> {
    return (await get(STORAGE_KEY)) ?? {};
}

async function generateDataURI(buffer: ArrayBuffer, type: string, name: string): Promise<string> {
    try {
        let mimeType = type || "audio/mpeg";

        if (!mimeType || mimeType === "application/octet-stream") {
            if (name) {
                const extension = name.split(".").pop()?.toLowerCase();
                switch (extension) {
                    case "ogg": mimeType = "audio/ogg"; break;
                    case "mp3": mimeType = "audio/mpeg"; break;
                    case "wav": mimeType = "audio/wav"; break;
                    case "m4a":
                    case "mp4": mimeType = "audio/mp4"; break;
                    case "flac": mimeType = "audio/flac"; break;
                    case "aac": mimeType = "audio/aac"; break;
                    case "webm": mimeType = "audio/webm"; break;
                    case "wma": mimeType = "audio/x-ms-wma"; break;
                    default: mimeType = "audio/mpeg";
                }
            }
        }

        const uint8Array = new Uint8Array(buffer);
        const blob = new Blob([uint8Array], { type: mimeType });

        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (error) {
        console.error("[CustomSounds] Error generating data URI:", error);

        const uint8Array = new Uint8Array(buffer);
        let binary = "";
        const chunkSize = 8192;

        for (let i = 0; i < uint8Array.length; i += chunkSize) {
            const chunk = uint8Array.slice(i, i + chunkSize);
            binary += String.fromCharCode(...chunk);
        }

        const base64 = btoa(binary);
        return `data:${type || "audio/mpeg"};base64,${base64}`;
    }
}

export async function getAudioDataURI(id: string): Promise<string | undefined> {
    const all = await getAllAudio();
    const entry = all[id];
    if (!entry) return undefined;

    if (entry.dataUri) {
        return entry.dataUri;
    }

    console.log(`[CustomSounds] No cached data URI for ${id}, generating...`);
    const dataUri = await generateDataURI(entry.buffer, entry.type, entry.name);

    const current = await getAllAudio();
    current[id].dataUri = dataUri;
    await set(STORAGE_KEY, current);

    return dataUri;
}

export async function deleteAudio(id: string): Promise<void> {
    const all = await getAllAudio();
    delete all[id];
    await set(STORAGE_KEY, all);
}
