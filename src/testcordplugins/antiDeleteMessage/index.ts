/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { ChannelToolbarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { BackupRestoreIcon } from "@components/Icons";
import definePlugin, { OptionType } from "@utils/types";
import { Constants, MessageActions, React, RestAPI, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    isEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable automatic message restoration (toggle with toolbar button)",
        default: true,
    },
    dmProtection: {
        type: OptionType.BOOLEAN,
        description: "Also protect DMs (not just servers)",
        default: false,
    },
    maxCacheSize: {
        type: OptionType.NUMBER,
        description: "Maximum number of messages kept in cache",
        default: 500,
    },
    serverBlacklist: {
        type: OptionType.STRING,
        description: "Server IDs to ignore (comma-separated). Messages sent in these servers will NOT be resent.",
        default: "",
        placeholder: "e.g. 123456789, 987654321",
    }
});

const DB_KEY = "AntiDeleteMessage_cache";
const RESEND_COOLDOWN_MS = 15_000;
const ENABLED_KEYS = ["isEnabled"] satisfies Array<"isEnabled">;

interface CachedMessage {
    content: string;
    channelId: string;
    nonce: string;
    guildId?: string;
    messageReference?: {
        channel_id: string;
        message_id: string;
        guild_id?: string;
    };
    savedAt: number; // timestamp for cache cleanup
}

// In-memory cache — mirror of IndexedDB for fast access
let memCache: Record<string, CachedMessage> = {};
let dbLoaded = false;
let isActive = false;
const resendTimers = new Set<ReturnType<typeof setTimeout>>();
const selfDeletedIds = new Set<string>();
const resentNonces = new Set<string>();
const recentResends = new Map<string, number>();
let origDeleteMessage: typeof MessageActions.deleteMessage | null = null;
let wrappedDeleteMessage: typeof MessageActions.deleteMessage | null = null;

function pruneRecentResends(now: number) {
    for (const [key, expiresAt] of recentResends) {
        if (expiresAt <= now) recentResends.delete(key);
    }
}

// Load cache from IndexedDB on startup
async function loadCache() {
    try {
        const stored = await DataStore.get<Record<string, CachedMessage>>(DB_KEY);
        if (stored) {
            memCache = stored;
        }
        dbLoaded = true;
    } catch (e) {
        console.warn("[AntiDeleteMessage] Failed to load cache:", e);
        dbLoaded = true;
    }
}

// Persist cache to IndexedDB (debounced to avoid writing on every message)
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
        try {
            await DataStore.set(DB_KEY, memCache);
        } catch (e) {
            console.warn("[AntiDeleteMessage] Failed to save cache:", e);
        }
    }, 1000); // writes to disk 1s after the last received message
}

function getBlacklistedGuildIds(): Set<string> {
    const raw = settings.store.serverBlacklist ?? "";
    return new Set(
        raw.split(",")
            .map(s => s.trim())
            .filter(s => s.length > 0)
    );
}

function addToCache(messageId: string, data: CachedMessage) {
    const maxSize = settings.store.maxCacheSize ?? 500;

    // Evict oldest entries if cache exceeds the limit
    const ids = Object.keys(memCache);
    if (ids.length >= maxSize) {
        // Sort by savedAt and remove the oldest 10%
        const sorted = ids.sort((a, b) => (memCache[a].savedAt ?? 0) - (memCache[b].savedAt ?? 0));
        const toDelete = Math.max(1, Math.floor(maxSize * 0.1));
        for (let i = 0; i < toDelete; i++) delete memCache[sorted[i]];
    }

    memCache[messageId] = data;
    scheduleSave();
}

async function resendMessage(cached: CachedMessage) {
    try {
        const body: any = {
            content: cached.content,
            flags: 0,
            mobile_network_type: "unknown",
            nonce: cached.nonce, // same nonce = same visual position in chat
            tts: false,
        };

        if (cached.messageReference) {
            body.message_reference = cached.messageReference;
        }

        await RestAPI.post({
            url: Constants.Endpoints.MESSAGES(cached.channelId),
            body
        });
    } catch (err) {
        resentNonces.delete(cached.nonce);
        console.warn("[AntiDeleteMessage] Failed to resend message:", err);
    }
}

function AntiDeleteIcon({ size = 18, width, height, className }: { size?: number; width?: number; height?: number; className?: string; } = {}) {
    const s = size ?? width ?? height ?? 18;
    return React.createElement(BackupRestoreIcon, { width: s, height: s, className });
}

