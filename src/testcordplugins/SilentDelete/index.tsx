/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { ChannelStore, Constants, Menu, RestAPI, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    replacementText: {
        type: OptionType.STRING,
        description: "Text to replace the message with before deletion.",
        default: "** **"
    },
    deleteDelay: {
        type: OptionType.NUMBER,
        description: "Delay in milliseconds before deleting the replacement message (recommended: 100-500).",
        default: 200
    },
    suppressNotifications: {
        type: OptionType.BOOLEAN,
        description: "Suppress notifications when replacing the message (prevents pinging mentioned users).",
        default: true
    },
    deleteOriginal: {
        type: OptionType.BOOLEAN,
        description: "Delete the original message from server. If disabled, the original message will reappear on client restart.",
        default: true
    },
    purgeInterval: {
        type: OptionType.NUMBER,
        description: "Delay in milliseconds between each message deletion during /silentpurge (recommended: 500-1000 to avoid rate limits).",
        default: 500
    },
    accentColor: {
        type: OptionType.STRING,
        description: "Accent color for the Silent Delete icon (hex code).",
        default: "#ed4245"
    }
});

const MAX_PURGE_SCAN_PAGES = 20;
let stopRequested = false;
let pluginStarted = false;
let isPurging = false;
let operationGeneration = 0;

const isOperationStopped = (generation: number) => stopRequested || generation !== operationGeneration;

const getAccentColor = () => settings.store.accentColor || "#ed4245";

const SilentDeleteIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill={getAccentColor()}>
        <path d="M15 3.999V2H9V3.999H3V5.999H21V3.999H15Z" />
        <path d="M5 6.99902V18.999C5 20.101 5.897 20.999 7 20.999H17C18.103 20.999 19 20.101 19 18.999V6.99902H5ZM11 17H9V11H11V17ZM15 17H13V11H15V17Z" />
    </svg>
);

async function sleepAbortable(ms: number, generation = operationGeneration): Promise<boolean> {
    const end = Date.now() + Math.max(0, ms);
    while (!isOperationStopped(generation) && Date.now() < end) {
        await sleep(Math.min(100, end - Date.now()));
    }
    return !isOperationStopped(generation);
}

async function requestWithRateLimit<T>(fn: () => Promise<T>, allowWhenStopping = false, generation = operationGeneration): Promise<T> {
    for (let attempt = 0; attempt <= 4; attempt++) {
        if (isOperationStopped(generation) && !allowWhenStopping) {
            throw new Error("SilentDelete aborted");
        }
        try {
            return await fn();
        } catch (err: any) {
            const status = err?.status ?? err?.httpStatus;
            if (status === 429 && attempt < 4 && (!isOperationStopped(generation) || allowWhenStopping)) {
                const retryAfterSec = Number(
                    err?.body?.retry_after
                    ?? err?.headers?.["retry-after"]
                    ?? err?.headers?.["Retry-After"]
                    ?? 1
                );
                const waitMs = Math.min(Math.max((Number.isFinite(retryAfterSec) ? retryAfterSec : 1) * 1000 + 150, 250), 30_000);
                if (allowWhenStopping) {
                    await sleep(waitMs);
                } else if (!(await sleepAbortable(waitMs, generation))) {
                    throw new Error("SilentDelete aborted");
                }
                continue;
            }
            throw err;
        }
    }
    throw new Error("Rate limit retries exhausted");
}

async function silentDeleteMessage(channelId: string, messageId: string, deleteOriginal = true, generation = operationGeneration): Promise<boolean> {
    if (isOperationStopped(generation)) return false;
    try {
        const { replacementText = "** **", deleteDelay = 200, suppressNotifications = true, deleteOriginal: shouldDelete = true } = settings.store;

        const response = await requestWithRateLimit(() => RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: {
                content: replacementText,
                flags: suppressNotifications ? 4096 : 0,
                mobile_network_type: "unknown",
                nonce: messageId,
                tts: false
            }
        }), false, generation);

        await sleep(Math.max(0, deleteDelay));
        await requestWithRateLimit(
            () => RestAPI.del({ url: Constants.Endpoints.MESSAGE(channelId, response.body.id) }),
            true,
            generation
        );

        if (deleteOriginal && shouldDelete && !isOperationStopped(generation)) {
            await sleep(100);
            await requestWithRateLimit(() => RestAPI.del({ url: Constants.Endpoints.MESSAGE(channelId, messageId) }), false, generation);
        }

        return true;
    } catch (error) {
        if (!(error instanceof Error && error.message === "SilentDelete aborted")) {
            console.error("[SilentDelete] Error:", error);
        }
        return false;
    }
}

