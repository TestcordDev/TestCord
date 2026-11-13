/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get, set } from "@api/DataStore";
import { findByCodeLazy } from "@webpack";

const KEY = "ScattrdCustomSounds";
const META_KEY = "ScattrdCustomSounds_meta";
const AudioPlayerCtor = findByCodeLazy("could not play audio");

export interface PreprocessAudioData { audio: string; volume: number; speed: number; type: string; }
export interface PreviewHandle { stop(): void; volume: number; }
export interface StoredAudioFile { id: string; name: string; type: string; buffer: ArrayBuffer; dataUri: string; }
export interface ExportedAudioFile { id: string; name: string; type: string; dataUri: string; }

export interface AudioPlayer {
    preprocessDataOriginal: PreprocessAudioData; preprocessDataCurrent: PreprocessAudioData; preprocessDataPrevious: PreprocessAudioData | null;
    audio: string; _audio: null | Promise<HTMLAudioElement>; _volume: number; _speed: number; type: string;
    persistent: boolean; preload: boolean; outputChannel: string; onEnded?: () => void; onError?: (error: any) => void;
    processAudio(): void; destroyAudio(): void; ensureAudio(): Promise<HTMLAudioElement>; play(): void; stop(): void;
}

export const dataUriCache = new Map<string, string>();

export function playAudio(audio: string, opts: { volume?: number; } = {}): PreviewHandle {
    const p: AudioPlayer = new AudioPlayerCtor(opts, audio, null, null, "default");
    p.play();
    return {
        stop: () => p.stop(),
        get volume() { return p._volume * 100; },
        set volume(v: number) { p.preprocessDataOriginal.volume = Math.max(0, v / 100); p.processAudio(); }
    };
}

async function hashBuffer(buffer: ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function generateDataURI(buffer: ArrayBuffer, type: string): Promise<string> {
    const blob = new Blob([new Uint8Array(buffer)], { type: type || "audio/mpeg" });
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(blob);
    });
}

function dataUriToArrayBuffer(dataUri: string): ArrayBuffer | null {
    const i = dataUri.indexOf(",");
    if (i === -1 || !dataUri.slice(0, i).includes(";base64")) return null;
    try {
        const bin = atob(dataUri.slice(i + 1));
        const bytes = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
        return bytes.buffer;
    } catch { return null; }
}

export async function getAllAudio(): Promise<Record<string, StoredAudioFile>> {
    return (await get(KEY)) ?? {};
}

export async function getAudioMeta(): Promise<Record<string, string>> {
    const cachedMeta = await get<Record<string, string>>(META_KEY);
    if (cachedMeta && typeof cachedMeta === "object") return cachedMeta;
    const meta: Record<string, string> = {};
    for (const [id, f] of Object.entries(await getAllAudio())) meta[id] = f.name;
    await set(META_KEY, meta);
    return meta;
}

export async function saveAudio(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const id = await hashBuffer(buffer);
    const dataUri = await generateDataURI(buffer, file.type);
    const all = (await get(KEY)) ?? {};
    all[id] = { id, name: file.name, type: file.type, buffer, dataUri };
    await set(KEY, all);
    const meta = (await get<Record<string, string>>(META_KEY)) ?? {};
    meta[id] = file.name;
    await set(META_KEY, meta);
    return id;
}

export async function deleteAudio(id: string): Promise<void> {
    const all = await getAllAudio();
    delete all[id];
    await set(KEY, all);
    const meta = await get<Record<string, string>>(META_KEY);
    if (meta && id in meta) {
        delete meta[id];
        await set(META_KEY, meta);
    }
    dataUriCache.delete(id);
}

const inflightCacheLoads = new Map<string, Promise<string | null>>();

export async function ensureDataURICached(fileId: string): Promise<string | null> {
    if (dataUriCache.has(fileId)) return dataUriCache.get(fileId)!;
    const existing = inflightCacheLoads.get(fileId);
    if (existing) return existing;
    const promise = (async () => {
        try {
            const e = (await getAllAudio())[fileId];
            if (e?.dataUri) { dataUriCache.set(fileId, e.dataUri); return e.dataUri; }
            if (e?.buffer instanceof ArrayBuffer) {
                const dataUri = await generateDataURI(e.buffer, e.type);
                const cur = await getAllAudio();
                if (cur[fileId]) { cur[fileId].dataUri = dataUri; await set(KEY, cur); }
                dataUriCache.set(fileId, dataUri);
                return dataUri;
            }
        } catch (e) { console.error("[CustomSounds]", e); }
        return null;
    })();
    inflightCacheLoads.set(fileId, promise);
    try {
        return await promise;
    } finally {
        inflightCacheLoads.delete(fileId);
    }
}

export async function ensureManyDataURIsCached(fileIds: Iterable<string>): Promise<void> {
    const missing = [...fileIds].filter(id => id && !dataUriCache.has(id));
    if (missing.length === 0) return;
    try {
        const all = await getAllAudio();
        let mutated = false;
        for (const id of missing) {
            const e = all[id];
            if (!e) continue;
            if (e.dataUri) {
                dataUriCache.set(id, e.dataUri);
            } else if (e.buffer instanceof ArrayBuffer) {
                const dataUri = await generateDataURI(e.buffer, e.type);
                e.dataUri = dataUri;
                dataUriCache.set(id, dataUri);
                mutated = true;
            }
        }
        if (mutated) await set(KEY, all);
    } catch (e) {
        console.error("[CustomSounds]", e);
    }
}

export async function importAudio(data: ExportedAudioFile): Promise<string | null> {
    const buffer = data.dataUri ? dataUriToArrayBuffer(data.dataUri) : null;
    if (!buffer) return null;
    const id = await hashBuffer(buffer);
    const name = data.name || "Imported";
    const all = (await get(KEY)) ?? {};
    all[id] = { id, name, type: data.type || "audio/mpeg", buffer, dataUri: data.dataUri };
    await set(KEY, all);
    const meta = (await get<Record<string, string>>(META_KEY)) ?? {};
    meta[id] = name;
    await set(META_KEY, meta);
    return id;
}
