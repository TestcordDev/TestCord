/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const BASE_URL = "https://www.pinterest.com";
const BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const USER_AGENT = "Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/61.0.3163.100 Safari/537.36";
const MEDIA_HOSTS = new Set(["i.pinimg.com", "s.pinimg.com", "v.pinimg.com", "v1.pinimg.com"]);
const SESSION_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 4;
const MAX_MEDIA_BYTES = 60 * 1024 * 1024;

const ALLOWED_MEDIA_MIMES: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "video/mp4": "mp4",
    "video/webm": "webm"
};

function isAllowedMediaHost(hostname: string) {
    return MEDIA_HOSTS.has(hostname.toLowerCase());
}

function isAllowedPinterestWebHost(hostname: string) {
    const host = hostname.toLowerCase();
    return host === "pinterest.com" || host === "www.pinterest.com";
}

interface PinterestGuide {
    label: string;
    query: string;
}

interface PinterestImageResult {
    id: string;
    title: string;
    description: string;
    url: string;
    width: number;
    height: number;
    dominantColor: string | null;
    pinterestUrl: string | null;
    isGif: boolean;
}

interface PinterestSearchPayload {
    query: string;
    guides: PinterestGuide[];
    results: PinterestImageResult[];
    bookmark: string[] | null;
}

type MediaFilter = "ALL" | "GIFS" | "STATIC";
type SearchTarget = "IMAGE" | "AVATAR" | "BANNER";

interface PinterestSearchImage {
    width?: number;
    height?: number;
    url?: string;
}

interface PinterestSearchPin {
    id?: string;
    type?: string;
    title?: string;
    grid_title?: string;
    description?: string;
    dominant_color?: string;
    link?: string | null;
    images?: Record<string, PinterestSearchImage>;
    videos?: unknown;
    video_list?: unknown;
}

interface PinterestGuideEntry {
    type?: string;
    action?: {
        search_query?: string;
    };
    display?: {
        display_text?: string;
    };
}

interface PinterestSearchJson {
    resource_response?: {
        bookmark?: string[];
        data?: {
            results?: PinterestSearchPin[];
            guides?: PinterestGuideEntry[];
        };
    };
}

function getSetCookie(response: Response) {
    const headers = response.headers as Headers & {
        getSetCookie?: () => string[];
    };

    const values = headers.getSetCookie?.() ?? [];
    if (values.length) return values;

    const merged = response.headers.get("set-cookie");
    if (!merged) return [];

    return merged.split(/,(?=[^;,]+=)/g);
}

function buildSearchUrl(query: string, pageSize: number, bookmarks: string[] = []) {
    const endpoint = new URL("/resource/BaseSearchResource/get/", BASE_URL);
    const sourceUrl = `/search/pins/?q=${encodeURIComponent(query)}&rs=typed`;
    const data = {
        options: {
            appliedProductFilters: "---",
            auto_correction_disabled: false,
            bookmarks,
            page_size: pageSize,
            query,
            redux_normalize_feed: true,
            rs: "typed",
            scope: "pins",
            source_url: sourceUrl
        },
        context: {}
    };

    endpoint.searchParams.set("source_url", sourceUrl);
    endpoint.searchParams.set("data", JSON.stringify(data));
    endpoint.searchParams.set("_", `${Date.now()}`);

    return endpoint.toString();
}

function normalizeGuide(entry: PinterestGuideEntry): PinterestGuide | null {
    const label = entry.display?.display_text?.trim();
    const query = entry.action?.search_query?.trim();

    if (!label || !query) return null;
    return { label, query };
}

function normalizePin(entry: PinterestSearchPin): PinterestImageResult | null {
    if (entry.type !== "pin" || entry.videos || entry.video_list) return null;

    const image = entry.images?.orig ?? entry.images?.["736x"] ?? entry.images?.["474x"] ?? entry.images?.["236x"];
    if (!image?.url || !image.width || !image.height || !entry.id) return null;

    return {
        id: entry.id,
        title: entry.title?.trim() || entry.grid_title?.trim() || "",
        description: entry.description?.trim() || "",
        url: image.url,
        width: image.width,
        height: image.height,
        dominantColor: entry.dominant_color ?? null,
        pinterestUrl: entry.link ?? null,
        isGif: image.url.endsWith(".gif")
    };
}

function isSearchPayload(value: unknown): value is PinterestSearchJson {
    return typeof value === "object" && value !== null;
}

function getSearchQuery(query: string, mediaFilter: MediaFilter, target: SearchTarget) {
    let finalQuery = query.trim();

    if (target === "AVATAR" && !/\b(avatar|icon|pfp)\b/i.test(finalQuery)) {
        finalQuery = `${finalQuery} avatar icon`;
    } else if (target === "BANNER" && !/\bbanner\b/i.test(finalQuery)) {
        finalQuery = `${finalQuery} banner`;
    }

    if (mediaFilter === "GIFS" && !/\bgif\b/i.test(finalQuery)) {
        finalQuery = `${finalQuery} gif`;
    }

    return finalQuery;
}

function getTargetRank(pin: PinterestImageResult, target: SearchTarget) {
    if (target === "IMAGE") return 0;

    const ratio = pin.width / pin.height;

    if (target === "BANNER") {
        if (ratio >= 1.6) return 0;
        if (ratio >= 1.3) return 1;
        if (ratio >= 1) return 2;
        return 3;
    }

    if (target === "AVATAR") {
        if (ratio >= 0.8 && ratio <= 1.2) return 0;
        if (ratio >= 0.65 && ratio <= 1.35) return 1;
        if (ratio > 1.35) return 2;
        return 3;
    }
    return 0;
}

let cachedSession: { cookie: string; createdAt: number; } | null = null;
let sessionRequest: Promise<string> | null = null;

