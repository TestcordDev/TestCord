/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, Message } from "@vencord/discord-types";
import { ChannelStore, FluxDispatcher, MessageStore } from "@webpack/common";

const logger = new Logger("SurfaceTranslate");

interface CachedTranslation {
    original: string;
    translated: string;
}

interface MessageWithContent extends Message {
    content: string;
}

interface PendingTranslation {
    key: string;
    text: string;
    callbacks: Set<() => void>;
    generation: number;
}

interface TranslatedChannelMemo {
    name: string;
    topic: string;
    result: Channel;
}

type ChannelStoreMethodKey =
    | "getChannel"
    | "getBasicChannel"
    | "getDMChannelFromUserId"
    | "getMutableBasicGuildChannelsForGuild"
    | "getMutableGuildChannelsForGuild"
    | "getMutablePrivateChannels"
    | "getInitialOverlayState"
    | "getAllThreadsForGuild"
    | "getAllThreadsForParent"
    | "getSortedLinkedChannelsForGuild"
    | "getSortedPrivateChannels";

const MAX_CONCURRENT_REQUESTS = 4;
const MAX_CACHE_ENTRIES = 2000;
const CHANNEL_REFRESH_BATCH_MS = 50;

const translationCache = new Map<string, CachedTranslation>();
const skippedTranslations = new Set<string>();
const pendingQueue = new Map<string, PendingTranslation>();
const inFlight = new Map<string, Set<() => void>>();
const abortControllers = new Set<AbortController>();
const pendingChannelRefreshIds = new Set<string>();

let translatedChannelMemo = new WeakMap<Channel, TranslatedChannelMemo>();
let channelRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let activeRequests = 0;
let generation = 0;
let isActive = false;
let originalGetChannel: typeof ChannelStore.getChannel | undefined;

function getBoundedCache(key: string): CachedTranslation | undefined {
    const entry = translationCache.get(key);
    if (!entry) return undefined;
    translationCache.delete(key);
    translationCache.set(key, entry);
    return entry;
}

function setBoundedCache(key: string, value: CachedTranslation) {
    if (translationCache.has(key)) {
        translationCache.delete(key);
    } else if (translationCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = translationCache.keys().next().value;
        if (oldest !== undefined) translationCache.delete(oldest);
    }
    translationCache.set(key, value);
}

function addBoundedSkipped(key: string) {
    if (skippedTranslations.has(key)) return;
    if (skippedTranslations.size >= MAX_CACHE_ENTRIES) {
        const oldest = skippedTranslations.values().next().value;
        if (oldest !== undefined) skippedTranslations.delete(oldest);
    }
    skippedTranslations.add(key);
}

function resetTranslations() {
    generation++;
    translationCache.clear();
    skippedTranslations.clear();
    pendingQueue.clear();
    inFlight.clear();
    translatedChannelMemo = new WeakMap<Channel, TranslatedChannelMemo>();

    if (channelRefreshTimer !== null) {
        clearTimeout(channelRefreshTimer);
        channelRefreshTimer = null;
    }
    pendingChannelRefreshIds.clear();

    for (const controller of abortControllers) controller.abort();
    abortControllers.clear();
    rateLimitedUntil = 0;
    hasLoggedRateLimit = false;
}

const settings = definePluginSettings({
    targetLanguage: {
        type: OptionType.STRING,
        description: "Target language code for surface translations.",
        default: "en",
        onChange: resetTranslations,
    },
    translateChannelNames: {
        type: OptionType.BOOLEAN,
        description: "Translate guild channel and thread names.",
        default: true,
    },
    translateChannelTopics: {
        type: OptionType.BOOLEAN,
        description: "Translate guild channel topics and descriptions.",
        default: true,
    },
    translateSearchResults: {
        type: OptionType.BOOLEAN,
        description: "Translate message text when Discord renders search results.",
        default: true,
    },
    showOriginal: {
        type: OptionType.BOOLEAN,
        description: "Show the original text next to translated channel names and topics.",
        default: false,
    },
});

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getTranslationCacheKey(kind: string, id: string, text: string) {
    return `${settings.store.targetLanguage}:${kind}:${id}:${text}`;
}

