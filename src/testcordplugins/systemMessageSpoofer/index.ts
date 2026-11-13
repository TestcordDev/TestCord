/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandOptionType, sendBotMessage } from "@api/Commands";
import { ApplicationCommandInputType } from "@api/Commands/types";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { DraftType, MessageActions, UploadAttachmentStore, UploadManager, UserStore, UserUtils } from "@webpack/common";

const CLYDE_USER_ID = "1081004946872352958";
const DISCORD_SYSTEM_USER_ID = "000000000000000000";

const DISCORD_SYSTEM_AUTHOR = {
    id: DISCORD_SYSTEM_USER_ID,
    username: "Discord",
    avatar: "28174a34e77bb5e5310ced9f95cb480b",
    discriminator: "0000",
    public_flags: 0,
    bot: true,
    flags: 0
};

const activeBlobUrls = new Set<string>();

async function resolveUser(userId?: string) {
    if (!userId) return null;
    return UserStore.getUser(userId) ?? await UserUtils.getUser(userId).catch(() => null);
}

function toAuthorPayload(user: {
    id: string;
    username: string;
    globalName?: string | null;
    avatar?: string | null;
    discriminator?: string;
    publicFlags?: number;
    bot?: boolean;
    flags?: number;
}) {
    return {
        id: user.id,
        username: user.username,
        global_name: user.globalName ?? null,
        avatar: user.avatar ?? null,
        discriminator: user.discriminator ?? "0000",
        public_flags: user.publicFlags ?? 0,
        bot: Boolean(user.bot),
        flags: user.flags ?? 0
    };
}

function createBlobUrl(file: File): string {
    const url = URL.createObjectURL(file);
    activeBlobUrls.add(url);
    return url;
}

enum MessageType {
    DEFAULT = 0,
    RECIPIENT_ADD = 1,
    RECIPIENT_REMOVE = 2,
    CALL = 3,
    CHANNEL_NAME_CHANGE = 4,
    CHANNEL_ICON_CHANGE = 5,
    CHANNEL_PINNED_MESSAGE = 6,
    USER_JOIN = 7,
    GUILD_BOOST = 8,
    CHANNEL_FOLLOW_ADD = 12,
    AUTO_MODERATION_ACTION = 24,
    PURCHASE_NOTIFICATION = 44
}

function generateSnowflake() {
    const timestamp = BigInt(Date.now() - 1420070400000) << 22n;
    const random = BigInt(Math.floor(Math.random() * 4096));
    return (timestamp | random).toString();
}

function createNitroMessage(gifterName?: string, duration: string = "1 month") {
    return `${gifterName || "Someone"} has gifted you Discord Nitro for ${duration}!`;
}

function createBoostMessage(boosterName?: string) {
    return `${boosterName || "Someone"} just boosted the server!`;
}

function createClydeMessage(message: string) {
    return message;
}

function createSystemMessage(title: string, message: string) {
    return `${title}: ${message}`;
}

function createAutoModMessage(rule: string, action: string, username?: string) {
    const userText = username ? `${username} triggered` : "A message triggered";
    return `🚨 ${userText} an AutoMod rule: ${rule} - ${action}`;
}

function createPurchaseMessage(item: string, price: string, username?: string) {
    const userText = username ? `${username} purchased` : "Purchase completed for";
    return `🛒 ${userText} ${item} for ${price}`;
}

function dispatchFakeMessage(channelId: string, messageData: any) {
    const messageId = generateSnowflake();
    const timestamp = new Date().toISOString();

    const message = {
        id: messageId,
        type: messageData.type ?? MessageType.DEFAULT,
        content: messageData.content ?? "",
        channel_id: channelId,
        author: messageData.author,
        attachments: messageData.attachments || [],
        embeds: messageData.embeds || [],
        components: messageData.components || [],
        timestamp: timestamp,
        edited_timestamp: null,
        mentions: messageData.mentions || [],
        mention_roles: [],
        mention_everyone: false,
        pinned: false,
        webhook_id: null,
        flags: messageData.flags || 0,
        nonce: messageId,
        tts: false,
        position: 0,
        message_reference: null,
        referenced_message: null,
        interaction: null,
        activity: null,
        application: null,
        application_id: null,
        call: messageData.call ?? null,
        sticker_items: [],
        reactions: []
    };

    MessageActions.receiveMessage(channelId, message);
}

