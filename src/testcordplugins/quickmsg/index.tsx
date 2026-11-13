/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { Constants, DraftStore, DraftType, RestAPI, showToast, Toasts } from "@webpack/common";

const DraftManager = findByPropsLazy("clearDraft", "saveDraft");
const sendingChannels = new Set<string>();

const settings = definePluginSettings({
    deleteDelay: {
        type: OptionType.NUMBER,
        description: "Delay in milliseconds between sending and deleting the message (lower = harder to catch, but may fail if the server is slow).",
        default: 0
    },
    suppressNotifications: {
        type: OptionType.BOOLEAN,
        description: "Send the message as a silent message (no pings).",
        default: true
    }
});

const QuickMsgIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg
        aria-hidden="true"
        role="img"
        width={width}
        height={height}
        className={className}
        viewBox="0 0 24 24"
        fill="currentColor"
    >
        <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
    </svg>
);

async function deleteWithRetry(channelId: string, messageId: string) {
    const url = Constants.Endpoints.MESSAGE(channelId, messageId);
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            await RestAPI.del({ url });
            return;
        } catch (err: any) {
            if (err?.status === 404) return;
            if (err?.status === 429 && attempt < 4) {
                const retryAfter = Number(err?.body?.retry_after);
                const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
                    ? Math.ceil(retryAfter * 1000) + 100
                    : 1000;
                await sleep(waitMs);
                continue;
            }
            console.error("[QuickMsg] Failed to delete message:", err);
            showToast("QuickMsg: Failed to delete sent message!", Toasts.Type.FAILURE);
            return;
        }
    }
}

async function quickSend(channelId: string) {
    if (sendingChannels.has(channelId)) return;
    const draft = DraftStore.getDraft(channelId, DraftType.ChannelMessage);
    if (!draft || !draft.trim()) return;

    const { deleteDelay, suppressNotifications } = settings.store;
    sendingChannels.add(channelId);

    let messageId: string | undefined;
    try {
        const res = await RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: {
                content: draft,
                flags: suppressNotifications ? 4096 : 0,
                mobile_network_type: "unknown",
                nonce: String(Date.now()),
                tts: false
            }
        });

        try {
            DraftManager.clearDraft(channelId, DraftType.ChannelMessage);
        } catch { }

        messageId = res?.body?.id;
    } catch (err) {
        console.error("[QuickMsg] Failed to send:", err);
        showToast("QuickMsg: Failed to send message.", Toasts.Type.FAILURE);
        return;
    } finally {
        sendingChannels.delete(channelId);
    }

    if (!messageId) return;

    if (deleteDelay > 0) {
        await sleep(deleteDelay);
    }

    await deleteWithRetry(channelId, messageId);
}

const QuickMsgButton: ChatBarButtonFactory = ({ isAnyChat, channel }) => {
    if (!isAnyChat) return null;

    return (
        <ChatBarButton
            tooltip="Quick Send & Delete"
            onClick={() => quickSend(channel.id)}
        >
            <QuickMsgIcon />
        </ChatBarButton>
    );
};

export default definePlugin({
    id: "QuickMsg",
    name: "QuickMsg",
    description: "Adds a chatbar button that sends the typed message and instantly deletes it",
    tags: ["Chat", "Privacy"],
    authors: [TestcordDevs.x2b],
    dependencies: ["ChatInputButtonAPI"],
    settings,

    chatBarButton: {
        icon: QuickMsgIcon,
        render: QuickMsgButton
    },

    stop() {
        sendingChannels.clear();
    }
});
