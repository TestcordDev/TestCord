/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated, Samu and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { FluxDispatcher } from "@webpack/common";

const MessageStore = findByPropsLazy("getMessage", "getMessages");
const ChannelStore = findByPropsLazy("getDMFromUserId");
const DeleteMessageStore = findByPropsLazy("deleteMessage");
const UserStore = findByPropsLazy("getCurrentUser");

const settings = definePluginSettings({
    deleteAfterValue: {
        type: OptionType.NUMBER,
        description: "Delete messages after (value)",
        default: 24
    },
    timeUnit: {
        type: OptionType.SELECT,
        description: "Time unit for deletion",
        options: [
            { label: "Seconds", value: "seconds" },
            { label: "Minutes", value: "minutes" },
            { label: "Hours", value: "hours" }
        ],
        default: "hours"
    },
    userSpecificTimes: {
        type: OptionType.STRING,
        description: "User-specific deletion times Example:\n123456789:30:seconds\n987654321:5:minutes\n456789123:2:hours",
        default: ""
    },
    targetUsers: {
        type: OptionType.STRING,
        description: "Only delete messages from these User IDs (comma-separated, leave empty for all)",
        default: ""
    },
    excludedUsers: {
        type: OptionType.STRING,
        description: "Excluded User IDs (comma-separated)",
        default: ""
    }
});

interface DiscordAPIError {
    status: number;
    body?: {
        retry_after?: number;
    };
    message?: string;
}

interface TrackedDmMessage {
    timestamp: number;
    userId: string;
    channelId: string;
    retries: number;
    nextAttemptAt?: number;
}

const MAX_MESSAGE_RETRIES = 3;