export default definePlugin({
    id: "SystemMessageSpoofer",
    name: "SystemMessageSpoofer",
    description: "Spoof Discord system messages, including nitro gifts, Clyde messages, and verified Discord messages",
    tags: ["Chat", "Fun"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],

    stop() {
        for (const url of activeBlobUrls) {
            URL.revokeObjectURL(url);
        }
        activeBlobUrls.clear();
    },

    commands: [
        {
            name: "spoofnitro",
            description: "Spoof a Discord Nitro gift notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "gifter",
                    description: "User who sent the gift",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "duration",
                    description: "Duration of the Nitro gift",
                    required: false,
                    choices: [
                        { label: "1 Month", name: "1 Month", value: "1 month" },
                        { label: "3 Months", name: "3 Months", value: "3 months" },
                        { label: "1 Year", name: "1 Year", value: "1 year" }
                    ]
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in (defaults to current)",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const gifterId = args.find(x => x.name === "gifter")?.value as string;
                    const nitroDuration = args.find(x => x.name === "duration")?.value as string || "1 month";

                    const gifter = await resolveUser(gifterId);
                    const content = createNitroMessage(gifter?.globalName || gifter?.username, nitroDuration);

                    dispatchFakeMessage(channelId, {
                        type: MessageType.DEFAULT,
                        author: DISCORD_SYSTEM_AUTHOR,
                        content,
                        embeds: [],
                        components: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Nitro gift spoofed!"
                    });
                } catch (error) {
                    console.error("Nitro spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofboost",
            description: "Spoof a server boost notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "booster",
                    description: "User who boosted",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const boosterId = args.find(x => x.name === "booster")?.value as string;

                    const booster = await resolveUser(boosterId);
                    const content = createBoostMessage(booster?.globalName || booster?.username);

                    dispatchFakeMessage(channelId, {
                        type: MessageType.GUILD_BOOST,
                        author: booster ? toAuthorPayload(booster) : DISCORD_SYSTEM_AUTHOR,
                        content,
                        embeds: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Server boost spoofed!"
                    });
                } catch (error) {
                    console.error("Boost spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofclyde",
            description: "Spoof a message from Clyde (Discord's bot)",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "message",
                    description: "Message content from Clyde",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const message = args.find(x => x.name === "message")?.value as string || "";

                    dispatchFakeMessage(channelId, {
                        type: MessageType.DEFAULT,
                        author: {
                            id: CLYDE_USER_ID,
                            username: "Clyde",
                            avatar: null,
                            discriminator: "0000",
                            public_flags: 1 << 16,
                            bot: true,
                            flags: 0
                        },
                        content: createClydeMessage(message),
                        embeds: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Clyde message spoofed!"
                    });
                } catch (error) {
                    console.error("Clyde spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofjoin",
            description: "Spoof a user join notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "User who joined",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.BOOLEAN,
                    name: "show_welcome",
                    description: "Show welcome message",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const userId = args.find(x => x.name === "user")?.value as string;
                    const showWelcome = Boolean(args.find(x => x.name === "show_welcome")?.value);

                    const user = await resolveUser(userId);
                    const username = user ? `<@${user.id}>` : "Unknown User";

                    dispatchFakeMessage(channelId, {
                        type: MessageType.USER_JOIN,
                        author: user ? toAuthorPayload(user) : DISCORD_SYSTEM_AUTHOR,
                        content: showWelcome
                            ? `🎉 Welcome ${username} to the server! 🎉\nPlease read the rules and enjoy your stay!`
                            : `${username} joined the server.`
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Join notification spoofed!"
                    });
                } catch (error) {
                    console.error("Join spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofpin",
            description: "Spoof a message pin notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "User who pinned",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "pinned_message",
                    description: "Content of pinned message",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const userId = args.find(x => x.name === "user")?.value as string;
                    const pinnedContent = (args.find(x => x.name === "pinned_message")?.value as string | undefined)?.trim();

                    const user = await resolveUser(userId);
                    const username = user ? `<@${user.id}>` : "Someone";

                    dispatchFakeMessage(channelId, {
                        type: MessageType.CHANNEL_PINNED_MESSAGE,
                        author: user ? toAuthorPayload(user) : DISCORD_SYSTEM_AUTHOR,
                        content: pinnedContent
                            ? `${username} pinned a message to this channel: "${pinnedContent}"`
                            : `${username} pinned a message to this channel. See all the pins.`
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Pin notification spoofed!"
                    });
                } catch (error) {
                    console.error("Pin spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofcall",
            description: "Spoof a call start/end notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "User who started/ended the call",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "action",
                    description: "Call action",
                    required: true,
                    choices: [
                        { label: "Start Call", name: "Start Call", value: "start" },
                        { label: "End Call", name: "End Call", value: "end" }
                    ]
                },
                {
                    type: ApplicationCommandOptionType.INTEGER,
                    name: "duration",
                    description: "Call duration in minutes (for end)",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const userId = args.find(x => x.name === "user")?.value as string;
                    const action = args.find(x => x.name === "action")?.value as string;
                    const callDuration = Number(args.find(x => x.name === "duration")?.value) || 0;

                    const user = await resolveUser(userId);
                    const username = user ? `<@${user.id}>` : "Someone";

                    const content = action === "start"
                        ? `${username} started a call. Join here!`
                        : `${username} ended the call${callDuration ? ` (Duration: ${callDuration} minutes)` : ""}.`;

                    dispatchFakeMessage(channelId, {
                        type: MessageType.CALL,
                        author: user ? toAuthorPayload(user) : DISCORD_SYSTEM_AUTHOR,
                        content,
                        call: {
                            participants: user ? [user.id] : [],
                            ended_timestamp: action === "end" ? new Date().toISOString() : null
                        },
                        components: action === "start" ? [
                            {
                                type: 1,
                                components: [
                                    {
                                        type: 2,
                                        style: 1,
                                        label: "Join Call",
                                        custom_id: "join_call_button"
                                    }
                                ]
                            }
                        ] : []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Call notification spoofed!"
                    });
                } catch (error) {
                    console.error("Call spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofautomod",
            description: "Spoof an AutoMod action notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "rule",
                    description: "AutoMod rule that was triggered",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "action",
                    description: "Action taken",
                    required: true,
                    choices: [
                        { label: "Block Message", name: "Block Message", value: "block" },
                        { label: "Send Alert", name: "Send Alert", value: "alert" },
                        { label: "Timeout User", name: "Timeout User", value: "timeout" }
                    ]
                },
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "User who triggered it",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const rule = args.find(x => x.name === "rule")?.value as string;
                    const action = args.find(x => x.name === "action")?.value as string;
                    const userId = args.find(x => x.name === "user")?.value as string | undefined;

                    const user = await resolveUser(userId);
                    const actionText = {
                        block: "Message blocked",
                        alert: "Alert sent to moderators",
                        timeout: "User timed out"
                    }[action] || action;
                    const content = createAutoModMessage(rule, actionText, user?.username);

                    dispatchFakeMessage(channelId, {
                        type: MessageType.AUTO_MODERATION_ACTION,
                        author: user ? toAuthorPayload(user) : { ...DISCORD_SYSTEM_AUTHOR, username: "Discord AutoMod" },
                        content,
                        embeds: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ AutoMod notification spoofed!"
                    });
                } catch (error) {
                    console.error("AutoMod spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofsystem",
            description: "Spoof an official Discord system message",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "title",
                    description: "Title of the system message",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "message",
                    description: "System message content",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const title = args.find(x => x.name === "title")?.value as string;
                    const message = args.find(x => x.name === "message")?.value as string;

                    dispatchFakeMessage(channelId, {
                        type: MessageType.DEFAULT,
                        author: DISCORD_SYSTEM_AUTHOR,
                        content: createSystemMessage(title, message),
                        embeds: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ System message spoofed!"
                    });
                } catch (error) {
                    console.error("System spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofpurchase",
            description: "Spoof a purchase notification",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "User who made purchase",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "item",
                    description: "Item purchased",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "price",
                    description: "Price (e.g., $9.99)",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const userId = args.find(x => x.name === "user")?.value as string;
                    const item = args.find(x => x.name === "item")?.value as string;
                    const price = args.find(x => x.name === "price")?.value as string;

                    const user = await resolveUser(userId);
                    const content = createPurchaseMessage(item, price, user?.username);

                    dispatchFakeMessage(channelId, {
                        type: MessageType.PURCHASE_NOTIFICATION,
                        author: user ? toAuthorPayload(user) : { ...DISCORD_SYSTEM_AUTHOR, username: "Discord Shop" },
                        content,
                        embeds: []
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Purchase notification spoofed!"
                    });
                } catch (error) {
                    console.error("Purchase spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofvoice",
            description: "Spoof a voice message",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.ATTACHMENT,
                    name: "audio",
                    description: "Audio file to upload as voice message",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "sender",
                    description: "User who sent the voice message",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.INTEGER,
                    name: "duration",
                    description: "Duration of the voice message in seconds",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                const upload = UploadAttachmentStore.getUpload(ctx.channel.id, "audio", DraftType.SlashCommand);
                UploadManager.clearAll(ctx.channel.id, DraftType.SlashCommand);

                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const audioOpt = args.find(x => x.name === "audio")?.value as any;
                    const senderId = args.find(x => x.name === "sender")?.value as string;
                    const voiceDuration = Number(args.find(x => x.name === "duration")?.value) || upload?.durationSecs || 5;

                    const sender = await resolveUser(senderId);
                    if (!sender) {
                        sendBotMessage(ctx.channel.id, { content: "❌ Could not find the specified sender user." });
                        return;
                    }

                    const file = upload?.item?.file;
                    const url = file ? createBlobUrl(file) : (typeof audioOpt?.url === "string" ? audioOpt.url : undefined);
                    if (!url) {
                        sendBotMessage(ctx.channel.id, { content: "❌ No audio file uploaded." });
                        return;
                    }

                    const attachment = {
                        id: generateSnowflake(),
                        filename: file?.name || upload?.filename || audioOpt?.filename || "voice-message.ogg",
                        size: file?.size ?? audioOpt?.size ?? 1024,
                        url,
                        proxy_url: audioOpt?.proxy_url || url,
                        content_type: file?.type || upload?.mimeType || audioOpt?.content_type || "audio/ogg",
                        width: null,
                        height: null,
                        flags: 0,
                        waveform: upload?.waveform || "AA==",
                        duration_secs: voiceDuration
                    };

                    dispatchFakeMessage(channelId, {
                        type: MessageType.DEFAULT,
                        author: toAuthorPayload(sender),
                        content: "",
                        attachments: [attachment],
                        flags: 1 << 13
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Voice message spoofed!"
                    });
                } catch (error) {
                    console.error("Voice spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        },

        {
            name: "spoofmedia",
            description: "Spoof a media message with file upload",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.ATTACHMENT,
                    name: "file",
                    description: "File to upload (image, video, etc.)",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "sender",
                    description: "User who sent the media",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "caption",
                    description: "Optional caption for the media",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel to send in",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                const upload = UploadAttachmentStore.getUpload(ctx.channel.id, "file", DraftType.SlashCommand);
                UploadManager.clearAll(ctx.channel.id, DraftType.SlashCommand);

                try {
                    const channelId = args.find(x => x.name === "channel")?.value ?? ctx.channel.id;
                    const fileOpt = args.find(x => x.name === "file")?.value as any;
                    const senderId = args.find(x => x.name === "sender")?.value as string;
                    const caption = args.find(x => x.name === "caption")?.value as string || "";

                    const sender = await resolveUser(senderId);
                    if (!sender) {
                        sendBotMessage(ctx.channel.id, { content: "❌ Could not find the specified sender user." });
                        return;
                    }

                    const file = upload?.item?.file;
                    const url = file ? createBlobUrl(file) : (typeof fileOpt?.url === "string" ? fileOpt.url : undefined);
                    if (!url) {
                        sendBotMessage(ctx.channel.id, { content: "❌ No media file uploaded." });
                        return;
                    }

                    const attachment = {
                        id: generateSnowflake(),
                        filename: file?.name || upload?.filename || fileOpt?.filename || "attachment",
                        size: file?.size ?? fileOpt?.size ?? 0,
                        url,
                        proxy_url: fileOpt?.proxy_url || url,
                        content_type: file?.type || upload?.mimeType || fileOpt?.content_type || "application/octet-stream",
                        width: fileOpt?.width || null,
                        height: fileOpt?.height || null,
                        spoiler: Boolean(upload?.spoiler),
                        flags: 0
                    };

                    dispatchFakeMessage(channelId, {
                        type: MessageType.DEFAULT,
                        author: toAuthorPayload(sender),
                        content: caption,
                        attachments: [attachment]
                    });

                    sendBotMessage(ctx.channel.id, {
                        content: "✅ Media message spoofed!"
                    });
                } catch (error) {
                    console.error("Media spoof error:", error);
                    sendBotMessage(ctx.channel.id, {
                        content: `❌ Error: ${error}`
                    });
                }
            }
        }
    ]
});
