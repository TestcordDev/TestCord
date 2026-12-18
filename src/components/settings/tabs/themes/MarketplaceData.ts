/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isValidThemeContentType, normalizeOnlineThemeUrl } from "@shared/themeLinks";

export const THEMES_API_URL = "https://themes.equicord.org/api/themes";
export const THEME_RAW_API_URL = "https://themes.equicord.org/api";
const SNAPSHOT_URL = "https://raw.githubusercontent.com/Equicord/Equithemes.org/master/themes.json";

export interface MarketplaceItem {
    id: number;
    name: string;
    type: string;
    description: string;
    author: {
        discord_snowflake: string;
        discord_name: string;
        github_name: string;
    };
    tags: string[];
    thumbnail_url: string;
    release_date: string;
    content: string;
    source: string;
    likes: number;
    downloads: number;
}

let cachedPromise: Promise<MarketplaceItem[]> | null = null;
let snapshotPromise: Promise<MarketplaceItem[]> | null = null;

async function fetchCatalog(url: string): Promise<MarketplaceItem[]> {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!data || typeof data !== "object") throw new Error("Invalid marketplace catalog.");
    const items: MarketplaceItem[] = Object.values(data);
    if (items.some(item => !Number.isSafeInteger(item?.id) || typeof item?.name !== "string")) {
        throw new Error("Invalid marketplace catalog.");
    }
    return items;
}

function fetchSnapshot(): Promise<MarketplaceItem[]> {
    return snapshotPromise ??= fetchCatalog(SNAPSHOT_URL).then(items => {
        const byId = new Map<number, MarketplaceItem | null>();
        for (const item of items) byId.set(item.id, byId.has(item.id) ? null : item);
        return [...byId.values()].filter(item => item !== null);
    }).catch(error => {
        snapshotPromise = null;
        throw error;
    });
}

export function fetchMarketplaceCatalog(): Promise<MarketplaceItem[]> {
    return cachedPromise ??= fetchCatalog(THEMES_API_URL).catch(async () => {
        try {
            return await fetchSnapshot();
        } catch (cause) {
            throw new Error("The Equicord Theme Library is unavailable right now.", { cause });
        } finally {
            cachedPromise = null;
        }
    });
}

export function getItemLink(id: number): string {
    return `${THEME_RAW_API_URL}/${id}`;
}

export function parseMarketplaceId(link: string): number | null {
    const match = /^https:\/\/themes\.equicord\.org\/api\/(?:themes\/)?(\d+)\/?(?:[?#].*)?$/.exec(link.trim());
    const id = Number(match?.[1]);
    return Number.isSafeInteger(id) ? id : null;
}

export function decodeThemeContent(content: string): string {
    try {
        return new TextDecoder().decode(Uint8Array.from(atob(content), char => char.charCodeAt(0)));
    } catch {
        return content;
    }
}

export async function fetchMarketplaceCss(id: number): Promise<{ css: string; fromSnapshot: boolean; }> {
    const live = await fetch(getItemLink(id), { signal: AbortSignal.timeout(8_000) })
        .then(async res => ({ status: res.status, css: res.ok ? await res.text() : null }))
        .catch(() => null);
    if (live?.css != null) return { css: live.css, fromSnapshot: false };
    if (!live || live.status >= 500) {
        const item = (await fetchSnapshot()).find(item => item.id === id);
        if (item?.content) return { css: decodeThemeContent(item.content), fromSnapshot: true };
    }
    throw new Error("Could not load the theme from the Equicord Theme Library.");
}

export async function fetchOnlineThemeCss(link: string): Promise<string> {
    const normalizedLink = normalizeOnlineThemeUrl(link);
    const id = parseMarketplaceId(normalizedLink);
    if (id !== null) return (await fetchMarketplaceCss(id)).css;

    if (typeof VencordNative !== "undefined" && (typeof IS_WEB === "undefined" || !IS_WEB) && VencordNative.themes?.fetchOnlineTheme) {
        const result = await VencordNative.themes.fetchOnlineTheme(normalizedLink);
        if (!result.ok) {
            throw new Error(result.status ? `HTTP ${result.status}` : (result.statusText || "Failed to fetch theme"));
        }
        if (!isValidThemeContentType(result.contentType, result.css)) {
            throw new Error("Not a CSS file. Remember to use the raw link!");
        }
        return result.css ?? "";
    }

    const res = await fetch(normalizedLink);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
}

export function slugifyMarketplaceName(name: string): string {
    return (name || "custom").replace(/[^a-z0-9]/gi, "-").toLowerCase();
}
