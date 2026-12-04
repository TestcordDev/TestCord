/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Inline previews are offline. Full view explicitly permits HTTPS assets, not
 * fetch/XHR/WebSocket requests; it is not an offline or anonymous mode.
 * Both run in an opaque-origin sandbox without Discord access.
 */
export const TRUSTED_CDNS: string[] = [];

export const LOCKED_CSP = [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
].join("; ");

export const FULLVIEW_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' https:",
    "style-src 'unsafe-inline' https:",
    "img-src data: https:",
    "font-src data: https:",
    "media-src data: https:",
    "frame-src 'none'",
    "object-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
].join("; ");

function metaFor(csp: string): string {
    return `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
}

/** Prepend the policy before every untrusted resource-loading tag. */
export function hardenHtml(html: string, csp: string = LOCKED_CSP): string {
    // Place policy before any untrusted bytes, including resources before <head>.
    return `<!doctype html><html><head>${metaFor(csp)}</head><body>${html ?? ""}</body></html>`;
}