let rateLimitedUntil = 0;
let hasLoggedRateLimit = false;

function getTranslatedText(kind: string, id: string, text: string, onTranslated: () => void): string | undefined {
    if (!isActive || Date.now() < rateLimitedUntil) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    const key = getTranslationCacheKey(kind, id, trimmed);
    if (skippedTranslations.has(key)) return;

    const cached = getBoundedCache(key);
    if (cached?.original === trimmed) return cached.translated;

    queueTranslation(key, trimmed, onTranslated);
}

function pumpTranslationQueue() {
    while (isActive && activeRequests < MAX_CONCURRENT_REQUESTS && pendingQueue.size > 0 && Date.now() >= rateLimitedUntil) {
        const nextEntry = pendingQueue.entries().next().value;
        if (!nextEntry) break;
        const [key, task] = nextEntry;
        pendingQueue.delete(key);

        if (task.generation !== generation) continue;

        activeRequests++;
        inFlight.set(key, task.callbacks);
        const controller = new AbortController();
        abortControllers.add(controller);

        fetchTranslation(task.text, controller.signal).then(translated => {
            if (!isActive || generation !== task.generation) return;
            if (!translated || translated === task.text) {
                addBoundedSkipped(key);
                return;
            }

            setBoundedCache(key, { original: task.text, translated });
            for (const cb of task.callbacks) cb();
        }).catch(error => {
            if (error instanceof Error && error.name === "AbortError") return;
            addBoundedSkipped(key);
            if (Date.now() >= rateLimitedUntil) {
                logger.warn("Surface translation failed", error);
            }
        }).finally(() => {
            activeRequests = Math.max(0, activeRequests - 1);
            inFlight.delete(key);
            abortControllers.delete(controller);
            pumpTranslationQueue();
        });
    }
}

function queueTranslation(key: string, text: string, onTranslated: () => void) {
    if (!isActive || Date.now() < rateLimitedUntil) return;

    if (inFlight.has(key) || pendingQueue.has(key)) return;

    if (pendingQueue.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = pendingQueue.keys().next().value;
        if (oldestKey !== undefined) pendingQueue.delete(oldestKey);
    }

    pendingQueue.set(key, {
        key,
        text,
        callbacks: new Set([onTranslated]),
        generation,
    });
    pumpTranslationQueue();
}

function getBaseLanguage(language: string) {
    return language.toLowerCase().split(/[-_]/)[0];
}

