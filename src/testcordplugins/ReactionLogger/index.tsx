/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import type { User } from "@vencord/discord-types";
import { ChannelStore, MessageStore, NavigationRouter, UserStore } from "@webpack/common";

interface ReactionEntry {
    users: User[];
    channelId: string;
    guildId?: string | null;
    messageId: string;
}

const reactions = new Map<string, ReactionEntry>();
let timeoutId: ReturnType<typeof setTimeout> | null = null;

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
            if (optimistic || type !== "MESSAGE_REACTION_ADD") return;
            if (!emoji?.name) return;

            const message = MessageStore.getMessage(channelId, messageId);
            if (!message?.author?.id) return;

            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return;

            if (message.author.id !== currentUser.id) return;
            if (settings.store.ignoreSelf && userId === currentUser.id) return;

            const reactedUser = UserStore.getUser(userId);
            if (!reactedUser) return;

            const name = emoji.name.toLowerCase();
            const existing = reactions.get(name);
            if (existing) {
                existing.users.push(reactedUser);
                existing.channelId = channelId;
                existing.guildId = guildId;
                existing.messageId = messageId;
            } else {
                reactions.set(name, {
                    users: [reactedUser],
                    channelId,
                    guildId,
                    messageId
                });
            }

            if (timeoutId) {
                clearTimeout(timeoutId);
            }

            timeoutId = setTimeout(() => {
                try {
                    for (const [emojiName, entry] of reactions.entries()) {
                        const { users } = entry;
                        if (!users.length) continue;

                        const notificationBody = users.length > 1
                            ? `You received ${users.length} reactions of ${emojiName}`
                            : `${users[0].username} reacted with ${emojiName} to your message`;

                        showNotification({
                            title: "Reaction Logger",
                            body: notificationBody,
                            icon: users[0].getAvatarURL?.(),
                            onClick: () => {
                                if (!ChannelStore.hasChannel(entry.channelId)) return;
                                NavigationRouter.transitionTo(`/channels/${entry.guildId ?? "@me"}/${entry.channelId}/${entry.messageId}`);
                            }
                        });
                    }
                } finally {
                    reactions.clear();
                    timeoutId = null;
                }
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
