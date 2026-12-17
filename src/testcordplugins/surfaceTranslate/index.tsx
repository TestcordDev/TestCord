/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { cloneWithDescriptors } from "@utils/cloneWithDescriptors";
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

const MAX_CONCURRENT_FETCHES = 3;

interface PendingTranslation {
    key: string;
    text: string;
    onTranslated: () => void;
    generation: number;
}

interface CachedChannelWrapper {
    name: string | undefined;
    topic: string | undefined;
    wrapped: Channel;
}

interface CachedRecordEntry {
    result: Record<string, Channel>;
    values: Map<string, Channel>;
}

const EMPTY_CHANNEL_RECORD: Record<string, Channel> = {};
const EMPTY_CHANNEL_ARRAY: Channel[] = [];

const translationCache = new Map<string, CachedTranslation>();
const skippedTranslations = new Set<string>();
const inProgress = new Set<string>();
const abortControllers = new Set<AbortController>();
const pendingQueue: PendingTranslation[] = [];
let activeFetches = 0;

let translatedChannelCache = new WeakMap<Channel, CachedChannelWrapper>();
let translatedRecordCache = new WeakMap<Record<string, Channel>, CachedRecordEntry>();
let translatedArrayCache = new WeakMap<Channel[], Channel[]>();

let generation = 0;
let originalGetChannel: typeof ChannelStore.getChannel | undefined;
let originalGetBasicChannel: typeof ChannelStore.getBasicChannel | undefined;
let originalGetDMChannelFromUserId: typeof ChannelStore.getDMChannelFromUserId | undefined;
let originalGetMutableBasicGuildChannelsForGuild: typeof ChannelStore.getMutableBasicGuildChannelsForGuild | undefined;
let originalGetMutableGuildChannelsForGuild: typeof ChannelStore.getMutableGuildChannelsForGuild | undefined;
let originalGetMutablePrivateChannels: typeof ChannelStore.getMutablePrivateChannels | undefined;
let originalGetInitialOverlayState: typeof ChannelStore.getInitialOverlayState | undefined;
let originalGetAllThreadsForGuild: typeof ChannelStore.getAllThreadsForGuild | undefined;
let originalGetAllThreadsForParent: typeof ChannelStore.getAllThreadsForParent | undefined;
let originalGetSortedLinkedChannelsForGuild: typeof ChannelStore.getSortedLinkedChannelsForGuild | undefined;
let originalGetSortedPrivateChannels: typeof ChannelStore.getSortedPrivateChannels | undefined;

function resetTranslations() {
    generation++;
    translationCache.clear();
    skippedTranslations.clear();
    inProgress.clear();
    pendingQueue.length = 0;
    activeFetches = 0;
    translatedChannelCache = new WeakMap();
    translatedRecordCache = new WeakMap();
    translatedArrayCache = new WeakMap();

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
    const trimmed = text.trim();
    if (!trimmed) return;

    const key = getTranslationCacheKey(kind, id, trimmed);
    if (skippedTranslations.has(key)) return;

    const cached = translationCache.get(key);
    if (cached?.original === trimmed) return cached.translated;

    if (Date.now() < rateLimitedUntil) return;
    queueTranslation(key, trimmed, onTranslated);
}

const MAX_TRANSLATION_CACHE = 500;

function addSkippedTranslation(key: string) {
    if (skippedTranslations.size >= MAX_TRANSLATION_CACHE && !skippedTranslations.has(key)) {
        const oldest = skippedTranslations.values().next().value;
        if (oldest !== undefined) skippedTranslations.delete(oldest);
    }
    skippedTranslations.add(key);
}

function setTranslationCache(key: string, entry: CachedTranslation) {
    if (translationCache.has(key)) {
        translationCache.delete(key);
    } else if (translationCache.size >= MAX_TRANSLATION_CACHE) {
        const oldest = translationCache.keys().next().value;
        if (oldest !== undefined) translationCache.delete(oldest);
    }
    translationCache.set(key, entry);
}

