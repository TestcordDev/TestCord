/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { ApplicationCommandInputType } from "@api/Commands/types";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { FluxDispatcher, UserStore } from "@webpack/common";

const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();

export default definePlugin({
    id: "Impersonate",
    name: "Impersonate",
    description: "Impersonate a user and have them send a message",
    tags: ["Fun", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],

    commands: [
        {
            name: "impersonate",
            description: "Impersonate a user.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    type: ApplicationCommandOptionType.USER,
                    name: "user",
                    description: "The user you wish to impersonate.",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.STRING,
                    name: "message",
                    description: "The message you would like this user to say.",
                    required: true
                },
                {
                    type: ApplicationCommandOptionType.CHANNEL,
                    name: "channel",
                    description: "Channel the impersonated message should be sent in.",
                    required: false
                },
                {
                    type: ApplicationCommandOptionType.INTEGER,
                    name: "delay",
                    description: "Delay for the impersonated message to appear on your client (in seconds).",
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                try {
                    const userId = findOption<string>(args, "user");
                    const content = findOption<string>(args, "message", "");
                    const channelId = findOption<string>(args, "channel", ctx.channel.id);
                    const delay = findOption<number>(args, "delay");

                    const user = userId ? UserStore.getUser(userId) : undefined;
                    if (!user) {
                        sendBotMessage(ctx.channel.id, {
                            content: "User not found.",
                        });
                        return;
                    }

                    if (delay) {
                        FluxDispatcher.dispatch({
                            type: "TYPING_START",
                            channelId,
                            userId: user.id,
                        });
                    }

                    const timeoutId = setTimeout(() => {
                        pendingTimeouts.delete(timeoutId);
                        FluxDispatcher.dispatch({
                            type: "MESSAGE_CREATE",
                            channelId,
                            message: {
                                attachments: [],
                                author: {
                                    id: user.id,
                                    username: user.username,
                                    avatar: user.avatar,
                                    discriminator: user.discriminator,
                                    public_flags: user.publicFlags,
                                    premium_type: user.premiumType,
                                    flags: user.flags,
                                    banner: user.banner,
                                    accent_color: null,
                                    // @ts-ignore FIXME: bad thing to do, fix ur types DAVYD!
                                    global_name: user.globalName,
                                    // @ts-ignore FIXME: bad thing to do, fix ur types DAVYD!
                                    avatar_decoration_data: (user.avatarDecorationData) ? { asset: user.avatarDecorationData.asset, sku_id: user.avatarDecorationData.skuId } : null,
                                    banner_color: null
                                },
                                channel_id: channelId,
                                components: [],
                                content,
                                edited_timestamp: null,
                                embeds: [],
                                flags: 0,
                                id: (BigInt(Date.now() - 1420070400000) << 22n).toString(),
                                mention_everyone: false,
                                mention_roles: [],
                                mentions: [],
                                nonce: (BigInt(Date.now() - 1420070400000) << 22n).toString(),
                                pinned: false,
                                timestamp: new Date().toISOString(),
                                tts: false,
                                type: 0
                            },
                            optimistic: false,
                            isPushNotification: false
                        });
                    }, (Number(delay ?? 0.5) * 1000));
                    pendingTimeouts.add(timeoutId);
                } catch (error) {
                    sendBotMessage(ctx.channel.id, {
                        content: `Something went wrong: \`${error}\``,
                    });
                }
            }
        }
    ],

    stop() {
        for (const id of pendingTimeouts) clearTimeout(id);
        pendingTimeouts.clear();
    }
});
