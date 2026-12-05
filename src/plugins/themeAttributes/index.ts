/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Message } from "@vencord/discord-types";
import { UserStore } from "@webpack/common";

const EMPTY_STYLE = Object.freeze({});
const TRAILING_DIGITS_RE = /\d+$/;
const MAX_AVATAR_STYLE_CACHE = 512;
const avatarStyleCache = new Map<string, Readonly<Record<string, string>>>();

export default definePlugin({
    id: "ThemeAttributes",
    name: "ThemeAttributes",
    description: "Adds data attributes to various elements for theming purposes",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Ven, Devs.Board],

    patches: [
        // Add data-tab-id to all tab bar items
        // This for examples applies to the User and Server settings sidebars
        {
            find: ".tabBarRef",
            replacement: {
                match: /style:this\.getStyle\(\),role:\i/,
                replace: "$&,'data-tab-id':this?.props?.id"
            }
        },

        // Add data-author-id and data-is-self to all messages
        {
            find: "Message must not be a thread starter message",
            replacement: {
                match: /"aria-setsize":-1,(?=.{0,150}?#{intl::MESSAGE_A11Y_ROLE_DESCRIPTION})/,
                replace: "...$self.getMessageProps(arguments[0]),$&"
            }
        },

        // add --avatar-url-<resolution> css variable to avatar img elements
        // popout profiles
        {
            find: "#{intl::LABEL_WITH_ONLINE_STATUS}",
            replacement: [
                {
                    match: /src:(\i)\?\?void 0.{1,50}"aria-hidden":!0/,
                    replace: "$&,style:$self.getAvatarStyles($1)"
                }
            ]
        },
        // chat avatars
        {
            find: "showCommunicationDisabledStyles",
            replacement: {
                match: /src:(\i),"aria-hidden":!0/,
                replace: "$&,style:$self.getAvatarStyles($1)"
            }
        }
    ],

    getAvatarStyles(src: string | null) {
        if (typeof src !== "string" || src.startsWith("data:")) return EMPTY_STYLE;

        const cached = avatarStyleCache.get(src);
        if (cached) return cached;

        const match = TRAILING_DIGITS_RE.exec(src);
        let style: Readonly<Record<string, string>>;
        if (match) {
            const prefix = src.slice(0, match.index);
            style = Object.freeze({
                "--avatar-url-128": `url(${prefix}128)`,
                "--avatar-url-256": `url(${prefix}256)`,
                "--avatar-url-512": `url(${prefix}512)`,
                "--avatar-url-1024": `url(${prefix}1024)`,
                "--avatar-url-2048": `url(${prefix}2048)`,
                "--avatar-url-4096": `url(${prefix}4096)`,
            });
        } else {
            const url = `url(${src})`;
            style = Object.freeze({
                "--avatar-url-128": url,
                "--avatar-url-256": url,
                "--avatar-url-512": url,
                "--avatar-url-1024": url,
                "--avatar-url-2048": url,
                "--avatar-url-4096": url,
            });
        }

        if (avatarStyleCache.size >= MAX_AVATAR_STYLE_CACHE) {
            const oldest = avatarStyleCache.keys().next().value;
            if (oldest !== undefined) avatarStyleCache.delete(oldest);
        }
        avatarStyleCache.set(src, style);
        return style;
    },

    getMessageProps(props: { message: Message; }) {
        try {
            const author = props.message?.author;
            const authorId = author?.id;
            return {
                "data-author-id": authorId,
                "data-author-username": author?.username,
                "data-is-self": authorId && authorId === UserStore.getCurrentUser()?.id,
            };
        } catch (e) {
            new Logger("ThemeAttributes").error("Error in getMessageProps", e);
            return {};
        }
    }
});
