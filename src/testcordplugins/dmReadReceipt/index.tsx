/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";
import { MessageStore, React, TypingStore, UserStore, useStateFromStores } from "@webpack/common";

import { MessageDecorationProps } from "../../api/MessageDecorations";

function getLatestOwnMessageId(channelId: string, myUserId: string): string | undefined {
    const msgs = MessageStore.getMessages(channelId);
    const arr = (msgs as any)?._array;
    if (!Array.isArray(arr)) return undefined;
    for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i]?.author?.id === myUserId) return arr[i].id;
    }
    return undefined;
}

function SeenIndicator({ message, channel }: MessageDecorationProps) {
    const recipientId = channel?.recipients?.[0];
    const channelId = channel?.id;
    const authorId = message?.author?.id;

    const status = useStateFromStores(
        [MessageStore, TypingStore],
        () => {
            if (!recipientId || !channelId || !authorId || !message?.id) return null;
            const latestOwnId = getLatestOwnMessageId(channelId, authorId);
            if (latestOwnId && latestOwnId !== message.id) return null;

            const isTyping = (TypingStore as any)?.isTyping?.(channelId, recipientId);
            if (isTyping) return "typing" as const;

            const msgs = MessageStore.getMessages(channelId);
            if (!msgs) return null;
            const msgTs = new Date(message.timestamp).getTime();
            if (Number.isNaN(msgTs)) return null;
            const lastMsg = msgs.last?.();
            const hasSeen = lastMsg && lastMsg.author?.id === recipientId && new Date(lastMsg.timestamp).getTime() > msgTs;
            return hasSeen ? "seen" as const : null;
        },
        [channelId, recipientId, authorId, message?.id, message?.timestamp]
    );

    if (!status || !recipientId) return null;
    return (
        <span style={{ fontSize: "10px", color: "var(--text-muted)", marginLeft: "4px" }}>
            {status === "typing" ? "Seen · typing..." : "Seen ✓"}
        </span>
    );
}

export default definePlugin({
    id: "DmReadReceipt",
    name: "DmReadReceipt",
    description: "Shows a Seen indicator on your messages in DMs when the other person has read them.",
    tags: ["Chat", "Utility"],
    authors: [{ name: "Sharp", id: 0n }],
    dependencies: ["MessageDecorationsAPI"],

    renderMessageDecoration: props => {
        const me = UserStore.getCurrentUser()?.id;
        const msg = props?.message;
        const channel = props?.channel;
        if (!me || !msg?.id || msg.author?.id !== me || !channel?.id || !channel.isDM?.()) return null;
        const latestOwnId = getLatestOwnMessageId(channel.id, me);
        if (latestOwnId && latestOwnId !== msg.id) return null;
        return <SeenIndicator {...props} />;
    },
});
