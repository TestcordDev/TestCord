/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, MessageStore, NavigationRouter, UserStore } from "@webpack/common";

const reactions = new Map<string, string[]>();
let timeoutId: NodeJS.Timeout | null = null;

const settings = definePluginSettings({
    delay: {
        type: OptionType.NUMBER,
        description: "Delay between notifications in seconds (the lower the more notifications will be sent)",
        default: 15,
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Ignores yourself from being logged",
        default: true,
    }
});

export default definePlugin({
    id: "ReactionLogger",
    name: "ReactionLogger",
    description: "Get notified when a user reacts to your messages",
    tags: ["Reactions", "Utility"],
    authors: [TestcordDevs.x2b],

    settings,

    flux: {
        MESSAGE_REACTION_ADD({ optimistic, type, guildId, messageId, channelId, userId, emoji }) {
            if (type !== "MESSAGE_REACTION_ADD" && !optimistic) return;
            const message = MessageStore.getMessage(channelId, messageId);
            if (!message) return;

            // we don't want to get notified for reactions on polls
            // if (message?.poll) return;
            // idk how to check for a poll so ¯\_(ツ)_/¯

            const currentUser = UserStore.getCurrentUser();

            if (!currentUser) return;

            if (message.author.id !== currentUser.id) return;
            if (settings.store.ignoreSelf && userId === currentUser.id) return;

            const name = emoji.name.toLowerCase();

            reactions.set(name, (reactions.get(name) || []).concat(userId));

            if (timeoutId) {
                clearTimeout(timeoutId);
            }

            timeoutId = setTimeout(() => {
                reactions.forEach((userIds, emojiName) => {
                    const user = UserStore.getUser(userIds[0]);
                    const notificationBody = userIds.length > 1
                        ? `You received ${userIds.length} reactions of ${emojiName}`
                        : `${user?.username ?? "Someone"} reacted with ${emojiName} to your message`;

                    showNotification({
                        title: "Reaction Logger",
                        body: notificationBody,
                        icon: user?.getAvatarURL(),
                        onClick: () => {
                            if (!ChannelStore.hasChannel(channelId)) return;
                            NavigationRouter.transitionTo(`/channels/${guildId ?? "@me"}/${channelId}`);
                        }
                    });
                });

                reactions.clear();
                timeoutId = null;
            }, settings.store.delay * 1000);
        },
    },

    stop() {
        if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
        }
        reactions.clear();
    }
});
