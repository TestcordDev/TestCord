/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface OnlineThemeFetchResult {
    ok: boolean;
    status: number;
    statusText: string;
    contentType: string;
    finalUrl: string;
    css?: string;
}

const VALID_THEME_MIMES = new Set([
    "text/css",
    "text/plain",
    "application/css",
    "text/x-css",
]);

const HTML_SNIFF_RE = /^\s*(?:<!doctype\s+html\b|<html\b)/i;

/**
 * Converts common web-viewer URLs (e.g. GitHub `/blob/` or `/raw/`, GitLab `/-/blob/`,
 * Codeberg `/src/branch/`, Gist pages) into their raw file URLs so online themes
 * resolve to CSS instead of HTML pages.
 */
export function normalizeOnlineThemeUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";

    const parsed = URL.parse(trimmed);
    if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
        return trimmed;
    }

    const host = parsed.hostname.toLowerCase();
    const { pathname } = parsed;

    if (host === "github.com" || host === "www.github.com") {
        const match = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(pathname);
        if (match) {
            return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`;
        }
    } else if (host === "gist.github.com") {
        const rawMatch = /^\/([^/]+)\/([a-fA-F0-9]+)\/raw(?:\/(.+))?$/.exec(pathname);
        if (rawMatch) {
            return `https://gist.githubusercontent.com/${rawMatch[1]}/${rawMatch[2]}/raw${rawMatch[3] ? `/${rawMatch[3]}` : ""}`;
        }
        const gistMatch = /^\/([^/]+)\/([a-fA-F0-9]+)\/?$/.exec(pathname);
        if (gistMatch) {
            return `https://gist.githubusercontent.com/${gistMatch[1]}/${gistMatch[2]}/raw`;
        }
    } else if (host === "gitlab.com" || host === "www.gitlab.com") {
        const dashBlobMatch = /^(\/.+?)\/-\/blob\/(.+)$/.exec(pathname);
        if (dashBlobMatch) {
            return `https://gitlab.com${dashBlobMatch[1]}/-/raw/${dashBlobMatch[2]}`;
        }
        const blobMatch = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(pathname);
        if (blobMatch) {
            return `https://gitlab.com/${blobMatch[1]}/${blobMatch[2]}/raw/${blobMatch[3]}`;
        }
    } else if (host === "codeberg.org" || host === "www.codeberg.org") {
        const match = /^\/([^/]+)\/([^/]+)\/src\/(branch|commit|tag)\/(.+)$/.exec(pathname);
        if (match) {
            return `https://codeberg.org/${match[1]}/${match[2]}/raw/${match[3]}/${match[4]}`;
        }
    }

    return trimmed;
}

export function isValidThemeContentType(contentType: string | null | undefined, cssText?: string): boolean {
    const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
    if (VALID_THEME_MIMES.has(mime)) {
        return cssText == null || !HTML_SNIFF_RE.test(cssText);
    }

    if ((mime === "" || mime === "application/octet-stream") && cssText != null) {
        return !HTML_SNIFF_RE.test(cssText);
    }

    return false;
}
