/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { ChannelStore, Constants, RestAPI, SnowflakeUtils, UserStore } from "@webpack/common";

import { LOCAL_PROVIDER_OPTIONS, testcordChat } from "../TestcordAI/aiProvider";

const settings = definePluginSettings({
    provider: {
        type: OptionType.SELECT,
        description: "AI provider to use for summarization",
        options: LOCAL_PROVIDER_OPTIONS,
        default: "testcord",
    },
    groqModel: {
        type: OptionType.STRING,
        description: "Groq model override",
        default: "llama-3.3-70b-versatile",
        hidden: () => settings.store.provider !== "groq",
    },
    temperature: {
        type: OptionType.SLIDER,
        description: "Temperature — 0 = precise, 1 = creative",
        markers: [0, 0.2, 0.5, 0.7, 1.0],
        default: 0.3,
    },
    maxTokens: {
        type: OptionType.NUMBER,
        description: "Max tokens for AI response",
        default: 2000,
    },
    systemPrompt: {
        type: OptionType.STRING,
        description: "System prompt for the AI",
        default: "You are a helpful assistant that summarizes Discord chat conversations. Be concise and factual.",
        multiline: true,
    },
});

const MAX_PAGES = 10;
const PAGE_SIZE = 100;
const MAX_PROMPT_CHARS = 24_000;
const MAX_DISCORD_MESSAGE_LENGTH = 1950;
let isStopped = false;
let operationGeneration = 0;

async function fetchMessages(
    channelId: string,
    limit: number,
    timeframeHours: number | undefined,
    authorId: string | undefined,
    generation: number,
): Promise<Message[]> {
    const messages: Message[] = [];
    let before: string | undefined = undefined;
    const cutoffSnowflake = timeframeHours
        ? SnowflakeUtils.fromTimestamp(Date.now() - timeframeHours * 3600_000)
        : undefined;

    for (let page = 0; page < MAX_PAGES && messages.length < limit; page++) {
        if (isStopped || generation !== operationGeneration) break;

        const res = await RestAPI.get({
            url: Constants.Endpoints.MESSAGES(channelId),
            query: { limit: PAGE_SIZE, ...(before ? { before } : {}) },
            retries: 2,
        }).catch(() => null as any);

        if (isStopped || generation !== operationGeneration) break;

        const batch: Message[] = res?.body ?? [];
        if (!batch.length) break;

        let reachedCutoff = false;
        for (const msg of batch) {
            if (cutoffSnowflake && msg.id < cutoffSnowflake) {
                reachedCutoff = true;
                break;
            }
            if (!authorId || msg.author?.id === authorId) {
                messages.push(msg);
                if (messages.length >= limit) break;
            }
        }

        if (reachedCutoff || messages.length >= limit || batch.length < PAGE_SIZE) break;
        before = batch[batch.length - 1].id;
        await sleep(250);
    }

    return messages.reverse();
}

function formatMessages(messages: Message[]): string {
    const joined = messages.map(m => {
        const author = m.author?.globalName || m.author?.username || "Unknown";
        const time = new Date(m.timestamp).toLocaleString();
        const content = m.content || "(no text)";
        return `[${time}] ${author}: ${content}`;
    }).join("\n");

    if (joined.length <= MAX_PROMPT_CHARS) return joined;

    const tail = joined.slice(-MAX_PROMPT_CHARS);
    const newlineIdx = tail.indexOf("\n");
    return "[...earlier messages omitted due to prompt length cap...]\n" + (newlineIdx !== -1 ? tail.slice(newlineIdx + 1) : tail);
}

function splitMessageChunks(text: string, maxLen = MAX_DISCORD_MESSAGE_LENGTH): string[] {
    if (text.length <= maxLen) return [text];
    const chunks: string[] = [];
    let remaining = text;
    while (remaining.length > maxLen) {
        let splitIdx = remaining.lastIndexOf("\n", maxLen);
        if (splitIdx <= 0) splitIdx = remaining.lastIndexOf(" ", maxLen);
        if (splitIdx <= 0) splitIdx = maxLen;
        chunks.push(remaining.slice(0, splitIdx));
        remaining = remaining.slice(splitIdx).replace(/^\n/, "");
    }
    if (remaining.length > 0) chunks.push(remaining);
    return chunks;
}

interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

async function summarize(messages: ChatMessage[]): Promise<string> {
    return testcordChat({
        provider: settings.store.provider,
        groqModel: settings.store.groqModel,
        messages,
        temperature: settings.store.temperature,
        maxTokens: settings.store.maxTokens,
    });
}

