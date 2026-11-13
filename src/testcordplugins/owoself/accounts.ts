/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";

export interface OwoProfile {
    id: string;
    name: string;
    userId: string;
    channels: string[];
    enabled: boolean;
}

const PROFILES_KEY = "OwoSelf_profiles";

export function decodeTokenUserId(input: string): string {
    const clean = input.trim();
    if (!clean || clean.includes(" ") || clean.includes("\n")) return "";
    if (/^\d{15,25}$/.test(clean)) return clean;
    if (clean.startsWith("mfa.")) return "";
    const first = clean.split(".")[0];
    if (!first) return "";
    try {
        const padded = first + "=".repeat((4 - (first.length % 4)) % 4);
        const decoded = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
        return /^\d{15,25}$/.test(decoded) ? decoded : "";
    } catch {
        return "";
    }
}

export function parseChannelList(raw: string): string[] {
    return raw
        .split(/[\s,]+/)
        .map(s => s.trim())
        .filter(s => /^\d{10,25}$/.test(s));
}

export function newProfileId(): string {
    return `px_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(36)}`;
}

function sanitizeProfile(raw: OwoProfile & { token?: string }): OwoProfile {
    const userId = typeof raw.userId === "string" && /^\d{15,25}$/.test(raw.userId)
        ? raw.userId
        : (typeof raw.token === "string" ? decodeTokenUserId(raw.token) : "");
    return {
        id: raw.id,
        name: typeof raw.name === "string" ? raw.name : "Account",
        userId,
        channels: Array.isArray(raw.channels) ? raw.channels.filter(c => typeof c === "string" && /^\d{10,25}$/.test(c)) : [],
        enabled: Boolean(raw.enabled)
    };
}

export async function getProfiles(): Promise<OwoProfile[]> {
    const stored = await DataStore.get<Array<OwoProfile & { token?: string }>>(PROFILES_KEY);
    if (!Array.isArray(stored)) return [];
    const valid = stored.filter(p => p && typeof p.id === "string");
    const hadLegacyToken = valid.some(p => "token" in p);
    const cleaned = valid.map(sanitizeProfile);
    if (hadLegacyToken) {
        await saveProfiles(cleaned);
    }
    return cleaned;
}

export async function saveProfiles(profiles: OwoProfile[]): Promise<void> {
    const seen = new Set<string>();
    const deduped: OwoProfile[] = [];
    for (const p of profiles) {
        if (!p || seen.has(p.id)) continue;
        seen.add(p.id);
        deduped.push(sanitizeProfile(p));
    }
    await DataStore.set(PROFILES_KEY, deduped);
}

export async function upsertProfile(profile: OwoProfile): Promise<OwoProfile[]> {
    const profiles = await getProfiles();
    const clean = sanitizeProfile(profile);
    const idx = profiles.findIndex(p => p.id === clean.id);
    if (idx >= 0) profiles[idx] = clean;
    else profiles.push(clean);
    await saveProfiles(profiles);
    return profiles;
}

export async function deleteProfile(id: string): Promise<OwoProfile[]> {
    const profiles = (await getProfiles()).filter(p => p.id !== id);
    await saveProfiles(profiles);
    return profiles;
}

export function pickActiveProfile(profiles: OwoProfile[], currentUserId: string): OwoProfile | null {
    if (!currentUserId) return null;
    const enabled = profiles.filter(p => p.enabled);
    if (enabled.length === 0) return null;
    return enabled.find(p => p.userId !== "" && p.userId === currentUserId) ?? null;
}

export function resolveChannels(profile: OwoProfile | null, fallbackRaw: string, hasConfiguredProfiles = false): string[] {
    if (profile && profile.channels.length > 0) return profile.channels;
    if (hasConfiguredProfiles && !profile) return [];
    return parseChannelList(fallbackRaw);
}