export default definePlugin({
    id: "AntiDeleteMessage",
    name: "AntiDeleteMessage",
    description: "Automatically resends your messages if someone deletes them. Cache persisted across restarts.",
    tags: ["Privacy", "Notifications", "Nightcord"],
    authors: [{ name: "Nightcord", id: 0n }],
    dependencies: ["HeaderBarAPI"],
    enabledByDefault: false,
    settings,

    headerBarButton: {
        location: "channeltoolbar" as const,
        icon: AntiDeleteIcon,
        label: "Toggle AntiDeleteMessage",
        render() {
            const { isEnabled } = settings.use(ENABLED_KEYS);
            return React.createElement(ChannelToolbarButton, {
                icon: AntiDeleteIcon,
                tooltip: isEnabled ? "AntiDelete: ON (click to disable)" : "AntiDelete: OFF (click to enable)",
                onClick: () => {
                    settings.store.isEnabled = !settings.store.isEnabled;
                },
                selected: isEnabled,
                style: isEnabled ? { color: "var(--status-positive)" } : undefined
            });
        }
    },

    flux: {
        MESSAGE_CREATE({ message, guildId, optimistic }: {
            message?: {
                id?: string;
                author?: { id?: string; };
                content?: string;
                channel_id?: string;
                nonce?: string;
                state?: string;
                message_reference?: any;
                attachments?: { url: string; }[];
            };
            guildId?: string;
            optimistic?: boolean;
        }) {
            if (!settings.store.isEnabled || !dbLoaded || optimistic) return;
            if (!message?.id || !message.channel_id || message.state === "SENDING") return;
            if (message.id === message.nonce) return;

            const currentUser = UserStore.getCurrentUser();
            if (!currentUser || message.author?.id !== currentUser.id) return;

            // Ignore messages with no text content (stickers, etc.)
            if (!message.content?.trim()) return;

            // Ignore messages that we just resent so AutoMod never triggers an infinite loop
            const now = Date.now();
            pruneRecentResends(now);
            if (message.nonce && resentNonces.delete(message.nonce)) return;
            const resendKey = `${message.channel_id}:${message.content}`;
            if ((recentResends.get(resendKey) ?? 0) > now) return;

            // Ignore DMs if the option is disabled
            if (!guildId && !settings.store.dmProtection) return;

            // Ignore servers in the blacklist
            if (guildId && getBlacklistedGuildIds().has(guildId)) return;

            addToCache(message.id, {
                content: message.content,
                channelId: message.channel_id,
                nonce: message.id,
                guildId,
                messageReference: message.message_reference,
                savedAt: now,
            });
        },

        MESSAGE_DELETE({ id, mlDeleted }: { id: string; channelId: string; mlDeleted?: boolean; }) {
            if (!id) return;

            const selfDeleted = selfDeletedIds.delete(id);
            if (mlDeleted || selfDeleted) {
                if (memCache[id]) {
                    delete memCache[id];
                    scheduleSave();
                }
                return;
            }

            if (!settings.store.isEnabled) return;

            const cached = memCache[id];
            if (!cached) return;

            // Remove from cache immediately so each message can be resent at most once
            delete memCache[id];
            scheduleSave();

            // Check blacklist at delete-time too (in case the setting changed)
            if (cached.guildId && getBlacklistedGuildIds().has(cached.guildId)) {
                return;
            }

            const now = Date.now();
            pruneRecentResends(now);
            const resendKey = `${cached.channelId}:${cached.content}`;
            if ((recentResends.get(resendKey) ?? 0) > now) return;

            recentResends.set(resendKey, now + RESEND_COOLDOWN_MS);
            resentNonces.add(cached.nonce);

            const timer = setTimeout(() => {
                resendTimers.delete(timer);
                if (!isActive || !settings.store.isEnabled) return;
                void resendMessage(cached);
            }, 400);
            resendTimers.add(timer);
        },
    },

    async start() {
        isActive = true;
        if (MessageActions?.deleteMessage && MessageActions.deleteMessage !== wrappedDeleteMessage) {
            const orig = MessageActions.deleteMessage;
            origDeleteMessage = orig;
            wrappedDeleteMessage = function (this: unknown, channelId: string, messageId: string, ...rest: unknown[]) {
                if (isActive && messageId) {
                    selfDeletedIds.add(messageId);
                    if (memCache[messageId]) {
                        delete memCache[messageId];
                        scheduleSave();
                    }
                }
                return (orig as (...args: unknown[]) => unknown).call(this, channelId, messageId, ...rest);
            } as typeof MessageActions.deleteMessage;
            MessageActions.deleteMessage = wrappedDeleteMessage;
        }
        await loadCache();
    },

    stop() {
        isActive = false;
        if (origDeleteMessage && MessageActions?.deleteMessage === wrappedDeleteMessage) {
            MessageActions.deleteMessage = origDeleteMessage;
        }
        origDeleteMessage = null;
        wrappedDeleteMessage = null;

        for (const timer of resendTimers) clearTimeout(timer);
        resendTimers.clear();
        selfDeletedIds.clear();
        resentNonces.clear();
        recentResends.clear();

        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
            // Final synchronous save
            DataStore.set(DB_KEY, memCache).catch(() => {});
        }
        memCache = {};
        dbLoaded = false;
    }
});