async function fetchWithin(url: string | URL, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

async function initializeSession(): Promise<string> {
    let url = new URL(BASE_URL);
    const collectedCookies: string[] = [];
    let homeResponse: Response | null = null;

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        homeResponse = await fetchWithin(url, {
            headers: {
                "User-Agent": USER_AGENT
            },
            redirect: "manual"
        });
        for (const cookie of getSetCookie(homeResponse)) {
            const pair = cookie.split(";", 1)[0]?.trim();
            if (pair) collectedCookies.push(pair);
        }
        if (![301, 302, 303, 307, 308].includes(homeResponse.status)) break;
        if (redirects === MAX_REDIRECTS) throw new Error("Could not initialize Pinterest search.");
        const location = homeResponse.headers.get("location");
        if (!location) throw new Error("Could not initialize Pinterest search.");
        url = new URL(location, url);
        if (url.protocol !== "https:" || !isAllowedPinterestWebHost(url.hostname)) {
            throw new Error("Invalid Pinterest session redirect.");
        }
        homeResponse = null;
    }

    if (!homeResponse?.ok) throw new Error("Could not initialize Pinterest search.");

    const cookie = collectedCookies.join("; ");
    if (!cookie) throw new Error("Could not initialize Pinterest cookies.");

    cachedSession = { cookie, createdAt: Date.now() };
    return cookie;
}

async function getSessionCookie(): Promise<string> {
    if (cachedSession && Date.now() - cachedSession.createdAt < SESSION_TTL_MS) {
        return cachedSession.cookie;
    }
    if (sessionRequest) return sessionRequest;
    sessionRequest = initializeSession();
    try {
        return await sessionRequest;
    } finally {
        sessionRequest = null;
    }
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    const declared = Number(response.headers.get("content-length") || 0);
    if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => { });
        throw new Error("Pinterest media is too large to download.");
    }

    if (!response.body) {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > maxBytes) throw new Error("Pinterest media is too large to download.");
        return new Uint8Array(buffer);
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value?.byteLength) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => { });
                throw new Error("Pinterest media is too large to download.");
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

export async function search(
    _: unknown,
    rawQuery: string,
    rawLimit = 30,
    mediaFilter: MediaFilter = "ALL",
    bookmarks: string[] = [],
    target: SearchTarget = "IMAGE"
): Promise<PinterestSearchPayload> {
    const query = getSearchQuery(rawQuery.trim(), mediaFilter, target);
    const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 30));

    if (!query) throw new Error("Search query is required.");

    const cookieHeader = await getSessionCookie();

    const response = await fetchWithin(buildSearchUrl(query, limit, bookmarks), {
        headers: {
            "User-Agent": USER_AGENT,
            "X-Requested-With": "XMLHttpRequest",
            "x-pinterest-pws-handler": "www/pin/[id].js",
            Cookie: cookieHeader
        },
        redirect: "manual"
    });

    if (!response.ok) {
        cachedSession = null;
        throw new Error(`Pinterest search failed with HTTP ${response.status}.`);
    }

    const json = await response.json() as unknown;
    if (!isSearchPayload(json)) throw new Error("Pinterest returned an invalid response.");

    const results = json.resource_response?.data?.results ?? [];
    const guides = (json.resource_response?.data?.guides ?? [])
        .map(normalizeGuide)
        .filter((guide): guide is PinterestGuide => guide !== null)
        .slice(0, 8);

    return {
        query,
        guides,
        results: results
            .map(normalizePin)
            .filter((pin): pin is PinterestImageResult => pin !== null)
            .filter(pin => mediaFilter !== "STATIC" || !pin.isGif)
            .filter(pin => mediaFilter !== "GIFS" || pin.isGif)
            .sort((a, b) => getTargetRank(a, target) - getTargetRank(b, target))
            .slice(0, limit),
        bookmark: json.resource_response?.bookmark?.length ? json.resource_response.bookmark : null
    };
}

export async function fetchMedia(_: unknown, rawUrl: string) {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error("Invalid Pinterest media URL.");
    }
    if (url.protocol !== "https:" || !isAllowedMediaHost(url.hostname)) {
        throw new Error("Invalid Pinterest media URL.");
    }

    let response: Response | null = null;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
        response = await fetchWithin(url, {
            headers: {
                Accept: "image/avif,image/webp,image/gif,image/png,image/jpeg,video/mp4,video/webm",
                "User-Agent": BROWSER_USER_AGENT
            },
            redirect: "manual"
        });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        if (redirects === MAX_REDIRECTS) throw new Error("Too many Pinterest media redirects.");
        const location = response.headers.get("location");
        if (!location) throw new Error("Media redirect is missing its destination.");
        try {
            url = new URL(location, url);
        } catch {
            throw new Error("Invalid Pinterest media redirect.");
        }
        if (url.protocol !== "https:" || !isAllowedMediaHost(url.hostname)) {
            throw new Error("Invalid Pinterest media redirect.");
        }
        response = null;
    }

    if (!response?.ok) throw new Error(`Failed to fetch Pinterest media with HTTP ${response?.status ?? "redirect"}.`);

    const rawMime = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
    const contentType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
    const ext = ALLOWED_MEDIA_MIMES[contentType];
    if (!ext) throw new Error("Unsupported Pinterest media type.");

    const bytes = await readBodyWithLimit(response, MAX_MEDIA_BYTES);
    const pathname = url.pathname.split("/").pop() || "pinterest-image";
    const filename = pathname.includes(".") ? pathname : `${pathname}.${ext}`;
    const data = bytes.buffer;
    const dataUrl = `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`;

    return {
        data,
        dataUrl,
        type: contentType,
        filename
    };
}
