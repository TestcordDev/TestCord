/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";

import { settings } from "./settings";
import { getThreat } from "./threatStore";
import { getBlocklistReason, isBlocklisted } from "./urlFilter";
import { extractDomain } from "./utils";

const logger = new Logger("VAnalyzer");
const STORE_KEY = "vAnalyzer_antiScamDomains";
const CACHE_VERSION = 1;
const CACHE_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;
const LIST_URL = "https://cdn.jsdelivr.net/gh/Discord-AntiScam/scam-links@main/list.txt";
const MAX_LIST_BYTES = 4 * 1024 * 1024;
const ALLOWED_RAW_RE = /^[\p{L}\p{N}._-]+$/u;
const ASCII_HOST_RE = /^[a-zA-Z\d.-]+$/;
const VALID_DOMAIN_RE = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)+$/;

interface CachedDomainList {
    version: number;
    fetchedAt: number;
    etag?: string;
    domains: string[];
}

let domains = new Set<string>();
let controller: AbortController | undefined;
let deferredLoadTimer: ReturnType<typeof setTimeout> | undefined;
let checkLink: ((data: { href: string; }) => boolean | Promise<boolean>) | undefined;

function normalizeDomains(values: unknown): string[] {
    if (!Array.isArray(values) || values.length > 200_000) return [];
    const out: string[] = [];
    for (let i = 0; i < values.length; i++) {
        const raw = values[i];
        if (typeof raw !== "string") continue;
        const trimmed = raw.trim();
        if (!trimmed || trimmed.length > 253) continue;

        let domain: string;
        if (ASCII_HOST_RE.test(trimmed)) {
            domain = trimmed.toLowerCase();
            let end = domain.length;
            while (end > 0 && domain.charCodeAt(end - 1) === 46) end--;
            if (end !== domain.length) domain = domain.slice(0, end);
            if (domain.startsWith("www.")) domain = domain.slice(4);
        } else {
            if (!ALLOWED_RAW_RE.test(trimmed)) continue;
            domain = extractDomain(trimmed);
        }

        if (VALID_DOMAIN_RE.test(domain)) out.push(domain);
    }
    return out;
}

function isCachedDomainList(value: unknown): value is CachedDomainList {
    return typeof value === "object" && value !== null
        && (value as CachedDomainList).version === CACHE_VERSION
        && typeof (value as CachedDomainList).fetchedAt === "number"
        && Array.isArray((value as CachedDomainList).domains);
}

async function loadDomains(request: AbortController) {
    const timeout = setTimeout(() => request.abort(), 15_000);
    try {
        const cached = await DataStore.get<unknown>(STORE_KEY);
        if (request.signal.aborted || controller !== request) return;

        let cachedEtag: string | undefined;
        let cacheFresh = false;
        if (isCachedDomainList(cached)) {
            domains = new Set(cached.domains);
            cachedEtag = cached.etag;
            cacheFresh = domains.size > 0 && Boolean(cachedEtag) && (Date.now() - cached.fetchedAt) < CACHE_REFRESH_TTL_MS;
        } else if (Array.isArray(cached)) {
            domains = new Set(normalizeDomains(cached));
        }

        if (cacheFresh) return;

        const headers: Record<string, string> = {};
        if (cachedEtag && domains.size > 0) headers["If-None-Match"] = cachedEtag;

        const response = await fetch(LIST_URL, { signal: request.signal, credentials: "omit", headers });
        if (response.status === 304 && isCachedDomainList(cached)) {
            await DataStore.set(STORE_KEY, { ...cached, fetchedAt: Date.now() } satisfies CachedDomainList);
            return;
        }
        if (!response.ok || !response.body) throw new Error("Could not load the community scam list.");
        if (Number(response.headers.get("content-length")) > MAX_LIST_BYTES) throw new Error("Scam list exceeds the size limit.");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        let bytes = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                bytes += value.byteLength;
                if (bytes > MAX_LIST_BYTES) throw new Error("Scam list exceeds the size limit.");
                text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode();
        } finally {
            await reader.cancel();
            reader.releaseLock();
        }
        if (request.signal.aborted || controller !== request) return;
        const normalized = normalizeDomains(text.split(/\r?\n/));
        if (!normalized.length) throw new Error("The community scam list is empty.");
        domains = new Set(normalized);
        await DataStore.set(STORE_KEY, {
            version: CACHE_VERSION,
            fetchedAt: Date.now(),
            etag: response.headers.get("etag") ?? undefined,
            domains: normalized,
        } satisfies CachedDomainList);
    } catch (error) {
        if (!request.signal.aborted) logger.warn("Could not refresh scam domains; keeping the local cache.", error);
    } finally {
        clearTimeout(timeout);
    }
}

export function getLinkThreat(href: string) {
    const previous = getThreat(href);
    if (previous) return previous;
    const host = extractDomain(href);
    if (!host) return null;
    const parts = host.split(".");
    if (parts.some((_, index) => index < parts.length - 1 && domains.has(parts.slice(index).join(".")))) {
        return { level: "malicious" as const, reasons: ["Discord-AntiScam community domain list"] };
    }
    return isBlocklisted(href)
        ? { level: "malicious" as const, reasons: [getBlocklistReason(href) ?? "Local blocklist"] }
        : null;
}

function interceptLink(event: MouseEvent) {
    if (!checkLink || !settings.store.warnOnLinkClick || (event.type === "auxclick" && event.button !== 1)) return;
    const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
    const anchor = target?.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement) || !/^https?:$/.test(anchor.protocol)) return;
    const { href } = anchor;
    if (!getLinkThreat(href)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const current = controller;
    Promise.resolve(checkLink({ href })).then(block => {
        if (!block && controller === current && !current?.signal.aborted) VencordNative.native.openExternal(href);
    }).catch(error => logger.error("Could not confirm opening the link.", error));
}

export function isLinkProtectionActive() {
    return !!checkLink;
}

function scheduleDomainLoad(request: AbortController) {
    if ((globalThis as { __TTI_COMPLETED?: boolean; }).__TTI_COMPLETED) {
        void loadDomains(request);
        return;
    }

    const startedAt = Date.now();
    const waitForPostTTI = () => {
        deferredLoadTimer = undefined;
        if (request.signal.aborted || controller !== request) return;
        if ((globalThis as { __TTI_COMPLETED?: boolean; }).__TTI_COMPLETED) {
            deferredLoadTimer = setTimeout(() => {
                deferredLoadTimer = undefined;
                if (!request.signal.aborted && controller === request) void loadDomains(request);
            }, 300);
            return;
        }
        if (Date.now() - startedAt >= 4000) {
            void loadDomains(request);
            return;
        }
        deferredLoadTimer = setTimeout(waitForPostTTI, 150);
    };

    deferredLoadTimer = setTimeout(waitForPostTTI, 250);
}

export function startLinkProtection(check: NonNullable<typeof checkLink>) {
    stopLinkProtection();
    checkLink = check;
    controller = new AbortController();
    document.addEventListener("click", interceptLink, true);
    document.addEventListener("auxclick", interceptLink, true);
    scheduleDomainLoad(controller);
}

export function stopLinkProtection() {
    if (deferredLoadTimer !== undefined) {
        clearTimeout(deferredLoadTimer);
        deferredLoadTimer = undefined;
    }
    checkLink = undefined;
    controller?.abort();
    controller = undefined;
    document.removeEventListener("click", interceptLink, true);
    document.removeEventListener("auxclick", interceptLink, true);
    domains.clear();
}