const messageContextMenuPatch: NavContextMenuPatchCallback = (children, { message }) => {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!message || !currentUserId || message.author?.id !== currentUserId || !message.deleted) return;

    const group = findGroupChildrenByChildId("remove-message-history", children) ?? children;
    group.push(
        <Menu.MenuItem
            id="silent-delete-history"
            label={<span style={{ color: getAccentColor() }}>Silent Delete History</span>}
            action={() => silentDeleteMessage(message.channel_id, message.id, false)}
            icon={SilentDeleteIcon}
        />
    );
};

export default definePlugin({
    id: "SilentDelete",
    name: "SilentDelete",
    description: "\"Silently\" deletes a message. Bypass message loggers by replacing the message with a placeholder.",
    tags: ["Chat", "Privacy"],
    authors: [
        { name: "Aurick", id: 1348025017233047634n },
        { name: "appleflyer", id: 1209096766075703368n }, TestcordDevs.nnenaza
    ],
    dependencies: ["MessagePopoverAPI", "CommandsAPI"],
    settings,

    contextMenus: {
        "message": messageContextMenuPatch
    },

    start() {
        pluginStarted = true;
        stopRequested = false;
    },

    stop() {
        pluginStarted = false;
        stopRequested = true;
        operationGeneration++;
    },

    commands: [
        {
            name: "silentpurge",
            description: "Silently delete your recent messages in this channel",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [{
                name: "count",
                description: "Number of your messages to silently delete (1-100)",
                type: ApplicationCommandOptionType.INTEGER,
                required: true,
            }],
            execute: (opts, ctx) => {
                if (!pluginStarted) return;
                const rawCount = findOption(opts, "count", 0);
                if (!rawCount || rawCount < 1) return;
                const count = Math.min(rawCount, 100);

                const channelId = ctx.channel.id;
                const currentUserId = UserStore.getCurrentUser()?.id;
                if (!currentUserId) return;

                if (isPurging) {
                    sendBotMessage(channelId, { content: "A silent purge is already running." });
                    return;
                }

                isPurging = true;
                stopRequested = false;
                const generation = operationGeneration;

                (async () => {
                    try {
                        const userMessages: any[] = [];
                        let lastMessageId: string | undefined;
                        let pagesScanned = 0;

                        while (userMessages.length < count && pagesScanned < MAX_PURGE_SCAN_PAGES && !isOperationStopped(generation)) {
                            pagesScanned++;
                            const response = await requestWithRateLimit(() => RestAPI.get({
                                url: Constants.Endpoints.MESSAGES(channelId),
                                query: { limit: 100, ...(lastMessageId && { before: lastMessageId }) }
                            }), false, generation);

                            if (isOperationStopped(generation)) break;
                            const messages = response.body;
                            if (!messages?.length) break;

                            for (const msg of messages) {
                                if (msg.author?.id === currentUserId) {
                                    userMessages.push(msg);
                                    if (userMessages.length >= count) break;
                                }
                            }

                            lastMessageId = messages[messages.length - 1].id;
                            if (messages.length < 100) break;
                            if (!(await sleepAbortable(150, generation))) break;
                        }

                        if (!userMessages.length || isOperationStopped(generation)) {
                            if (stopRequested && generation === operationGeneration) {
                                sendBotMessage(channelId, { content: "Silent purge stopped." });
                            }
                            return;
                        }

                        const purgeInterval = Math.max(200, settings.store.purgeInterval || 500);
                        let successCount = 0;

                        for (let i = 0; i < userMessages.length; i++) {
                            if (isOperationStopped(generation)) break;
                            if (await silentDeleteMessage(channelId, userMessages[i].id, true, generation)) successCount++;
                            if (i < userMessages.length - 1 && !(await sleepAbortable(purgeInterval, generation))) break;
                        }

                        if (generation !== operationGeneration) return;
                        sendBotMessage(channelId, {
                            content: stopRequested
                                ? `Silent purge stopped after deleting ${successCount} message(s).`
                                : `Successfully silently deleted ${successCount} message(s).`
                        });
                    } catch (error) {
                        if (!(error instanceof Error && error.message === "SilentDelete aborted")) {
                            console.error("[SilentDelete] Error during silent purge:", error);
                        }
                    } finally {
                        isPurging = false;
                    }
                })();
            }
        }
    ],

    messagePopoverButton: {
        icon: SilentDeleteIcon,
        render(msg: Message) {
            if (msg.author?.id !== UserStore.getCurrentUser()?.id || msg.deleted) return null;

            return {
                label: "Silent Delete",
                icon: SilentDeleteIcon,
                message: msg,
                channel: ChannelStore.getChannel(msg.channel_id),
                onClick: () => silentDeleteMessage(msg.channel_id, msg.id),
                dangerous: true
            };
        }
    }
});
