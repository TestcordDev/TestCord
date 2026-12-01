/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin, { StartAt } from "@utils/types";

const DISCORD_CDN_HOSTS = new Set([
    "cdn.discordapp.com",
    "media.discordapp.net"
]);

const RETRYABLE_ASSET_PREFIXES = [
    "/icons/",
    "/avatars/",
    "/guilds/",
    "/channel-icons/",
    "/role-icons/",
    "/clan-badges/",
    "/app-icons/",
    "/app-assets/",
    "/emojis/",
    "/stickers/",
    "/banners/",
    "/avatar-decoration-presets/",
    "/badge-icons/",
    "/embed/avatars/",
    "/quests/",
    "/media/v1/collectibles-shop/"
] as const;

const RETRY_PARAM = "_tcRetry";
const RETRY_DELAYS_MS = [800, 2000, 5000] as const;
const RETRY_JITTER_MS = 250;

interface ImageRetryState {
    canonicalUrl: string;
    attempts: number;
    timer: ReturnType<typeof setTimeout> | null;
}

export function isRetryableDiscordCdnAsset(src: string): boolean {
    if (!src) return false;
    let parsed: URL;
    try {
        parsed = new URL(src);
    } catch {
        return false;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (!DISCORD_CDN_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return RETRYABLE_ASSET_PREFIXES.some(prefix => parsed.pathname.startsWith(prefix));
}

export function stripRetryParam(src: string): string {
    try {
        const parsed = new URL(src);
        if (!parsed.searchParams.has(RETRY_PARAM)) return src;
        parsed.searchParams.delete(RETRY_PARAM);
        return parsed.toString();
    } catch {
        return src;
    }
}

export function buildRetryUrl(canonicalSrc: string, attempt: number): string {
    try {
        const parsed = new URL(canonicalSrc);
        // Never mutate signed URLs (hm/ex query signature).
        if (parsed.searchParams.has("hm") || parsed.searchParams.has("ex")) {
            return canonicalSrc;
        }
        parsed.searchParams.set(RETRY_PARAM, String(attempt));
        return parsed.toString();
    } catch {
        return canonicalSrc;
    }
}

let retryStates = new WeakMap<HTMLImageElement, ImageRetryState>();
const activeTimers = new Set<ReturnType<typeof setTimeout>>();

function clearImgTimer(state: ImageRetryState) {
    if (state.timer !== null) {
        clearTimeout(state.timer);
        activeTimers.delete(state.timer);
        state.timer = null;
    }
}

function scheduleRetry(img: HTMLImageElement, resetExhausted = false) {
    if (!img.isConnected) return;
    if (img.naturalWidth > 0) return;

    const rawSrc = img.getAttribute("src") || img.currentSrc || img.src;
    if (!rawSrc || !isRetryableDiscordCdnAsset(rawSrc)) return;

    const canonicalUrl = stripRetryParam(rawSrc);
    let state = retryStates.get(img);
    if (!state || state.canonicalUrl !== canonicalUrl) {
        if (state) clearImgTimer(state);
        state = { canonicalUrl, attempts: 0, timer: null };
        retryStates.set(img, state);
    } else if (resetExhausted && state.timer === null && state.attempts >= RETRY_DELAYS_MS.length) {
        state.attempts = 0;
    }

    if (state.timer !== null) return;
    if (state.attempts >= RETRY_DELAYS_MS.length) return;

    const baseDelay = RETRY_DELAYS_MS[state.attempts];
    const attempt = ++state.attempts;
    const delay = baseDelay + Math.floor(Math.random() * RETRY_JITTER_MS);

    const timer = setTimeout(() => {
        activeTimers.delete(timer);
        if (state.timer === timer) state.timer = null;
        if (!img.isConnected || img.naturalWidth > 0) return;

        const currentRaw = img.getAttribute("src") || img.currentSrc || img.src;
        if (!currentRaw || stripRetryParam(currentRaw) !== state.canonicalUrl) return;

        const nextUrl = buildRetryUrl(state.canonicalUrl, attempt);
        if (nextUrl === currentRaw || nextUrl === img.src) {
            img.removeAttribute("src");
            img.src = nextUrl;
        } else {
            img.src = nextUrl;
        }
    }, delay);

    state.timer = timer;
    activeTimers.add(timer);
}

function scanBrokenImages(resetExhausted = false) {
    for (const img of document.querySelectorAll<HTMLImageElement>("img")) {
        if (img.complete && img.naturalWidth === 0) {
            scheduleRetry(img, resetExhausted);
        }
    }
}

function onImageError(event: Event) {
    if (event.target instanceof HTMLImageElement) {
        scheduleRetry(event.target);
    }
}

function onImageLoad(event: Event) {
    if (!(event.target instanceof HTMLImageElement)) return;
    const state = retryStates.get(event.target);
    if (!state) return;
    clearImgTimer(state);
    retryStates.delete(event.target);
}

function onOnline() {
    scanBrokenImages(true);
}

function onDomContentLoaded() {
    scanBrokenImages(false);
}

export default definePlugin({
    id: "FixCdnImageReload",
    name: "FixCdnImageReload",
    description: "Automatically retries Discord CDN icons and avatars that fail to load due to transient connection drops",
    authors: [Devs.Ven],
    required: true,
    startAt: StartAt.Init,

    start() {
        document.addEventListener("error", onImageError, true);
        document.addEventListener("load", onImageLoad, true);
        window.addEventListener("online", onOnline);

        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
        } else {
            scanBrokenImages(false);
        }
    },

    stop() {
        document.removeEventListener("error", onImageError, true);
        document.removeEventListener("load", onImageLoad, true);
        window.removeEventListener("online", onOnline);
        document.removeEventListener("DOMContentLoaded", onDomContentLoaded);

        for (const timer of activeTimers) {
            clearTimeout(timer);
        }
        activeTimers.clear();
        retryStates = new WeakMap<HTMLImageElement, ImageRetryState>();
    }
});