function drainTranslationQueue() {
    while (activeFetches < MAX_CONCURRENT_FETCHES && pendingQueue.length > 0) {
        if (Date.now() < rateLimitedUntil) {
            for (const queued of pendingQueue) inProgress.delete(queued.key);
            pendingQueue.length = 0;
            return;
        }

        const item = pendingQueue.shift();
        if (!item) return;
        if (item.generation !== generation) {
            inProgress.delete(item.key);
            continue;
        }

        const controller = new AbortController();
        abortControllers.add(controller);
        activeFetches++;

        fetchTranslation(item.text, controller.signal).then(translated => {
            if (generation !== item.generation) return;
            if (Date.now() < rateLimitedUntil) return;
            if (!translated || translated === item.text) {
                addSkippedTranslation(item.key);
                return;
            }

            setTranslationCache(item.key, { original: item.text, translated });
            item.onTranslated();
        }).catch(error => {
            if (generation !== item.generation) return;
            if (error instanceof Error && error.name === "AbortError") return;
            if (Date.now() >= rateLimitedUntil) {
                addSkippedTranslation(item.key);
                logger.warn("Surface translation failed", error);
            }
        }).finally(() => {
            abortControllers.delete(controller);
            if (generation !== item.generation) return;
            inProgress.delete(item.key);
            activeFetches = Math.max(0, activeFetches - 1);
            drainTranslationQueue();
        });
    }
}

