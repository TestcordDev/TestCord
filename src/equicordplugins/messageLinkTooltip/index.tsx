/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { TestcordRequestCoordinator } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { ChannelStore, MessageStore, Tooltip, useEffect, useState, useStateFromStores } from "@webpack/common";
import type { ComponentType } from "react";

const MessageDisplayCompact = getUserSettingLazy("textAndImages", "messageDisplayCompact")!;

const ChannelMessage = findComponentByCodeLazy("isFirstMessageInForumPost", "trackAnnouncementViews") as ComponentType<any>;

const settings = definePluginSettings({
    onLink: {
        description: "Show tooltip when hovering over message links",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true,
    },
    onReply: {
        description: "Show tooltip when hovering over message replies",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true,
    },
    onForward: {
        description: "Show tooltip when hovering over forwarded messages",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true,
    },
    display: {
        description: "Display style",
        type: OptionType.SELECT,
        options: [
            {
                label: "Same as message",
                value: "auto",
                default: true
            },
            {
                label: "Compact",
                value: "compact"
            },
            {
                label: "Cozy",
                value: "cozy"
            },
        ]
    },
});

export default definePlugin({
    id: "MessageLinkTooltip",
    name: "MessageLinkTooltip",
    description: "Adds a tooltip with a message preview when hovering over message links, replies, and forwarded messages.",
    tags: ["Appearance", "Chat"],
    authors: [Devs.Kyuuhachi],

    settings,

    patches: [
        {
            find: '"channelMention",children:[null',
            replacement: {
                match: /(?<=\.jsxs\)\()(\i\.\i),\{(?=role:"link")/,
                replace: "$self.MentionTooltip,{Component:$1,vcProps:arguments[0],"
            },
            predicate: () => settings.store.onLink,
        },
        {
            find: "#{intl::REPLY_QUOTE_MESSAGE_NOT_LOADED}",
            replacement: {
                // Should match two places
                match: /(\i\.\i),\{(?=className:\i\(\)\(\i\.\i,\i\.\i)/g,
                replace: "$self.ReplyTooltip,{Component:$1,vcProps:arguments[0],"
            },
            predicate: () => settings.store.onReply,
        },
        {
            find: "#{intl::MESSAGE_FORWARDED}",
            replacement: {
                match: /(\i\.\i),\{(?=className:\i\.\i,onClick:\i)/g,
                replace: "$self.ForwardTooltip,{Component:$1,vcProps:arguments[0],"
            },
            predicate: () => settings.store.onForward,
        },
    ],

    MentionTooltip: ErrorBoundary.wrap(({ Component, vcProps, ...props }) => {
        return withTooltip(Component, props, vcProps?.messageId, vcProps?.channelId);
    }, { noop: true }),

    ReplyTooltip: ErrorBoundary.wrap(({ Component, vcProps, ...props }) => {
        const messageReference = vcProps?.baseMessage?.messageReference;
        if (!messageReference) return <Component {...props} />;
        return withTooltip(Component, props, messageReference?.message_id, messageReference?.channel_id);
    }, { noop: true }),

    ForwardTooltip: ErrorBoundary.wrap(({ Component, vcProps, ...props }) => {
        const messageReference = vcProps?.message?.messageReference;
        if (!messageReference) return <Component {...props} />;
        return withTooltip(Component, props, messageReference?.message_id, messageReference?.channel_id);
    }, { noop: true }),
});

function withTooltip(Component, props, messageId, channelId) {
    if (!messageId) return <Component {...props} />;
    return <Tooltip
        tooltipClassName="c98-message-link-tooltip"
        text={
            <ErrorBoundary>
                <MessagePreview
                    channelId={channelId}
                    messageId={messageId}
                />
            </ErrorBoundary>
        }>
        {({ onMouseEnter, onMouseLeave }) => (
            <Component {...props} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} />
        )}
    </Tooltip>;
}

function MessagePreview({ channelId, messageId }) {
    const channel = ChannelStore.getChannel(channelId);
    const message = useMessage(channelId, messageId);
    const rawCompact = MessageDisplayCompact.useSetting();

    const compact = settings.store.display === "compact" ? true : settings.store.display === "cozy" ? false : rawCompact;

    if (!message) {
        return <span>Loading...</span>;
    }

    return <ChannelMessage
        id={`message-link-tooltip-${messageId}`}
        message={message}
        channel={channel}
        subscribeToComponentDispatch={false}
        compact={compact}
    />;
}

function useMessage(channelId, messageId) {
    const cachedMessage = useStateFromStores(
        [MessageStore],
        () => MessageStore.getMessage(channelId, messageId),
        [channelId, messageId]
    );
    const [fetched, setFetched] = useState<{ channelId: string; messageId: string; value: Message | undefined; } | null>(null);
    const message = cachedMessage ?? (fetched && fetched.channelId === channelId && fetched.messageId === messageId ? fetched.value : undefined);
    useEffect(() => {
        if (message != null) return;
        let cancelled = false;
        (async () => {
            const rawMessage = await TestcordRequestCoordinator.fetchMessageAround(channelId, messageId);
            if (cancelled || rawMessage == null) return;
            const next = MessageStore.getMessages(channelId)
                .receiveMessage(rawMessage)
                .get(messageId);
            if (!cancelled) setFetched({ channelId, messageId, value: next });
        })();
        return () => { cancelled = true; };
    }, [channelId, messageId, message]);
    return message;
}