async function fetchTranslation(text: string, signal: AbortSignal): Promise<string | null> {
    if (Date.now() < rateLimitedUntil) return null;
    const targetLanguage = settings.store.targetLanguage.trim();
    const targetBaseLanguage = getBaseLanguage(targetLanguage);
    if (!targetBaseLanguage) return null;

    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLanguage)}&dt=t&dj=1&q=${encodeURIComponent(text)}`;
    const response = await fetch(url, { signal });
    if (response.status === 429) {
        rateLimitedUntil = Date.now() + 60_000;
        if (!hasLoggedRateLimit) {
            hasLoggedRateLimit = true;
            logger.warn("Translation API returned 429 (rate limit). Pausing translations for 60s.");
        }
        return null;
    }
    if (!response.ok) throw new Error(`Translation API returned ${response.status} ${response.statusText}`);

    const data: unknown = await response.json();
    if (!isRecord(data) || !Array.isArray(data.sentences)) return null;

    const sourceLanguage = typeof data.src === "string" ? getBaseLanguage(data.src) : "";
    if (sourceLanguage && sourceLanguage === targetBaseLanguage) return null;

    const translated = data.sentences.map(sentence => {
        if (!isRecord(sentence)) return "";
        return typeof sentence.trans === "string" ? sentence.trans : "";
    }).join("").trim();

    return translated || null;
}

function flushChannelRefreshes() {
    channelRefreshTimer = null;
    if (!isActive || pendingChannelRefreshIds.size === 0) {
        pendingChannelRefreshIds.clear();
        return;
    }

    const getChannel = originalGetChannel ?? ChannelStore.getChannel;
    const channels: Channel[] = [];
    for (const id of pendingChannelRefreshIds) {
        const channel = getChannel.call(ChannelStore, id);
        if (channel) channels.push(channel);
    }
    pendingChannelRefreshIds.clear();

    if (channels.length > 0) {
        FluxDispatcher.dispatch({
            type: "CHANNEL_UPDATES",
            channels,
        });
    }
}

function dispatchChannelRefresh(channelId: string) {
    if (!isActive) return;
    pendingChannelRefreshIds.add(channelId);
    if (channelRefreshTimer === null) {
        channelRefreshTimer = setTimeout(flushChannelRefreshes, CHANNEL_REFRESH_BATCH_MS);
    }
}

function dispatchMessageRefresh(message: MessageWithContent) {
    if (!isActive) return;
    const current = MessageStore.getMessage(message.channel_id, message.id) as MessageWithContent | undefined;

    FluxDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        message: current ?? message,
    });
}

function formatTranslatedText(translated: string, original: string) {
    if (!settings.store.showOriginal) return translated;
    return `${translated} (${original})`;
}

function formatTranslatedTopic(translated: string, original: string) {
    if (!settings.store.showOriginal) return translated;
    return `${translated}\n\nOriginal: ${original}`;
}

function getChannelTopic(channel: Channel) {
    const { topic } = channel;
    return typeof topic === "string" ? topic : "";
}

function translateChannel(channel: Channel): Channel;
function translateChannel(channel: null | undefined): null | undefined;
function translateChannel(channel: Channel | null | undefined): Channel | null | undefined {
    if (!isActive || !channel?.guild_id || typeof channel.merge !== "function") return channel;

    const { translateChannelNames, translateChannelTopics } = settings.store;
    if (!translateChannelNames && !translateChannelTopics) return channel;

    let finalName = channel.name;
    if (translateChannelNames && channel.name) {
        const translatedName = getTranslatedText("channel-name", channel.id, channel.name, () => dispatchChannelRefresh(channel.id));
        if (translatedName) finalName = formatTranslatedText(translatedName, channel.name);
    }

    const rawTopic = getChannelTopic(channel);
    let finalTopic = rawTopic;
    if (translateChannelTopics && rawTopic) {
        const translatedTopic = getTranslatedText("channel-topic", channel.id, rawTopic, () => dispatchChannelRefresh(channel.id));
        if (translatedTopic) finalTopic = formatTranslatedTopic(translatedTopic, rawTopic);
    }

    if (finalName === channel.name && finalTopic === rawTopic) return channel;

    const memo = translatedChannelMemo.get(channel);
    if (memo && memo.name === finalName && memo.topic === finalTopic) {
        return memo.result;
    }

    const changes: Record<string, unknown> = {};
    if (finalName !== channel.name) changes.name = finalName;
    if (finalTopic !== rawTopic) changes.topic_ = finalTopic;

    const merged = channel.merge(changes);
    translatedChannelMemo.set(channel, { name: finalName, topic: finalTopic, result: merged });
    return merged;
}

function translateOptionalChannel(channel: Channel | undefined): Channel | undefined {
    return channel ? translateChannel(channel) : channel;
}

function translateChannelRecord(channels: Record<string, Channel> | null | undefined): Record<string, Channel> {
    if (!channels) return {};
    if (!isActive || (!settings.store.translateChannelNames && !settings.store.translateChannelTopics)) return channels;

    let cloned: Record<string, Channel> | null = null;
    for (const channelId in channels) {
        const orig = channels[channelId];
        const next = translateChannel(orig);
        if (next !== orig) {
            if (!cloned) cloned = { ...channels };
            cloned[channelId] = next;
        }
    }
    return cloned ?? channels;
}

function translateChannelArray(channels: Channel[] | null | undefined): Channel[] {
    if (!channels) return [];
    if (!isActive || (!settings.store.translateChannelNames && !settings.store.translateChannelTopics)) return channels;

    let cloned: Channel[] | null = null;
    for (let i = 0; i < channels.length; i++) {
        const orig = channels[i];
        const next = translateChannel(orig);
        if (next !== orig) {
            if (!cloned) cloned = channels.slice();
            cloned[i] = next;
        }
    }
    return cloned ?? channels;
}

function hasSearchMarker(value: unknown, depth = 0, seen = new WeakSet<object>()): boolean {
    if (!isRecord(value) || seen.has(value)) return false;
    seen.add(value);

    for (const key of Object.keys(value)) {
        if (key.toLowerCase().includes("search")) return true;
        if (depth < 2 && hasSearchMarker(value[key], depth + 1, seen)) return true;
    }

    return false;
}

function isSearchResultProps(value: unknown): boolean {
    return hasSearchMarker(value);
}

function translateSearchMessage(message: MessageWithContent): MessageWithContent {
    const translated = getTranslatedText("search-message", message.id, message.content, () => dispatchMessageRefresh(message));
    if (!translated) return message;

    return Object.assign(Object.create(Object.getPrototypeOf(message)), message, {
        content: translated,
    }) as MessageWithContent;
}

interface InstalledRestorer {
    key: ChannelStoreMethodKey;
    tryRestore: () => boolean;
}

let installedRestorers: InstalledRestorer[] = [];

function wrapChannelStoreMethod<K extends ChannelStoreMethodKey>(
    key: K,
    transform: (res: any) => any
) {
    if (installedRestorers.some(w => w.key === key)) return;
    const current = ChannelStore[key];
    if (typeof current !== "function") return;

    const original = current;
    const wrapper = function (this: typeof ChannelStore, ...args: any[]) {
        const result = (original as (...a: any[]) => any).apply(this, args);
        return isActive ? transform(result) : result;
    } as (typeof ChannelStore)[K];

    ChannelStore[key] = wrapper;
    installedRestorers.push({
        key,
        tryRestore: () => {
            if (ChannelStore[key] === wrapper) {
                ChannelStore[key] = original;
                return true;
            }
            return false;
        }
    });
}

function patchChannelStore() {
    if (!originalGetChannel) {
        originalGetChannel = ChannelStore.getChannel;
    }

    wrapChannelStoreMethod("getChannel", (ch: Channel | null | undefined) => (ch ? translateChannel(ch) : ch));
    wrapChannelStoreMethod("getBasicChannel", translateOptionalChannel);
    wrapChannelStoreMethod("getDMChannelFromUserId", translateOptionalChannel);
    wrapChannelStoreMethod("getMutableBasicGuildChannelsForGuild", translateChannelRecord);
    wrapChannelStoreMethod("getMutableGuildChannelsForGuild", translateChannelRecord);
    wrapChannelStoreMethod("getMutablePrivateChannels", translateChannelRecord);
    wrapChannelStoreMethod("getInitialOverlayState", translateChannelRecord);
    wrapChannelStoreMethod("getAllThreadsForGuild", translateChannelArray);
    wrapChannelStoreMethod("getAllThreadsForParent", translateChannelArray);
    wrapChannelStoreMethod("getSortedLinkedChannelsForGuild", translateChannelArray);
    wrapChannelStoreMethod("getSortedPrivateChannels", translateChannelArray);
}

function restoreChannelStore() {
    installedRestorers = installedRestorers.filter(entry => !entry.tryRestore());
    if (installedRestorers.length === 0) {
        originalGetChannel = undefined;
    }
}

export default definePlugin({
    id: "SurfaceTranslate",
    name: "SurfaceTranslate",
    description: "Translate channel names, channel topics, and search result text.",
    authors: [TestcordDevs.MasuRii],
    tags: ["Chat", "Utility"],
    settings,

    patches: [
        {
            find: '.CUSTOM_GIFT?""',
            replacement: {
                match: /message:(\i),message:\{id:\i\}.{0,250}hideActivityInvite:\i\}=\i;/,
                replace: "$&$1=$self.transformSearchMessage($1,arguments[0]);",
            },
        },
    ],

    start() {
        isActive = true;
        patchChannelStore();
    },

    stop() {
        isActive = false;
        restoreChannelStore();
        resetTranslations();
    },

    transformSearchMessage(message: MessageWithContent, props: unknown): MessageWithContent {
        if (!isActive || !settings.store.translateSearchResults || !message.content || !isSearchResultProps(props)) return message;
        return translateSearchMessage(message);
    },
});
