/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { MessageStore } from "@webpack/common";

export default definePlugin({
    id: "BetterPlusReacts",
    name: "BetterPlusReacts",
    authors: [Devs.Joona],
    description: "The amount of plus before :emoji: is the message to add it to",
    tags: ["Chat", "Emotes"],
    patches: [
        {
            find: ".SLASH_COMMAND_USED,",
            replacement: [
                {
                    match: /\\\+/,
                    replace: "$&*"
                },
                {
                    match: /\i.trim\(\)/,
                    replace: "$&.replace(/^\\++/, '+')"
                },
                {
                    match: /(?<==)[^;]+(?=;if\(null==\i\|\|null==\i\.id\)return;.{0,60}\.getByName\()/,
                    replace: "$self.getMsgReference()"
                }
            ]
        },
        {
            find: "this.props.activeCommandOption,",
            replacement: [
                // Enable auto complete for multiple plusses
                // and set the message reference
                {
                    match: /:this.props.currentWord/,
                    replace: "$&.replace(/^\\++/, '+')"
                },
                {
                    match: /this.props.editorRef.current\)return;/,
                    replace: "$&$self.setMsgReference(this.props.currentWord.split(':')[0],this.props.channel.id);"
                }
            ]
        },
    ],
    message: null as Message | null,
    getMsgReference() {
        const { message } = this;
        this.message = null;
        return message;
    },
    setMsgReference(plusses: string, channelId: string) {
        this.message = null;
        if (!/^\++$/.test(plusses)) return;

        const messages = MessageStore.getMessages(channelId);
        this.message = messages.getByIndex(messages.length - plusses.length) ?? null;
    }
});
