/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const ENGINES = {
    qwant: { label: "Qwant", url: "https://www.qwant.com/" },
    searloc: { label: "Searloc", url: "https://searloc.org/" },
    araa: { label: "Araa", url: "https://araa.extravi.dev/" },
    degoog: { label: "Degoog", url: "https://degoog.org/" },
    heexy: { label: "Heexy", url: "https://heexy.org/" }
} as const;
export const BROWSERLEAKS_URL = "https://browserleaks.com/";
export interface BrowserOptions {
    searchEngine: keyof typeof ENGINES;
    hardenFingerprinting: boolean;
    blockTrackers: boolean;
    antiPopups: boolean;
}
export interface NativeResult { success: boolean; error?: string; }

const TRACKER_HOSTS = [
    "adservice.google.com", "analytics.google.com", "connect.facebook.net", "doubleclick.net",
    "facebook.com", "facebook.net", "google-analytics.com", "googlesyndication.com", "googletagmanager.com",
    "hotjar.com", "matomo.cloud", "newrelic.com", "scorecardresearch.com", "sentry.io"
];
const POPUP_HOSTS = [
    "adnxs.com", "adsterra.com", "clickadu.com", "onclickads.net", "popads.net", "popcash.net",
    "propellerads.com", "pushy.me", "revcontent.com", "taboola.com", "trafficjunky.net", "zedo.com"
];
const OPTION_KEYS = ["searchEngine", "hardenFingerprinting", "blockTrackers", "antiPopups"];

export function parseOptions(value: unknown): BrowserOptions | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    if (Object.keys(raw).some(key => !OPTION_KEYS.includes(key)) || OPTION_KEYS.some(key => !Object.hasOwn(raw, key))) return null;
    if (typeof raw.searchEngine !== "string" || !Object.hasOwn(ENGINES, raw.searchEngine)) return null;
    if (typeof raw.hardenFingerprinting !== "boolean" || typeof raw.blockTrackers !== "boolean" || typeof raw.antiPopups !== "boolean") return null;
    return { searchEngine: raw.searchEngine as BrowserOptions["searchEngine"], hardenFingerprinting: raw.hardenFingerprinting, blockTrackers: raw.blockTrackers, antiPopups: raw.antiPopups };
}

export function safeUrl(value: unknown): string | null {
    if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u0020\u007f]/.test(value)) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    } catch { return null; }
}

export function blockedHost(value: string, popups = false) {
    const url = safeUrl(value);
    if (!url) return true;
    const host = new URL(url).hostname;
    return [...TRACKER_HOSTS, ...(popups ? POPUP_HOSTS : [])].some(root => host === root || host.endsWith(`.${root}`));
}

export function removeHeader(headers: Record<string, unknown>, name: string) {
    for (const key of Object.keys(headers)) if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
}