function queueTranslation(key: string, text: string, onTranslated: () => void) {
    if (Date.now() < rateLimitedUntil || inProgress.has(key)) return;

    inProgress.add(key);
    pendingQueue.push({ key, text, onTranslated, generation });
    drainTranslationQueue();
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
    if (signal.aborted) return null;
    if (response.status === 429) {
        rateLimitedUntil = Date.now() + 60_000;
        if (!hasLoggedRateLimit) {
            hasLoggedRateLimit = true;
            logger.warn("Translation API returned 429 (rate limit). Pausing translations for 60s.");
        }
        return null;
    }
    if (!response.ok) throw new Error(`Translation API returned ${response.status} ${response.statusText}`);

    hasLoggedRateLimit = false;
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

function dispatchChannelRefresh(channelId: string) {
    const getChannel = originalGetChannel;
    const channel = getChannel?.call(ChannelStore, channelId);
    if (!channel) return;

    FluxDispatcher.dispatch({
        type: "CHANNEL_UPDATES",
        channels: [channel],
    });
}

function dispatchMessageRefresh(message: MessageWithContent) {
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
    if (!channel?.guild_id || typeof channel.merge !== "function") return channel;

    let nextName: string | undefined;
    if (settings.store.translateChannelNames && channel.name) {
        const translatedName = getTranslatedText("channel-name", channel.id, channel.name, () => dispatchChannelRefresh(channel.id));
        if (translatedName) nextName = formatTranslatedText(translatedName, channel.name);
    }

    let nextTopic: string | undefined;
    const topic = getChannelTopic(channel);
    if (settings.store.translateChannelTopics && topic) {
        const translatedTopic = getTranslatedText("channel-topic", channel.id, topic, () => dispatchChannelRefresh(channel.id));
        if (translatedTopic) nextTopic = formatTranslatedTopic(translatedTopic, topic);
    }

    if (nextName === undefined && nextTopic === undefined) return channel;

    const cached = translatedChannelCache.get(channel);
    if (cached && cached.name === nextName && cached.topic === nextTopic) {
        return cached.wrapped;
    }

    const changes: Record<string, unknown> = {};
    if (nextName !== undefined) changes.name = nextName;
    if (nextTopic !== undefined) changes.topic_ = nextTopic;

    const wrapped = channel.merge(changes);
    translatedChannelCache.set(channel, { name: nextName, topic: nextTopic, wrapped });
    return wrapped;
}

function translateOptionalChannel(channel: Channel | undefined): Channel | undefined {
    return channel ? translateChannel(channel) : channel;
}

function translateChannelRecord(channels: Record<string, Channel> | null | undefined): Record<string, Channel> {
    if (!channels) return EMPTY_CHANNEL_RECORD;

    const cached = translatedRecordCache.get(channels);
    let anyChangedFromOriginal = false;
    let matchesCached = cached !== undefined;
    let keyCount = 0;

    for (const channelId in channels) {
        keyCount++;
        const original = channels[channelId];
        const translated = translateChannel(original);
        if (translated !== original) anyChangedFromOriginal = true;
        if (matchesCached && cached?.values.get(channelId) !== translated) matchesCached = false;
    }

    if (!anyChangedFromOriginal) {
        translatedRecordCache.delete(channels);
        return channels;
    }

    if (matchesCached && cached && cached.values.size === keyCount) {
        return cached.result;
    }

    const result: Record<string, Channel> = {};
    const values = new Map<string, Channel>();
    for (const channelId in channels) {
        const translated = translateChannel(channels[channelId]);
        result[channelId] = translated;
        values.set(channelId, translated);
    }

    translatedRecordCache.set(channels, { result, values });
    return result;
}

function translateChannelArray(channels: Channel[] | null | undefined): Channel[] {
    if (!channels) return EMPTY_CHANNEL_ARRAY;

    const cached = translatedArrayCache.get(channels);
    let anyChangedFromOriginal = false;
    let matchesCached = cached !== undefined && cached.length === channels.length;

    for (let i = 0; i < channels.length; i++) {
        const original = channels[i];
        const translated = translateChannel(original);
        if (translated !== original) anyChangedFromOriginal = true;
        if (matchesCached && cached?.[i] !== translated) matchesCached = false;
    }

    if (!anyChangedFromOriginal) {
        translatedArrayCache.delete(channels);
        return channels;
    }

    if (matchesCached && cached) {
        return cached;
    }

    const result = channels.map(channel => translateChannel(channel));
    translatedArrayCache.set(channels, result);
    return result;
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

    return cloneWithDescriptors(message, {
        content: translated,
    }) as MessageWithContent;
}

function patchChannelStore() {
    const { getChannel } = ChannelStore;
    const { getBasicChannel } = ChannelStore;
    const { getDMChannelFromUserId } = ChannelStore;
    const { getMutableBasicGuildChannelsForGuild } = ChannelStore;
    const { getMutableGuildChannelsForGuild } = ChannelStore;
    const { getMutablePrivateChannels } = ChannelStore;
    const { getInitialOverlayState } = ChannelStore;
    const { getAllThreadsForGuild } = ChannelStore;
    const { getAllThreadsForParent } = ChannelStore;
    const { getSortedLinkedChannelsForGuild } = ChannelStore;
    const { getSortedPrivateChannels } = ChannelStore;

    originalGetChannel = getChannel;
    originalGetBasicChannel = getBasicChannel;
    originalGetDMChannelFromUserId = getDMChannelFromUserId;
    originalGetMutableBasicGuildChannelsForGuild = getMutableBasicGuildChannelsForGuild;
    originalGetMutableGuildChannelsForGuild = getMutableGuildChannelsForGuild;
    originalGetMutablePrivateChannels = getMutablePrivateChannels;
    originalGetInitialOverlayState = getInitialOverlayState;
    originalGetAllThreadsForGuild = getAllThreadsForGuild;
    originalGetAllThreadsForParent = getAllThreadsForParent;
    originalGetSortedLinkedChannelsForGuild = getSortedLinkedChannelsForGuild;
    originalGetSortedPrivateChannels = getSortedPrivateChannels;

    ChannelStore.getChannel = function (this: typeof ChannelStore, channelId: string) {
        const channel = getChannel.call(this, channelId);
        return channel ? translateChannel(channel) : channel;
    };
    ChannelStore.getBasicChannel = function (this: typeof ChannelStore, channelId: string) {
        return translateOptionalChannel(getBasicChannel.call(this, channelId));
    };
    ChannelStore.getDMChannelFromUserId = function (this: typeof ChannelStore, userId: string) {
        return translateOptionalChannel(getDMChannelFromUserId.call(this, userId));
    };
    ChannelStore.getMutableBasicGuildChannelsForGuild = function (this: typeof ChannelStore, guildId: string) {
        return translateChannelRecord(getMutableBasicGuildChannelsForGuild.call(this, guildId));
    };
    ChannelStore.getMutableGuildChannelsForGuild = function (this: typeof ChannelStore, guildId: string) {
        return translateChannelRecord(getMutableGuildChannelsForGuild.call(this, guildId));
    };
    ChannelStore.getMutablePrivateChannels = function (this: typeof ChannelStore) {
        return translateChannelRecord(getMutablePrivateChannels.call(this));
    };
    ChannelStore.getInitialOverlayState = function (this: typeof ChannelStore) {
        return translateChannelRecord(getInitialOverlayState.call(this));
    };
    ChannelStore.getAllThreadsForGuild = function (this: typeof ChannelStore, guildId: string) {
        return translateChannelArray(getAllThreadsForGuild.call(this, guildId));
    };
    ChannelStore.getAllThreadsForParent = function (this: typeof ChannelStore, parentChannelId: string) {
        return translateChannelArray(getAllThreadsForParent.call(this, parentChannelId));
    };
    if (typeof getSortedLinkedChannelsForGuild === "function") {
        ChannelStore.getSortedLinkedChannelsForGuild = function (this: typeof ChannelStore, guildId: string) {
            return translateChannelArray(getSortedLinkedChannelsForGuild.call(this, guildId));
        };
    }
    if (typeof getSortedPrivateChannels === "function") {
        ChannelStore.getSortedPrivateChannels = function (this: typeof ChannelStore) {
            return translateChannelArray(getSortedPrivateChannels.call(this));
        };
    }
}

function restoreChannelStore() {
    if (originalGetChannel) ChannelStore.getChannel = originalGetChannel;
    if (originalGetBasicChannel) ChannelStore.getBasicChannel = originalGetBasicChannel;
    if (originalGetDMChannelFromUserId) ChannelStore.getDMChannelFromUserId = originalGetDMChannelFromUserId;
    if (originalGetMutableBasicGuildChannelsForGuild) ChannelStore.getMutableBasicGuildChannelsForGuild = originalGetMutableBasicGuildChannelsForGuild;
    if (originalGetMutableGuildChannelsForGuild) ChannelStore.getMutableGuildChannelsForGuild = originalGetMutableGuildChannelsForGuild;
    if (originalGetMutablePrivateChannels) ChannelStore.getMutablePrivateChannels = originalGetMutablePrivateChannels;
    if (originalGetInitialOverlayState) ChannelStore.getInitialOverlayState = originalGetInitialOverlayState;
    if (originalGetAllThreadsForGuild) ChannelStore.getAllThreadsForGuild = originalGetAllThreadsForGuild;
    if (originalGetAllThreadsForParent) ChannelStore.getAllThreadsForParent = originalGetAllThreadsForParent;
    if (originalGetSortedLinkedChannelsForGuild) ChannelStore.getSortedLinkedChannelsForGuild = originalGetSortedLinkedChannelsForGuild;
    if (originalGetSortedPrivateChannels) ChannelStore.getSortedPrivateChannels = originalGetSortedPrivateChannels;

    originalGetChannel = undefined;
    originalGetBasicChannel = undefined;
    originalGetDMChannelFromUserId = undefined;
    originalGetMutableBasicGuildChannelsForGuild = undefined;
    originalGetMutableGuildChannelsForGuild = undefined;
    originalGetMutablePrivateChannels = undefined;
    originalGetInitialOverlayState = undefined;
    originalGetAllThreadsForGuild = undefined;
    originalGetAllThreadsForParent = undefined;
    originalGetSortedLinkedChannelsForGuild = undefined;
    originalGetSortedPrivateChannels = undefined;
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
        if (originalGetChannel) return;
        patchChannelStore();
    },

    stop() {
        restoreChannelStore();
        resetTranslations();
    },

    transformSearchMessage(message: MessageWithContent, props: unknown): MessageWithContent {
        if (!settings.store.translateSearchResults || !message.content || !isSearchResultProps(props)) return message;
        return translateSearchMessage(message);
    },
});
