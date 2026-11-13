/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import { getCurrentChannel } from "@utils/discord";
import definePlugin from "@utils/types";

import { openAccessModal } from "./components/accessModal";
import { contextMenus } from "./components/contextMenus";
import { accessChannel, clearAccessedChannels, handleChannelSelect, initData, isChannelProtected, isLocked, isPasswordProtected, saveData } from "./data";

interface NSFWBlockProps {
    title: string;
    description: string;
    agreement: string;
    disagreement: string;
    onAgree: () => void;
    onDisagree: () => void;
}

export default definePlugin({
    id: "PasswordProtect",
    name: "PasswordProtect",
    description: "Passcode protect servers, channels, and dms. WARNING: Disabling the plugin will allow anyone to open the channels!",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.x2b],

    contextMenus: contextMenus,

    patches: [
        {
            find: "GuildNSFWAgreeStore",
            replacement: {
                match: /didAgree\((\i)\){/,
                replace: "$&const _pp=$self.didAgree($1);if(_pp!==undefined)return _pp;"
            }
        },
        {
            find: "return this.nsfw",
            replacement: {
                match: /return this.nsfw/,
                replace: "if($self.isLocked(this.id,this.guild_id)) return true;$&"
            }
        },
        {
            find: ".gatedContent,",
            replacement: {
                match: /this.props/,
                replace: "$self.patchProps($&)"
            }
        }
    ],

    flux: {
        CHANNEL_SELECT({ channelId }: { channelId?: string | null; }) {
            handleChannelSelect(channelId);
        }
    },

    didAgree(guildId?: string | null): boolean | undefined {
        const channel = getCurrentChannel();
        const matchesCurrent = channel
            ? (!guildId ? !channel.guild_id : channel.guild_id === guildId)
            : false;

        if (matchesCurrent && channel) {
            if (isLocked(channel.id, channel.guild_id)) return false;
            if (isChannelProtected(channel.id, channel.guild_id)) return true;
            return undefined;
        }

        return undefined;
    },

    patchProps(props: NSFWBlockProps) {
        const channel = getCurrentChannel();
        if (!channel) return props;
        const lockTargetId = isPasswordProtected(channel.id)
            ? channel.id
            : (channel.guild_id && isPasswordProtected(channel.guild_id) ? channel.guild_id : null);
        if (!lockTargetId || !isLocked(channel.id, channel.guild_id)) return props;
        return {
            ...props,
            title: "This channel is password protected",
            description: "This channel is password protected. Please enter the password to view the content.",
            agreement: "Enter password",
            disagreement: "Cancel",
            onAgree: () => {
                openAccessModal(lockTargetId, async success => {
                    if (success) {
                        accessChannel(channel);
                    }
                });
            },
        };
    },

    isLocked,

    isPasswordProtected,

    start() {
        initData();
    },
    stop() {
        clearAccessedChannels();
        saveData();
    },
});
