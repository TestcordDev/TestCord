/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { DateUtils, Timestamp } from "@webpack/common";
import type { HTMLAttributes } from "react";

const MessageClasses = findCssClassesLazy("separator", "latin24CompactTimeStamp");

function Sep(props: HTMLAttributes<HTMLElement>) {
    return <i className={MessageClasses.separator} aria-hidden={true} {...props} />;
}

const enum ReferencedMessageState {
    LOADED = 0,
    NOT_LOADED = 1,
    DELETED = 2,
}

type ReferencedMessage = { state: ReferencedMessageState.LOADED; message: Message; } | { state: ReferencedMessageState.NOT_LOADED | ReferencedMessageState.DELETED; };

function ReplyTimestampInner({
    referencedMessage,
    baseMessage,
}: {
    referencedMessage: { state: ReferencedMessageState.LOADED; message: Message; };
    baseMessage: Message;
}) {
    const refTimestamp = referencedMessage.message.timestamp as any;
    const baseTimestamp = baseMessage.timestamp as any;
    const sameDay = DateUtils.isSameDay(refTimestamp, baseTimestamp);
    return (
        <Timestamp
            className="vc-reply-timestamp"
            compact={sameDay}
            timestamp={refTimestamp}
            isInline={false}
        >
            <Sep>[</Sep>
            {sameDay
                ? DateUtils.dateFormat(refTimestamp, "LT")
                : DateUtils.calendarFormat(refTimestamp)
            }
            <Sep>]</Sep>
        </Timestamp>
    );
}

const WrappedReplyTimestamp = ErrorBoundary.wrap(ReplyTimestampInner, { noop: true });

export default definePlugin({
    id: "ReplyTimestamp",
    name: "ReplyTimestamp",
    description: "Shows a timestamp on replied-message previews",
    tags: ["Chat", "Appearance"],
    authors: [Devs.Kyuuhachi],

    patches: [
        {
            // Same find as in ValidReply
            find: "#{intl::REPLY_QUOTE_MESSAGE_NOT_LOADED}",
            replacement: {
                match: /\.onClickReply,.+?}\),(?=\i,\i,\i\])/,
                replace: "$&$self.ReplyTimestamp(arguments[0]),"
            }
        }
    ],

    ReplyTimestamp(props: { referencedMessage?: ReferencedMessage; baseMessage: Message; }) {
        if (props?.referencedMessage?.state !== ReferencedMessageState.LOADED) return null;
        return <WrappedReplyTimestamp referencedMessage={props.referencedMessage} baseMessage={props.baseMessage} />;
    },
});
