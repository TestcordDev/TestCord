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
const LIST_URL = "https://cdn.jsdelivr.net/gh/Discord-AntiScam/scam-links@main/list.txt";
const MAX_LIST_BYTES = 4 * 1024 * 1024;
let domains = new Set<string>();
let controller: AbortController | undefined;
let checkLink: ((data: { href: string; }) => boolean | Promise<boolean>) | undefined;

function normalizeDomains(values: unknown): string[] {
    if (!Array.isArray(values) || values.length > 200_000) return [];
    return values.filter((value): value is string => typeof value === "string")
        .map(value => value.trim()).filter(value => value.length <= 253 && /^[\p{L}\p{N}._-]+$/u.test(value))
        .map(extractDomain).filter(domain => domain.includes(".") && domain.split(".").every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label)));
}

async function loadDomains(request: AbortController) {
    const timeout = setTimeout(() => request.abort(), 15_000);
    try {
        const cached = await DataStore.get<unknown>(STORE_KEY);
        if (request.signal.aborted || controller !== request) return;
        domains = new Set(normalizeDomains(cached));
        const response = await fetch(LIST_URL, { signal: request.signal, credentials: "omit" });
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
        await DataStore.set(STORE_KEY, normalized);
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
    const href = anchor.href;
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

export function startLinkProtection(check: NonNullable<typeof checkLink>) {
    stopLinkProtection();
    checkLink = check;
    controller = new AbortController();
    document.addEventListener("click", interceptLink, true);
    document.addEventListener("auxclick", interceptLink, true);
    void loadDomains(controller);
}

export function stopLinkProtection() {
    checkLink = undefined;
    controller?.abort();
    controller = undefined;
    document.removeEventListener("click", interceptLink, true);
    document.removeEventListener("auxclick", interceptLink, true);
    domains.clear();
}
