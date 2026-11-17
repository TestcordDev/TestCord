/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors, visiuun
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { AudioPlayerInterface, playAudio } from "@api/AudioPlayer";
import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";

import { settings, SoundConfig } from "./settings";

const logger = new Logger("NotificationSounds");
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const fileKey = (id: string) => `NotificationSounds_file_${id}`;
const fileCache = new Map<string, string>();
const fileLoads = new Map<string, Promise<string | null>>();
let generation = 0;
let previewGeneration = 0;
let lastPreview: AudioPlayerInterface | null = null;
export let previewing = false;

export function referencedFileIds() {
    return new Set([...Object.values(settings.store.categories), ...Object.values(settings.store.sounds)]
        .filter(config => config.src.startsWith("f:")).map(config => config.src.slice(2)));
}

export function pruneFileCache() {
    const referenced = referencedFileIds();
    for (const id of fileCache.keys()) if (!referenced.has(id)) fileCache.delete(id);
}

export function loadFile(id: string): Promise<string | null> {
    const cached = fileCache.get(id);
    if (cached) return Promise.resolve(cached);
    const loading = fileLoads.get(id);
    if (loading) return loading;
    const currentGeneration = generation;
    const promise = DataStore.get<string>(fileKey(id)).then(uri => {
        if (uri && currentGeneration === generation && settings.store.files[id] && referencedFileIds().has(id)) fileCache.set(id, uri);
        return uri ?? null;
    }).catch(error => {
        logger.warn("Could not load a sound file.", error);
        return null;
    }).finally(() => {
        if (fileLoads.get(id) === promise) fileLoads.delete(id);
    });
    fileLoads.set(id, promise);
    return promise;
}

export async function addFile(file: File) {
    if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Choose a sound file between 1 byte and 4 MB.");
    if (Object.keys(settings.store.files).length >= 100) throw new Error("Remove a sound before adding more than 100 files.");
    const context = new AudioContext();
    try {
        await context.decodeAudioData(await file.arrayBuffer());
    } catch {
        throw new Error("This file cannot be played. Try MP3, OGG, or WAV.");
    } finally {
        await context.close();
    }
    const uri = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read the sound file."));
        reader.onerror = () => reject(new Error("Could not read the sound file."));
        reader.readAsDataURL(file);
    });
    const id = crypto.randomUUID();
    await DataStore.set(fileKey(id), uri);
    settings.store.files = { ...settings.store.files, [id]: { name: file.name, size: file.size, added: Date.now() } };
    return id;
}

export async function removeFile(id: string) {
    await DataStore.del(fileKey(id));
    for (const key of ["categories", "sounds"] as const) {
        settings.store[key] = Object.fromEntries(Object.entries(settings.store[key]).map(([name, config]) =>
            [name, config.src === `f:${id}` ? { ...config, src: "" } : config]));
    }
    const { [id]: removed, ...files } = settings.store.files;
    settings.store.files = files;
    fileCache.delete(id);
    fileLoads.delete(id);
}

export function resolveSource(src: string): string | null | undefined {
    if (src === "none") return null;
    if (src.startsWith("d:")) return src.slice(2);
    if (src.startsWith("f:")) {
        const id = src.slice(2);
        const cached = fileCache.get(id);
        if (!cached) void loadFile(id);
        return cached;
    }
    return undefined;
}

export function scaledVolume(base: number, config: SoundConfig) {
    return base * Math.max(0, Math.min(100, config.volume)) / 100 * settings.store.masterVolume / 100;
}

export async function preview(config: SoundConfig, fallback = "message1") {
    const currentGeneration = generation;
    const currentPreview = ++previewGeneration;
    const audio = config.src.startsWith("f:") ? await loadFile(config.src.slice(2)) : resolveSource(config.src);
    const volume = scaledVolume(100, config);
    if (currentGeneration !== generation || currentPreview !== previewGeneration || audio === null || volume <= 0) return;
    try {
        lastPreview?.stop();
        previewing = true;
        lastPreview = playAudio(audio ?? fallback, { volume });
    } catch (error) {
        logger.warn("Could not preview the sound.", error);
    } finally {
        previewing = false;
    }
}

export function stopPreview() {
    previewGeneration++;
    try {
        lastPreview?.stop();
    } catch (error) {
        logger.warn("Could not stop the preview.", error);
    }
    lastPreview = null;
}

export function stopAudio() {
    generation++;
    stopPreview();
    fileCache.clear();
    fileLoads.clear();
}
