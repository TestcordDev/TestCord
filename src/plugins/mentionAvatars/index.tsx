/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import showMeYourName from "@plugins/showMeYourName";
import { useUserAvatarURL } from "@testcordplugins/editUsers/data";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, User } from "@vencord/discord-types";
import { ChannelStore, GuildRoleStore, SelectedGuildStore, UserStore, useState } from "@webpack/common";
import type { JSX } from "react";

import { getAvatarPresentation } from "./avatarPresentation";

const settings = definePluginSettings({
    showAtSymbol: {
        type: OptionType.BOOLEAN,
        displayName: "Show @ Symbol",
        description: "Whether the the @ symbol should be displayed on user mentions",
        default: true
    },
    headerAvatarSize: {
        type: OptionType.NUMBER,
        description: "Avatar size in message headers (px)",
        default: 16,
        min: 8,
        max: 64
    },
    replyAvatarSize: {
        type: OptionType.NUMBER,
        description: "Avatar size in reply previews (px)",
        default: 12,
        min: 8,
        max: 64
    },
    headerAvatarShape: {
        type: OptionType.SELECT,
        description: "Shape of inline message avatars",
        options: [
            { label: "Circle", value: "circle", default: true },
            { label: "Rounded square", value: "rounded" }
        ]
    }
});

function DefaultRoleIcon() {
    return (
        <svg
            className="vc-mentionAvatars-icon vc-mentionAvatars-role-icon"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="currentColor"
        >
            <path
                d="M14 8.00598C14 10.211 12.206 12.006 10 12.006C7.795 12.006 6 10.211 6 8.00598C6 5.80098 7.794 4.00598 10 4.00598C12.206 4.00598 14 5.80098 14 8.00598ZM2 19.006C2 15.473 5.29 13.006 10 13.006C14.711 13.006 18 15.473 18 19.006V20.006H2V19.006Z"
            />
            <path
                d="M20.0001 20.006H22.0001V19.006C22.0001 16.4433 20.2697 14.4415 17.5213 13.5352C19.0621 14.9127 20.0001 16.8059 20.0001 19.006V20.006Z"
            />
            <path
                d="M14.8834 11.9077C16.6657 11.5044 18.0001 9.9077 18.0001 8.00598C18.0001 5.96916 16.4693 4.28218 14.4971 4.0367C15.4322 5.09511 16.0001 6.48524 16.0001 8.00598C16.0001 9.44888 15.4889 10.7742 14.6378 11.8102C14.7203 11.8418 14.8022 11.8743 14.8834 11.9077Z"
            />
        </svg>
    );
}

const avatarSettings = ["headerAvatarSize", "replyAvatarSize", "headerAvatarShape"] as const;

function InlineAvatarComponent({ message, isReply }: { message?: Message; isReply?: boolean; }) {
    const [isHovering, setIsHovering] = useState(false);
    const { headerAvatarSize, replyAvatarSize, headerAvatarShape } = settings.use(avatarSettings);
    const author = message?.author;
    const { size, borderRadius } = getAvatarPresentation(!!isReply, headerAvatarSize, replyAvatarSize, headerAvatarShape);
    const guildId = message && ChannelStore.getChannel(message.channel_id)?.guild_id;
    const avatarUrl = useUserAvatarURL(author, guildId, size * 2, isHovering);
    if (!avatarUrl) return null;

    return (
        <img
            className="vc-mentionAvatars-header-avatar"
            src={avatarUrl}
            width={size}
            height={size}
            onMouseEnter={() => setIsHovering(true)}
            onMouseLeave={() => setIsHovering(false)}
            style={{ borderRadius }}
            alt=""
        />
    );
}

