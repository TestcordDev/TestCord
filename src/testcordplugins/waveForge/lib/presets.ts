/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get, set } from "@api/DataStore";

const KEY = "WaveForge_presets";
const MAX_PRESETS = 40;

export interface WaveformPreset {
    id: string;
    name: string;
    bins: number[];
}

function isPreset(v: any): v is WaveformPreset {
    return v && typeof v.id === "string" && typeof v.name === "string" && Array.isArray(v.bins) && v.bins.every((n: unknown) => typeof n === "number");
}

export async function loadPresets(): Promise<WaveformPreset[]> {
    try {
        const stored = await get(KEY);
        return Array.isArray(stored) ? stored.filter(isPreset) : [];
    } catch {
        return [];
    }
}

export async function addPreset(name: string, bins: Uint8Array): Promise<WaveformPreset[]> {
    const list = await loadPresets();
    const next = [...list, { id: `${Date.now()}`, name: name.trim().slice(0, 24) || "Untitled", bins: Array.from(bins) }].slice(-MAX_PRESETS);
    await set(KEY, next);
    return next;
}

export async function removePreset(id: string): Promise<WaveformPreset[]> {
    const next = (await loadPresets()).filter(p => p.id !== id);
    await set(KEY, next);
    return next;
}
