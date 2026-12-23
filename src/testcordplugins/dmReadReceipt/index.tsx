/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import { makeLazy } from "@utils/lazy";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, Message, MessageReaction } from "@vencord/discord-types";
import { proxyLazyWebpack } from "@webpack";
import { ChannelStore, lodash, MessageStore, React, SnowflakeUtils, TypingStore, useEffect, UserStore, useStateFromStores } from "@webpack/common";

const logger = new Logger("DmReadReceipt");
const getStore = makeLazy(() => DataStore.createStore("DmReadReceipt", "receipts"));
const CACHE_KEYS = ["cache"] as const;
const MAX_RECEIPTS = 5000;
let receipts = new Set<string>();
let accountId: string | undefined;
const receiptListeners = new Set<() => void>();

function emitReceiptsChange() {
    for (const listener of receiptListeners) listener();
}

function subscribeReceipts(listener: () => void) {
    receiptListeners.add(listener);
    return () => { receiptListeners.delete(listener); };
}

const save = proxyLazyWebpack(() => lodash.debounce((userId: string, ids: Set<string>) => {
    DataStore.set(userId, ids, getStore()).catch(error => logger.warn("Could not save read receipts.", error));
}, 250, { maxWait: 1000 }));

async function load() {
    const id = UserStore.getCurrentUser()?.id;
    if (id === accountId || !settings.store.cache) return;

    save.flush();
    accountId = id;
    receipts = new Set();
    const pending = receipts;
    if (!id) return;

    const saved = await DataStore.get<Set<string>>(id, getStore()).catch(error => logger.warn("Could not load read receipts.", error));
    if (pending !== receipts || !(saved instanceof Set)) return;
    receipts = new Set([...saved, ...pending].slice(-MAX_RECEIPTS));
    if (pending.size) save(id, receipts);
    emitReceiptsChange();
}

function remember(authorId: string, id: string) {
    if (authorId !== accountId || receipts.has(id) || !settings.store.cache) return false;
    receipts.add(id);
    if (receipts.size > MAX_RECEIPTS) {
        const oldest = receipts.values().next().value;
        if (oldest) receipts.delete(oldest);
    }
    save(authorId, receipts);
    return true;
}

const settings = definePluginSettings({
    cache: {
        type: OptionType.BOOLEAN,
        displayName: "Cache read receipts",
        description: "Remember the last 5,000 inferred reads per account on this device. Turning this off clears saved receipts.",
        default: true,
        onChange(enabled: boolean) {
            if (enabled) return load();
            save.cancel();
            accountId = undefined;
            receipts = new Set();
            emitReceiptsChange();
            return DataStore.clear(getStore()).catch(error => logger.warn("Could not clear read receipts.", error));
        }
    }
});

interface ReceiptProps {
    message: Message;
    channel: Channel;
}

interface ReactionEvent {
    channelId: string;
    messageId: string;
    messageAuthorId?: string;
    userId: string;
}

type ExtendedReaction = MessageReaction & {
    burst_count?: number;
    me_burst?: boolean;
    burst_me?: boolean;
};

function fromRecipient(reaction: ExtendedReaction) {
    const normalFromOther = (reaction.count ?? 0) - Number(!!reaction.me) >= 1;
    const burstFromOther = (reaction.burst_count ?? 0) - Number(!!(reaction.me_burst || reaction.burst_me)) >= 1;
    return normalFromOther || burstFromOther;
}

const SeenIndicator = ErrorBoundary.wrap(function SeenIndicator({ message, channel }: ReceiptProps) {
    const { cache } = settings.use(CACHE_KEYS);
    const { id } = message;
    const recipient = channel.getRecipientId();
    const liveStatus = useStateFromStores([TypingStore, MessageStore], () => {
        if (!recipient) return null;
        if (TypingStore.isTyping(channel.id, recipient)) return "typing" as const;
        const messages = MessageStore.getMessages(channel.id);
        const last = messages?.last?.();
        const liveMsg = messages?.get?.(id) ?? message;
        if (liveMsg.reactions?.some(fromRecipient)
            || (last?.author?.id === recipient && SnowflakeUtils.compare(last.id, id) > 0)) return "seen" as const;
        return null;
    }, [channel.id, recipient, message]);

    const cached = React.useSyncExternalStore(
        subscribeReceipts,
        () => cache && accountId === message.author.id && receipts.has(id)
    );

    const status = liveStatus ?? (cached ? "cached" : null);

    useEffect(() => {
        if (cache && (liveStatus === "seen" || liveStatus === "typing")) remember(message.author.id, id);
    }, [cache, liveStatus, id, message.author.id]);

    if (!status) return null;
    return (
        <span style={{ fontSize: "10px", color: "var(--text-muted)", marginLeft: "4px" }}>
            {status === "typing" ? "Seen · typing..." : "Seen ✓"}
        </span>
    );
}, { noop: true });

export default definePlugin({
    id: "DmReadReceipt",
    name: "DmReadReceipt",
    description: "Shows a Seen label next to the timestamp when typing, a reply or a reaction suggests your DM was read.",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.Sharp],
    dependencies: ["MessageDecorationsAPI"],
    settings,

    start: load,
    stop() {
        save.flush();
        accountId = undefined;
        receipts = new Set();
        emitReceiptsChange();
    },

    flux: {
        CONNECTION_OPEN: load,
        MESSAGE_REACTION_ADD({ channelId, messageId, messageAuthorId, userId }: ReactionEvent) {
            const channel = ChannelStore.getChannel(channelId);
            if (!channel?.isDM() || channel.getRecipientId() !== userId) return;
            const authorId = messageAuthorId ?? MessageStore.getMessages(channelId)?.get?.(messageId)?.author?.id;
            if (!authorId || authorId !== UserStore.getCurrentUser()?.id) return;
            if (remember(authorId, messageId)) emitReceiptsChange();
        }
    },

    shouldRenderMessageDecoration({ message, channel }) {
        return message.state === "SENT" && channel.isDM() && message.author.id === UserStore.getCurrentUser()?.id;
    },
    renderMessageDecoration: ({ message, channel }) => <SeenIndicator message={message} channel={channel} />
});
