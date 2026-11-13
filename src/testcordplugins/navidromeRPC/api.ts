/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import md5 from "md5";

import { settings } from ".";

const CLIENT = "Testcord";
const API_VERSION = "1.16.1";

/** Discord application the activity is registered under. */
export const APPLICATION_ID = "1396969056136986775";

const PASSWORD_KEY = "NavidromeRPC_password";
/** the previous build kept this in localStorage under this exact key */
const LEGACY_PASSWORD_KEY = "vc-navidrome-rpc-password";

const FORBIDDEN_CREDENTIAL_PARAMS = [
    "u", "p", "t", "s", "jwt", "token", "password", "api_key", "apikey", "auth"
];

export interface NowPlaying {
    id: string;
    title: string;
    artists: string[];
    album: string;
    albumArtist: string;
    duration: number;
    minutesAgo: number;
    coverId: string | null;
}

export async function getPassword() {
    const stored = await DataStore.get(PASSWORD_KEY);
    if (stored) return stored;

    const legacy = window.localStorage.getItem(LEGACY_PASSWORD_KEY);
    if (legacy) {
        await DataStore.set(PASSWORD_KEY, legacy);
        window.localStorage.removeItem(LEGACY_PASSWORD_KEY);
    }

    return legacy ?? "";
}

export function setPassword(password: string) {
    return DataStore.set(PASSWORD_KEY, password);
}

function hex(bytes: Uint8Array) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function authParams(): Promise<Record<string, string>> {
    const password = await getPassword();
    const randomBytes = new Uint8Array(8);
    crypto.getRandomValues(randomBytes);
    const salt = hex(randomBytes);
    return {
        u: settings.plain.username,
        t: md5(password + salt),
        s: salt
    };
}

function endpoint(path: string) {
    return new URL(`/rest${path}`, settings.plain.serverURL);
}

async function call<T>(path: string, extraParams: Record<string, string> = {}): Promise<T> {
    const url = endpoint(path);
    const auth = await authParams();
    url.search = new URLSearchParams({
        ...auth,
        v: API_VERSION,
        c: CLIENT,
        f: "json",
        ...extraParams
    }).toString();

    const response = await fetch(url.href);
    if (!response.ok) throw new Error(`Navidrome said ${response.status}`);

    const body = await response.json() as { "subsonic-response": { status: string; error?: { message: string } } };
    if (body["subsonic-response"].status === "failed") {
        throw new Error(body["subsonic-response"].error?.message ?? "unknown error");
    }

    return body["subsonic-response"] as T;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "::1" || host.endsWith(".local")) {
        return true;
    }
    if (/^10\./.test(host) || /^192\.168\./.test(host) || /^127\./.test(host) || /^169\.254\./.test(host)) {
        return true;
    }
    const m172 = /^172\.(\d{1,3})\./.exec(host);
    if (m172) {
        const second = Number(m172[1]);
        if (second >= 16 && second <= 31) return true;
    }
    return false;
}

/**
 * Strips any Subsonic/HTTP credentials from an external URL before it can be
 * sent to Discord's asset proxy or broadcast in Rich Presence metadata.
 */
export function stripUrlCredentials(rawUrl: string): string | null {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        return null;
    }
    if (isPrivateOrLoopbackHost(url.hostname)) {
        return null;
    }
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
        if (FORBIDDEN_CREDENTIAL_PARAMS.includes(key.toLowerCase())) {
            url.searchParams.delete(key);
        }
    }
    return url.href;
}

interface RawEntry {
    id: string;
    username: string;
    title: string;
    duration: number;
    minutesAgo: number;
    album: string;
    albumId: string;
    artists?: { name: string }[];
    albumArtists?: { name: string }[];
}

export async function getNowPlaying(): Promise<NowPlaying | null> {
    const response = await call<{ nowPlaying?: { entry?: RawEntry[] } }>("/getNowPlaying");
    const mine = (response.nowPlaying?.entry ?? []).find(entry => entry.username === settings.plain.username);
    if (!mine) return null;

    return {
        id: mine.id,
        title: mine.title,
        artists: (mine.artists ?? []).map(artist => artist.name),
        album: mine.album,
        albumArtist: (mine.albumArtists ?? [])[0]?.name ?? "",
        duration: mine.duration,
        minutesAgo: mine.minutesAgo,
        coverId: mine.albumId ?? null
    };
}

async function isReachableImage(url: string): Promise<boolean> {
    try {
        const res = await fetch(url, { method: "HEAD", credentials: "omit" });
        if (!res.ok) return false;
        const ct = res.headers.get("content-type") ?? "";
        return ct.startsWith("image/");
    } catch {
        return false;
    }
}

export async function coverArtUrl(trackOrCoverId: NowPlaying | string): Promise<string | null> {
    const coverId = typeof trackOrCoverId === "string" ? trackOrCoverId : trackOrCoverId.coverId;
    if (!coverId) return null;

    try {
        const albumData = await call<{ album?: { musicBrainzId?: string } }>("/getAlbum", { id: coverId });
        const mbid = albumData.album?.musicBrainzId?.trim();
        if (mbid && /^[0-9a-f-]{36}$/i.test(mbid)) {
            const caaUrl = `https://coverartarchive.org/release/${encodeURIComponent(mbid)}/front-500`;
            if (await isReachableImage(caaUrl)) return caaUrl;
        }
    } catch {
        // Ignore private metadata lookup failure and try public search / unauthenticated fallback
    }

    if (typeof trackOrCoverId !== "string") {
        const artist = (trackOrCoverId.albumArtist || trackOrCoverId.artists[0] || "").trim();
        const album = trackOrCoverId.album.trim();
        if (artist && album) {
            try {
                const query = `release:"${album.replaceAll("\"", "")}" AND artist:"${artist.replaceAll("\"", "")}"`;
                const mbUrl = `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&limit=1&fmt=json`;
                const mbRes = await fetch(mbUrl, { credentials: "omit" });
                if (mbRes.ok) {
                    const mbJson = await mbRes.json() as { releases?: { id?: string }[] };
                    const releaseId = mbJson.releases?.[0]?.id;
                    if (releaseId && /^[0-9a-f-]{36}$/i.test(releaseId)) {
                        const caaUrl = `https://coverartarchive.org/release/${encodeURIComponent(releaseId)}/front-500`;
                        if (await isReachableImage(caaUrl)) return caaUrl;
                    }
                }
            } catch {
                // Ignore public lookup failure
            }
        }
    }

    // Never include u=, p=, t=, or s= credentials in any URL returned for Rich Presence.
    const candidate = endpoint("/getCoverArt");
    candidate.search = new URLSearchParams({
        v: API_VERSION,
        c: CLIENT,
        id: coverId,
        size: "512"
    }).toString();

    const safeUrl = stripUrlCredentials(candidate.href);
    if (safeUrl && await isReachableImage(safeUrl)) {
        return safeUrl;
    }

    return null;
}

export async function ping() {
    await call("/ping");
}
