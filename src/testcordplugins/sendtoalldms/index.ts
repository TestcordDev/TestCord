/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, findOption, RequiredMessageOption } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sendMessage } from "@utils/discord";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { CommandArgument, CommandContext } from "@vencord/discord-types";
import { ChannelStore, RelationshipStore } from "@webpack/common";

let isPluginRunning = false;

const settings = definePluginSettings({
    sendToAllDMs: {
        type: OptionType.BOOLEAN,
        description: "If true, send to all DMs. If false, send only to friends.",
        default: false
    },
    useWhitelist: {
        type: OptionType.BOOLEAN,
        description: "If true, use whitelist mode (only send to listed IDs). If false, use blacklist mode (exclude listed IDs).",
        default: false
    },
    userIds: {
        type: OptionType.STRING,
        description: "Comma-separated list of user IDs for blacklist/whitelist",
        default: ""
    }
});

export default definePlugin({
    id: "SendToAllDMs",
    name: "SendToAllDMs",
    description: "Adds a command to send a message to all friends' DMs with blacklist/whitelist settings. WE CANNOT GUARANTEE THIS PLUGIN WON'T GET YOU BANNED.",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],
    settings,
    start() {
        isPluginRunning = true;
    },
    stop() {
        isPluginRunning = false;
    },
    commands: [
        {
            name: "sendtoalldms",
            description: "Send a message to all friends' DMs",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [RequiredMessageOption],
            execute: async (opts: CommandArgument[], _ctx: CommandContext) => {
                if (!isPluginRunning) return;
                const message = findOption(opts, "message", "");
                if (!message) return;

                const { sendToAllDMs, useWhitelist, userIds } = settings.store;
                const idSet = new Set(userIds.split(",").map(id => id.trim()).filter(Boolean));
                const shouldInclude = (userId: string) => (useWhitelist ? idSet.has(userId) : !idSet.has(userId));

                const targets: Array<{ userId: string; channelId: string }> = [];
                const seenChannels = new Set<string>();

                if (sendToAllDMs) {
                    const privateChannels = Object.values(ChannelStore.getMutablePrivateChannels());
                    for (const ch of privateChannels) {
                        if (ch?.type !== 1 || !ch.id || seenChannels.has(ch.id)) continue;
                        const recipientId = ch.recipients?.[0];
                        if (!recipientId || !shouldInclude(recipientId)) continue;
                        seenChannels.add(ch.id);
                        targets.push({ userId: recipientId, channelId: ch.id });
                    }
                } else {
                    for (const userId of RelationshipStore.getFriendIDs()) {
                        if (!shouldInclude(userId)) continue;
                        const channelId = ChannelStore.getDMFromUserId(userId);
                        if (channelId && !seenChannels.has(channelId)) {
                            seenChannels.add(channelId);
                            targets.push({ userId, channelId });
                        }
                    }
                }

                for (const { userId, channelId } of targets) {
                    if (!isPluginRunning) break;
                    try {
                        await sendMessage(channelId, { content: message });
                        await sleep(1000);
                    } catch (e) {
                        console.error(`Failed to send message to ${userId}:`, e);
                    }
                }
            }
        }
    ]
});
