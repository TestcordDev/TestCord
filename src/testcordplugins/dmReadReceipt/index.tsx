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
import { ChannelStore, FluxDispatcher, lodash, MessageStore, SnowflakeUtils, TypingStore, useEffect, UserStore, useStateFromStores } from "@webpack/common";

const logger = new Logger("DmReadReceipt");
const getStore = makeLazy(() => DataStore.createStore("DmReadReceipt", "receipts"));
const CACHE_KEYS = ["cache"] as const;
const MAX_RECEIPTS = 5000;
let receipts = new Set<string>();
let accountId: string | undefined;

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
    MessageStore.emitChange();
}

function remember(authorId: string, id: string) {
    if (authorId !== accountId || receipts.has(id) || !settings.store.cache) return;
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

function fromRecipient(reaction: MessageReaction & { me_burst?: boolean; burst_me?: boolean; }) {
    return reaction.count > Number(reaction.me) + Number(!!(reaction.me_burst || reaction.burst_me));
}

const SeenIndicator = ErrorBoundary.wrap(function SeenIndicator({ message, channel }: ReceiptProps) {
    const { cache } = settings.use(CACHE_KEYS);
    const { id } = message;
    const recipient = channel.getRecipientId();
    const status = useStateFromStores([TypingStore, MessageStore], () => {
        if (!recipient) return null;
        if (TypingStore.isTyping(channel.id, recipient)) return "typing";
        const messages = MessageStore.getMessages(channel.id);
        const last = messages.last();
        if ((messages.get(id) ?? message).reactions.some(fromRecipient)
            || last?.author.id === recipient && SnowflakeUtils.compare(last.id, id) > 0) return "seen";
        return cache && accountId === message.author.id && receipts.has(id) ? "cached" : null;
    }, [channel.id, recipient, message, cache]);

    useEffect(() => {
        if (cache && (status === "seen" || status === "typing")) remember(message.author.id, id);
    }, [cache, status, id, message.author.id]);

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
    },

    flux: {
        CONNECTION_OPEN: load,
        MESSAGE_REACTION_ADD({ channelId, messageId, messageAuthorId, userId }: ReactionEvent) {
            const channel = ChannelStore.getChannel(channelId);
            if (!channel?.isDM() || channel.getRecipientId() !== userId) return;
            const authorId = messageAuthorId ?? MessageStore.getMessages(channelId).get(messageId)?.author.id;
            if (!authorId || authorId !== UserStore.getCurrentUser()?.id) return;
            if (remember(authorId, messageId)) FluxDispatcher.wait(() => MessageStore.emitChange());
        }
    },

    shouldRenderMessageDecoration({ message, channel }) {
        return message.state === "SENT" && channel.isDM() && message.author.id === UserStore.getCurrentUser()?.id;
    },
    renderMessageDecoration: ({ message, channel }) => <SeenIndicator message={message} channel={channel} />
});
