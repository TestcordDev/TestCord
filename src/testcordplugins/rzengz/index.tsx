/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelRouter, NavigationRouter, UserStore } from "@webpack/common";

export default definePlugin({
    id: "AutoJumpToMention",
    name: "AutoJumpToMention",
    description: "Automatically takes you to the message when someone mentions you",
    tags: ["Utility"],
    authors: [TestcordDevs.SirPhantom89],
    patches: [],

    flux: {
        MESSAGE_CREATE({ message }: { message: any; }) {
            if (!message?.content || !message.channel_id) return;

            const me = UserStore.getCurrentUser();
            if (!me) return;

            const isDirectlyMentioned = message.mentions?.some((u: any) => u.id === me.id);

            if (!isDirectlyMentioned) return;

            if (message.author?.id === me.id) return;

            if (message.id) {
                NavigationRouter.transitionTo(`/channels/${message.guild_id ?? "@me"}/${message.channel_id}/${message.id}`);
            } else {
                ChannelRouter.transitionToChannel(message.channel_id);
            }
        }
    },

    start() {
        console.log("[AutoJumpToMention] ✅ Started (Original Logic with Dual Authors)");
    },

    stop() {
        console.log("[AutoJumpToMention] Stopped");
    },
});
