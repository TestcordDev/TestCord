/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TRANSLATION_CACHE_MAX } from "@utils/cacheLimits";
import { Logger } from "@utils/Logger";

import { getExcludedLanguages, settings } from "../settings";
import { CachedTranslation, TranslateResponse } from "../types";

const logger = new Logger("MessageTranslate");

const MAX_CONCURRENT = 3;
const RATE_LIMIT_COOLDOWN_MS = 60_000;

const translationCache = new Map<string, CachedTranslation>();
const inProgress = new Set<string>();
const failed = new Map<string, string>();
const waitQueue: Array<() => void> = [];
let activeFetches = 0;
let rateLimitedUntil = 0;
let loggedRateLimit = false;

function acquireSlot(): Promise<void> {
    if (activeFetches < MAX_CONCURRENT) {
        activeFetches++;
        return Promise.resolve();
    }
    return new Promise(resolve => {
        waitQueue.push(() => {
            activeFetches++;
            resolve();
        });
    });
}

function releaseSlot() {
    activeFetches = Math.max(0, activeFetches - 1);
    const next = waitQueue.shift();
    if (next) next();
}

export function getCached(messageId: string): CachedTranslation | undefined {
    return translationCache.get(messageId);
}

export function hasFailed(messageId: string, text: string): boolean {
    return failed.get(messageId) === text;
}

export function isInProgress(messageId: string): boolean {
    return inProgress.has(messageId);
}

export function clearCache(messageId: string) {
    translationCache.delete(messageId);
    failed.delete(messageId);
}

async function fetchTranslation(text: string, targetLang: string): Promise<TranslateResponse | null> {
    if (Date.now() < rateLimitedUntil) return null;

    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&dj=1&q=${encodeURIComponent(text)}`;
    const response = await fetch(url);

    if (response.status === 429) {
        rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        if (!loggedRateLimit) {
            loggedRateLimit = true;
            logger.warn("Translation API returned 429 (rate limit). Pausing translations for 60s.");
        }
        return null;
    }

    if (!response.ok) {
        throw new Error(`Translation API returned ${response.status} ${response.statusText}`);
    }

    loggedRateLimit = false;
    return await response.json();
}

export async function translate(messageId: string, text: string): Promise<CachedTranslation | null> {
    if (inProgress.has(messageId)) return null;
    const cached = translationCache.get(messageId);
    if (cached) return cached;
    if (Date.now() < rateLimitedUntil) return null;

    inProgress.add(messageId);
    await acquireSlot();

    try {
        if (Date.now() < rateLimitedUntil) return null;

        const targetLang = settings.store.targetLanguage.trim().toLowerCase();
        const response = await fetchTranslation(text, targetLang);
        if (!response) return null;

        const sourceLang = response.src.trim().toLowerCase();

        if (sourceLang === targetLang || response.confidence < settings.store.confidenceRequirement || getExcludedLanguages().has(sourceLang)) {
            failed.set(messageId, text);
            if (TRANSLATION_CACHE_MAX < Infinity && failed.size > TRANSLATION_CACHE_MAX) {
                const first = failed.keys().next().value;
                if (first !== undefined) failed.delete(first);
            }
            return null;
        }

        const translatedText = response.sentences.map(s => s.trans).filter(Boolean).join("");
        if (!translatedText || translatedText === text) {
            failed.set(messageId, text);
            if (TRANSLATION_CACHE_MAX < Infinity && failed.size > TRANSLATION_CACHE_MAX) {
                const first = failed.keys().next().value;
                if (first !== undefined) failed.delete(first);
            }
            return null;
        }

        const entry: CachedTranslation = {
            original: text,
            translated: translatedText,
            sourceLang: response.src,
        };
        translationCache.set(messageId, entry);
        if (TRANSLATION_CACHE_MAX < Infinity && translationCache.size > TRANSLATION_CACHE_MAX) {
            const first = translationCache.keys().next().value;
            if (first !== undefined) translationCache.delete(first);
        }
        return entry;
    } catch (e) {
        logger.error("Translation failed", e);
        if (Date.now() >= rateLimitedUntil) {
            failed.set(messageId, text);
            if (TRANSLATION_CACHE_MAX < Infinity && failed.size > TRANSLATION_CACHE_MAX) {
                const first = failed.keys().next().value;
                if (first !== undefined) failed.delete(first);
            }
        }
        return null;
    } finally {
        releaseSlot();
        inProgress.delete(messageId);
    }
}