function buildSummaryPrompt(
    formattedMessages: string,
    style: string,
    channelName: string,
    personName?: string,
): ChatMessage[] {
    let styleInstruction: string;
    switch (style) {
        case "short":
            styleInstruction = "Provide a brief 2-3 sentence summary highlighting only the most important points.";
            break;
        case "exact":
            styleInstruction = "Provide a detailed, thorough summary covering all topics discussed, key decisions, notable quotes, and outcomes. Be comprehensive.";
            break;
        case "mid":
        default:
            styleInstruction = "Provide a concise but complete summary covering the main topics, decisions, and outcomes.";
            break;
    }

    const filterNote = personName
        ? `Only messages from ${personName} are included.`
        : "All messages from all users are included.";

    return [
        {
            role: "system",
            content: settings.store.systemPrompt,
        },
        {
            role: "user",
            content: `Summarize the following Discord chat from #${channelName}.

${filterNote}
Summary style: ${styleInstruction}

Chat log:
${formattedMessages}

Provide your summary now.`,
        },
    ];
}

export default definePlugin({
    id: "SummarizeAI",
    name: "SummarizeAI",
    description: "Summarize Discord channel conversations using AI",
    dependencies: ["CommandsAPI"],
    tags: ["Utility"],
    authors: [TestcordDevs.x2b],
    settings,

    commands: [
        {
            name: "summary",
            description: "Summarize a channel's recent messages using AI",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "channel",
                    description: "Channel to summarize",
                    type: ApplicationCommandOptionType.CHANNEL,
                    required: true,
                },
                {
                    name: "style",
                    description: "Summary detail level",
                    type: ApplicationCommandOptionType.STRING,
                    required: false,
                    choices: [
                        { name: "Short", label: "Short", value: "short" },
                        { name: "Medium", label: "Medium", value: "mid" },
                        { name: "Detailed", label: "Detailed", value: "exact" },
                    ],
                },
                {
                    name: "person",
                    description: "Only summarize messages from this user",
                    type: ApplicationCommandOptionType.USER,
                    required: false,
                },
                {
                    name: "timeframe",
                    description: "Hours back to look (e.g. 1, 2, 6, 12, 24)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false,
                },
                {
                    name: "messages",
                    description: "Max messages to fetch (default 100, max 500)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false,
                },
            ],
            execute: async (opts, ctx) => {
                const generation = operationGeneration;
                const channelId: string = findOption(opts, "channel", ctx.channel?.id);
                const channel = ChannelStore.getChannel(channelId);
                if (!channel) {
                    sendBotMessage(ctx.channel.id, { content: "Invalid channel specified." });
                    return;
                }

                const channelName = channel.name || channel.id;
                const style: string = findOption(opts, "style", "mid");
                const personId: string = findOption(opts, "person", "");
                const person = personId ? UserStore.getUser(personId) : null;
                const timeframe: number | undefined = findOption(opts, "timeframe", undefined);
                const msgLimit = Math.min(Math.max(findOption(opts, "messages", 100) || 100, 10), 500);

                sendBotMessage(ctx.channel.id, {
                    content: `> Fetching messages from #${channelName}...`,
                });

                try {
                    const messages = await fetchMessages(
                        channelId,
                        msgLimit,
                        timeframe,
                        personId || undefined,
                        generation,
                    );

                    if (isStopped || generation !== operationGeneration) return;

                    if (messages.length === 0) {
                        sendBotMessage(ctx.channel.id, {
                            content: `> No messages found in #${channelName}${timeframe ? ` from the last ${timeframe}h` : ""}${person ? ` from ${person.username}` : ""}.`,
                        });
                        return;
                    }

                    sendBotMessage(ctx.channel.id, {
                        content: `> Found ${messages.length} messages. Summarizing with ${settings.store.provider}...`,
                    });

                    const formatted = formatMessages(messages);
                    const personName = person?.globalName || person?.username;
                    const prompt = buildSummaryPrompt(formatted, style, channelName, personName);
                    const summary = await summarize(prompt);
                    if (isStopped || generation !== operationGeneration) return;

                    const fullResponse = `**Summary of #${channelName}** (${messages.length} messages${timeframe ? `, last ${timeframe}h` : ""}${person ? `, from ${personName}` : ""}):\n\n${summary}`;
                    for (const chunk of splitMessageChunks(fullResponse)) {
                        sendBotMessage(ctx.channel.id, { content: chunk });
                    }
                } catch (err: any) {
                    if (isStopped || generation !== operationGeneration) return;
                    sendBotMessage(ctx.channel.id, {
                        content: `> Error: ${err?.message || "Failed to generate summary"}`,
                    });
                }
            },
        },
    ],

    start() {
        isStopped = false;
    },

    stop() {
        isStopped = true;
        operationGeneration++;
    },
});
