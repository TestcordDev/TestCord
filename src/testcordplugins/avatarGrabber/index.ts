/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import definePlugin from "@utils/types";
import { IconUtils, UserStore, UserUtils } from "@webpack/common";

export default definePlugin({
    id: "AvatarGrabber",
    name: "AvatarGrabber",
    description: "/avatar grabs the full-resolution avatar of any user (or yourself).",
    authors: [{ name: "Sharp", id: 0n }],
    tags: ["Commands", "Utility"],
    dependencies: ["CommandsAPI"],
    commands: [
        {
            name: "avatar",
            description: "Get a user's full-size avatar",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                { name: "user", description: "Whose avatar (defaults to you)", type: ApplicationCommandOptionType.USER }
            ],
            execute: async (opts, ctx) => {
                const userId = findOption<string>(opts, "user") ?? UserStore.getCurrentUser()?.id;
                const user = userId
                    ? UserStore.getUser(userId) ?? await UserUtils.getUser(userId).catch(() => null)
                    : null;
                if (!user) {
                    sendBotMessage(ctx.channel.id, { content: "Couldn't find that user." });
                    return;
                }
                const url = IconUtils.getUserAvatarURL(user, true, 1024);
                sendBotMessage(ctx.channel.id, { content: url });
            }
        }
    ]
});
