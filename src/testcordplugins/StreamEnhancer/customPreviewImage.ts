/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

// The chosen image lives in DataStore, not plugin settings: settings are re-normalised on every
// read, and a multi-megabyte data URL there would be re-processed constantly.
const DATASTORE_KEY = "StreamEnhancer_customPreviewImage";
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

let localObjectUrl: string | null = null;
let loadInFlight: Promise<string | null> | null = null;
let loadGeneration = 0;
let loaded = false;
let onLocalPreviewChanged: (() => void) | null = null;

const replaceObjectUrl = (next: string | null) => {
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    localObjectUrl = next;
};

export const getLocalPreviewUrl = () => localObjectUrl;

// The cover refresh re-reads the source whenever this changes, so a load that lands
// after startup still reaches the cover.
export const setLocalPreviewChangeListener = (listener: () => void) => {
    onLocalPreviewChanged = listener;
};

export const loadLocalPreview = async () => {
    const generation = ++loadGeneration;
    const blob = await DataStore.get<Blob>(DATASTORE_KEY);
    if (generation !== loadGeneration) return localObjectUrl;
    loaded = true;
    replaceObjectUrl(blob ? URL.createObjectURL(blob) : null);
    onLocalPreviewChanged?.();
    return localObjectUrl;
};

// Single-flight load for callers that need the file now and do not have it yet.
export const requestLocalPreview = () => {
    if (loadInFlight || loaded) return;
    const pending = loadLocalPreview()
        .catch(() => null)
        .finally(() => { if (loadInFlight === pending) loadInFlight = null; });
    loadInFlight = pending;
};

export const saveLocalPreview = async (file: File) => {
    if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
    if (file.size > MAX_IMAGE_BYTES) throw new Error("Image is larger than 25 MB.");

    const generation = ++loadGeneration;
    await DataStore.set(DATASTORE_KEY, file);
    if (generation !== loadGeneration) return localObjectUrl;
    return loadLocalPreview();
};

export const clearLocalPreview = async () => {
    const generation = ++loadGeneration;
    await DataStore.del(DATASTORE_KEY);
    if (generation !== loadGeneration) return;
    loaded = true;
    replaceObjectUrl(null);
};

export const releaseLocalPreview = () => {
    loadGeneration++;
    loadInFlight = null;
    loaded = false;
    onLocalPreviewChanged = null;
    replaceObjectUrl(null);
};