export default definePlugin({
    id: "AutoDeleteDMs",
    name: "AutoDeleteDMs",
    description: "Automatically deletes DMs after a specified time period",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    settings,

    messageTimestamps: new Map<string, TrackedDmMessage>(),
    cleanupInterval: null as NodeJS.Timeout | null,
    deletionQueue: [] as Array<{ messageId: string; channelId: string; }>,
    isProcessingQueue: false,
    isRunning: false,
    retryDelay: 1000,
    maxRetryDelay: 300000,
    rateLimitHits: 0,
    rateLimitUntil: 0,

    start() {
        this.isRunning = true;
        this.handleNewMessage = this.handleNewMessage.bind(this);
        FluxDispatcher.subscribe("MESSAGE_CREATE", this.handleNewMessage);
        if (this.messageTimestamps.size > 0) {
            this.ensureCleanupInterval();
        }
    },

    stop() {
        this.isRunning = false;
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", this.handleNewMessage);
        this.stopCleanupInterval();
        this.messageTimestamps.clear();
        this.deletionQueue = [];
        this.isProcessingQueue = false;
        this.retryDelay = 1000;
        this.rateLimitHits = 0;
        this.rateLimitUntil = 0;
    },

    parseUserIds(raw: string): Set<string> {
        const ids = new Set<string>();
        if (!raw) return ids;
        for (const token of raw.split(/[\s,]+/)) {
            const trimmed = token.trim();
            if (/^\d{17,20}$/.test(trimmed)) {
                ids.add(trimmed);
            }
        }
        return ids;
    },

    isChannelExcluded(channel: any): boolean {
        const recipients: string[] = Array.isArray(channel?.recipients) ? channel.recipients : [];
        if (recipients.length === 0) return false;
        const excluded = this.parseUserIds(settings.store.excludedUsers);
        if (excluded.size === 0) return false;
        return recipients.some(id => excluded.has(id));
    },

    getDeleteTime(userId: string): number {
        const userSpecific = settings.store.userSpecificTimes
            .split("\n")
            .map(line => line.trim())
            .filter(Boolean)
            .find(line => line.startsWith(userId + ":"));

        if (userSpecific) {
            const [, value, unit] = userSpecific.split(":");
            const parsed = parseFloat(value);
            if (Number.isFinite(parsed) && parsed > 0) {
                return this.convertToMilliseconds(parsed, unit?.trim());
            }
        }

        const defaultVal = parseFloat(String(settings.store.deleteAfterValue));
        const safeVal = Number.isFinite(defaultVal) && defaultVal > 0 ? defaultVal : 24;
        return this.convertToMilliseconds(safeVal, settings.store.timeUnit);
    },

    convertToMilliseconds(value: number, unit: string | undefined): number {
        switch (unit ?? "hours") {
            case "seconds": return value * 1000;
            case "minutes": return value * 60 * 1000;
            case "hours": return value * 60 * 60 * 1000;
            default: return value * 60 * 60 * 1000;
        }
    },

    handleNewMessage(event: { message: any; optimistic?: boolean; }) {
        try {
            if (!this.isRunning || event?.optimistic) return;

            const { message } = event;
            if (!message?.id || !message?.channel_id || !message?.author?.id) {
                return;
            }

            const currentUser = UserStore.getCurrentUser();
            if (!currentUser?.id || message.author.id !== currentUser.id) {
                return;
            }

            const channel = ChannelStore.getChannel(message.channel_id);
            if (!channel?.isPrivate?.()) return;

            const recipients: string[] = Array.isArray(channel.recipients) ? channel.recipients : [];
            const recipientId = recipients[0];
            if (!recipientId) return;

            if (this.isChannelExcluded(channel)) {
                return;
            }

            const targetUsers = this.parseUserIds(settings.store.targetUsers);
            if (targetUsers.size > 0 && !recipients.some(id => targetUsers.has(id))) {
                return;
            }

            this.messageTimestamps.set(message.id, {
                timestamp: Date.now(),
                userId: recipientId,
                channelId: message.channel_id,
                retries: 0,
            });

            this.ensureCleanupInterval();
        } catch (err) {
            console.error("[AutoDeleteDMs] Error in handleNewMessage:", err);
        }
    },

    async processQueue() {
        if (this.isProcessingQueue || this.deletionQueue.length === 0) return;

        this.isProcessingQueue = true;
        const item = this.deletionQueue.shift();
        let delayMs = 2500;
        try {
            if (!item) return;

            const channel = ChannelStore.getChannel(item.channelId);
            if (!channel || this.isChannelExcluded(channel)) {
                return;
            }
            const message = await this.safeGetMessage(item.messageId, item.channelId);
            if (!message) {
                return;
            }

            await this.safeDeleteMessage(item.channelId, item.messageId);
            this.rateLimitHits = 0;
            this.retryDelay = 1000;
        } catch (error: any) {
            if (item) {
                this.handleDeletionError(error, item);
                if (error?.status === 429) delayMs = Math.max(delayMs, this.retryDelay);
            }
        } finally {
            await sleep(delayMs);
            this.isProcessingQueue = false;
            if (this.isRunning && this.deletionQueue.length > 0) this.processQueue();
        }
    },

    async safeGetMessage(messageId: string, channelId: string) {
        try {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return null;

            const cachedMessage = MessageStore.getMessage(channelId, messageId);
            if (cachedMessage?.author?.id === currentUserId) {
                return cachedMessage;
            }
            try {
                const channel = ChannelStore.getChannel(channelId);
                if (!channel?.isPrivate?.()) return null;

                const messages = await MessageStore.getMessages(channelId)
                    .fetch({ limit: 1, around: messageId })
                    .catch(() => null);

                const fetchedMessage = messages?.get(messageId);
                return fetchedMessage?.author?.id === currentUserId ? fetchedMessage : null;
            } catch {
                return null;
            }
        } catch {
            return null;
        }
    },

    async safeDeleteMessage(channelId: string, messageId: string, retryCount = 0) {
        try {
            await DeleteMessageStore.deleteMessage(channelId, messageId);
        } catch (error) {
            const discordError = error as DiscordAPIError;
            if (discordError?.status === 429 && retryCount < MAX_MESSAGE_RETRIES) {
                const retryAfter = Number(discordError.body?.retry_after);
                const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 5;
                await sleep(waitSec * 1000);
                if (!this.isRunning) return;
                return this.safeDeleteMessage(channelId, messageId, retryCount + 1);
            }
            throw error;
        }
    },

    handleDeletionError(error: unknown, item: { messageId: string; channelId: string; }) {
        const discordError = error as DiscordAPIError;
        if (discordError?.status === 404 || discordError?.status === 403) {
            return;
        }
        if (discordError?.status === 429) {
            this.rateLimitHits++;
            const retryAfter = Number(discordError.body?.retry_after);
            const retryMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.retryDelay;
            this.retryDelay = Number.isFinite(retryAfter) && retryAfter > 0
                ? retryMs
                : Math.min(this.retryDelay * Math.pow(2, this.rateLimitHits), this.maxRetryDelay);
            this.deletionQueue.unshift(item);
        } else {
            console.error("[AutoDeleteDMs] Unexpected error:", error);
        }
    },

    async checkMessages() {
        if (this.isProcessingQueue) return;

        if (this.messageTimestamps.size === 0) {
            this.stopCleanupInterval();
            return;
        }

        if (Date.now() < this.rateLimitUntil) return;

        this.isProcessingQueue = true;
        try {
            const now = Date.now();
            const messagesToProcess = Array.from(this.messageTimestamps.entries());

            for (const [messageId, data] of messagesToProcess) {
                if (!this.isRunning) break;

                try {
                    const channel = ChannelStore.getChannel(data.channelId);
                    if (channel && this.isChannelExcluded(channel)) {
                        this.messageTimestamps.delete(messageId);
                        continue;
                    }

                    if (data.nextAttemptAt && Date.now() < data.nextAttemptAt) {
                        continue;
                    }

                    const deleteAfterMs = this.getDeleteTime(data.userId);
                    const timeSinceMessage = now - data.timestamp;

                    if (timeSinceMessage >= deleteAfterMs) {
                        try {
                            await DeleteMessageStore.deleteMessage(data.channelId, messageId);
                            this.messageTimestamps.delete(messageId);
                            this.rateLimitHits = 0;
                            this.retryDelay = 1000;
                        } catch (error) {
                            const discordError = error as DiscordAPIError;
                            if (discordError?.status === 429) {
                                data.retries = (data.retries ?? 0) + 1;
                                if (data.retries > MAX_MESSAGE_RETRIES) {
                                    console.warn(`[AutoDeleteDMs] Dropping message ${messageId} after ${MAX_MESSAGE_RETRIES} rate-limited retries.`);
                                    this.messageTimestamps.delete(messageId);
                                } else {
                                    const retryAfterSec = Number(discordError.body?.retry_after);
                                    const hasServerRetry = Number.isFinite(retryAfterSec) && retryAfterSec > 0;
                                    const backoffMs = hasServerRetry
                                        ? retryAfterSec * 1000 + 150
                                        : Math.min(2000 * Math.pow(2, data.retries - 1) + 150, this.maxRetryDelay);
                                    const resumeAt = Date.now() + backoffMs;
                                    data.nextAttemptAt = resumeAt;
                                    this.rateLimitUntil = resumeAt;
                                    break;
                                }
                            } else {
                                if (discordError?.status !== 404 && discordError?.status !== 403) {
                                    console.error("[AutoDeleteDMs] Failed to delete message:", error);
                                }
                                this.messageTimestamps.delete(messageId);
                            }
                        }
                    }
                } catch (err) {
                    console.error("[AutoDeleteDMs] Error processing message:", messageId, err);
                    this.messageTimestamps.delete(messageId);
                }
            }
        } catch (err) {
            console.error("[AutoDeleteDMs] Error in checkMessages:", err);
        } finally {
            this.isProcessingQueue = false;
            if (this.messageTimestamps.size === 0) {
                this.stopCleanupInterval();
            }
        }
    },

    ensureCleanupInterval() {
        if (this.cleanupInterval || this.messageTimestamps.size === 0 || !this.isRunning) return;
        this.cleanupInterval = setInterval(() => {
            void this.checkMessages();
        }, 2000);
    },

    stopCleanupInterval() {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }
    }
});
