/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addProfileBadge, BadgePosition, removeProfileBadge } from "@api/Badges";
import { addMemberListDecorator, removeMemberListDecorator } from "@api/MemberListDecorators";
import { addMessageDecoration, removeMessageDecoration } from "@api/MessageDecorations";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { User } from "@vencord/discord-types";
import { SnowflakeUtils, Tooltip, UserStore } from "@webpack/common";

const isNewUser = (user: User | undefined | null, indType: string) => {
    if (!user || user.bot || !settings.store[indType]) return false;
    return Math.floor((Date.now() - SnowflakeUtils.extractTimestamp(user.id)) / 86400000) < settings.store.days;
};

const checkUser = (user: User, indType: string) => {
    if (!user || user.bot) return null;
    if (!settings.store[indType]) return null;

    const diff = Math.floor((Date.now() - SnowflakeUtils.extractTimestamp(user.id)) / 86400000);
    if (settings.store.days <= diff) return null;

    const tooltip = `Account created ${diff} days ago`;
    return <Tooltip text={tooltip}>
        {(tooltipProps: any) => (
            <span {...tooltipProps} tabIndex={0}>❗</span>
        )}
    </Tooltip>;
};

const badge = {
    component: (u: any) => checkUser(UserStore.getUser(u.userId), "badges"),
    position: BadgePosition.START,
    shouldShow: (u: any) => isNewUser(UserStore.getUser(u.userId), "badges"),
    key: "newuser-indicator"
} as any;

const settings = definePluginSettings({
    badges: {
        description: "Enable on badges.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    decorators: {
        description: "Enable on member list.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    decorations: {
        description: "Enable on messages.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    days: {
        description: "Amount of days to trigger badge.",
        type: OptionType.NUMBER,
        default: 30,
    },
});

export default definePlugin({
    id: "NewUserIndicator",
    name: "NewUserIndicator",
    description: "Adds a indicator if users account is created recently",
    tags: ["Friends", "Utility"],
    authors: [TestcordDevs.x2b],
    patches: [],
    settings,
    start() {
        addProfileBadge(badge);
        addMessageDecoration(
            "newuser-indicator",
            props => checkUser(props.message.author, "decorations"),
            props => isNewUser(props.message?.author, "decorations")
        );
        addMemberListDecorator(
            "newuser-indicator",
            props => checkUser(props.user, "decorators"),
            undefined,
            props => isNewUser(props.user, "decorators")
        );

    },
    stop() {
        removeMessageDecoration("newuser-indicator");
        removeMemberListDecorator("newuser-indicator");
        removeProfileBadge(badge);
    },

});