export default definePlugin({
    id: "MentionAvatars",
    name: "MentionAvatars",
    description: "Shows avatars in mentions, message headers and reply previews, and role icons inside mentions.",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Ven, Devs.SerStars],
    patches: [{
        // HEY THOR UPDATE SHOW ME YOUR NAME IF THIS SHIT CHANGES TY :)
        find: ".USER_MENTION)",
        replacement: {
            match: /children:`@\$\{(\i\?\?\i)\}`(?<=\.useName\((\i)\).+?)/,
            replace: "children:$self.renderUsername({username:$1,user:$2,showMeYourNameMention:typeof showMeYourNameMention!=='undefined'?showMeYourNameMention:undefined})"
        }
    },
    {
        find: '="SYSTEM_TAG"',
        replacement: {
            match: /(onClick:\i,onContextMenu:\i,children:)(.{0,250}?)(?=,"data-text":)/,
            replace: "$1[$self.renderHeaderAvatar(arguments[0]),$2]"
        }
    },
    {
        find: ".ROLE_MENTION)",
        replacement: {
            match: /children:\[\i&&.{0,100}className:\i.\i,background:!1,.{0,50}?,\i(?=\])/,
            replace: "$&,$self.renderRoleIcon(arguments[0])"
        }
    },
    {
        // show avatar in the chat input box
        find: '"text":"locked"',
        replacement: {
            match: /(?<=null==\i\?`<@\$\{(\i)\}>`:)`@\$\{(\i)\}`/,
            replace: "$self.renderInputMention({username:$2,userId:$1})"
        }
    }],

    settings,

    renderHeaderAvatar(props: { message?: Message; withMentionPrefix?: boolean; isRepliedMessage?: boolean; }) {
        const Avatar = this.UsernameAvatar;
        return <Avatar key="inline-avatar" {...props} />;
    },

    UsernameAvatar: ErrorBoundary.wrap(({ message, withMentionPrefix, isRepliedMessage }: { message?: Message; withMentionPrefix?: boolean; isRepliedMessage?: boolean; }) => (
        <InlineAvatarComponent message={message} isReply={!!(withMentionPrefix || isRepliedMessage)} />
    ), { noop: true }),

    renderUsername: ErrorBoundary.wrap(({ user, username, showMeYourNameMention }: { user: User, username: string, showMeYourNameMention: JSX.Element | null | undefined; }) => {
        const [isHovering, setIsHovering] = useState(false);

        const avatarUrl = useUserAvatarURL(user, SelectedGuildStore.getGuildId(), 16, isHovering);
        const nameContent = isPluginEnabled(showMeYourName.name) && showMeYourNameMention
            ? showMeYourNameMention : <>{getUsernameString(username)}</>;

        return (
            <span
                onMouseEnter={() => setIsHovering(true)}
                onMouseLeave={() => setIsHovering(false)}
                className="vc-mentionAvatars-container"
            >
                {user && (
                    <img
                        src={avatarUrl}
                        className="vc-mentionAvatars-icon"
                        style={{ borderRadius: "50%" }}
                    />
                )}
                {nameContent}
            </span>
        );
    }, { noop: true }),

    renderInputMention: ErrorBoundary.wrap(({ username, userId }: { username: string; userId: string; }) => {
        const user = UserStore.getUser(userId);
        if (!user) return getUsernameString(username);
        return (
            <>
                <img
                    src={user.getAvatarURL(SelectedGuildStore.getGuildId(), 16)}
                    className="vc-mentionAvatars-icon"
                    style={{ borderRadius: "50%" }}
                />
                {getUsernameString(username)}
            </>
        );
    }, { noop: true }),

    renderRoleIcon: ErrorBoundary.wrap(({ roleId, guildId }: { roleId: string, guildId: string; }) => {
        // Discord uses Role Mentions for uncached users because .... idk
        if (!roleId) return null;

        const role = GuildRoleStore.getRole(guildId, roleId);

        if (!role?.icon) return <DefaultRoleIcon />;

        return (
            <img
                className="vc-mentionAvatars-icon vc-mentionAvatars-role-icon"
                src={`${location.protocol}//${window.GLOBAL_ENV.CDN_HOST}/role-icons/${roleId}/${role.icon}.webp?size=24&quality=lossless`}
            />
        );
    }, { noop: true }),
});

function getUsernameString(username: string) {
    return settings.store.showAtSymbol
        ? `@${username}`
        : username;
}
