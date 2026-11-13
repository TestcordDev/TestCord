/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { addMessagePopoverButton as addButton, removeMessagePopoverButton as removeButton } from "@api/MessagePopover";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Constants, FluxDispatcher, Menu, MessageActions, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    deleteOriginalMessage: {
        type: OptionType.BOOLEAN,
        description: "Delete the original server-side message after silent edit. If disabled, the original message will reappear after client reload.",
        default: true
    },
    deleteDelay: {
        type: OptionType.NUMBER,
        description: "Delay (in milliseconds) before deleting the original message.",
        default: 200
    },
    suppressNotifications: {
        type: OptionType.BOOLEAN,
        description: "Suppress notifications for the newly sent edited message (prevents pinging mentioned users).",
        default: true
    },
    accentColor: {
        type: OptionType.STRING,
        description: "Accent color for the Silent Edit icon (hex code).",
        default: "#ed4245"
    }
});

const getAccentColor = () => settings.store.accentColor || "#ed4245";

const SilentEditIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill={getAccentColor()}>
        <path d="M19.2929 9.8299L19.9409 9.18278C21.353 7.77064 21.353 5.47197 19.9409 4.05892C18.5287 2.64678 16.2292 2.64678 14.817 4.05892L14.1699 4.70694L19.2929 9.8299ZM12.8962 5.97688L5.18469 13.6906L10.3085 18.813L18.0201 11.0992L12.8962 5.97688ZM4.11851 20.9704L8.75906 19.8112L4.18692 15.239L3.02678 19.8796C2.95028 20.1856 3.04028 20.5105 3.26349 20.7337C3.48669 20.9569 3.8116 21.046 4.11851 20.9704Z" />
    </svg>
);

const pendingSilentEdits = new Map<string, { channelId: string; message: any; }>();
let originalEditMessage: any = null;
let wrappedEditMessage: any = null;

function messageHasNonTextMedia(message: any): boolean {
    const attachmentCount = message?.attachments?.length ?? 0;
    const stickerCount = message?.stickerItems?.length ?? message?.sticker_items?.length ?? message?.stickers?.length ?? 0;
    return attachmentCount > 0 || stickerCount > 0 || Boolean(message?.poll);
}

async function handleSilentEditSubmit(channelId: string, messageId: string, content: string, originalMessage: any) {
    if (messageHasNonTextMedia(originalMessage)) {
        throw new Error("Messages with attachments, stickers, or polls cannot be silently reposted without losing media.");
    }

    const { deleteOriginalMessage = true, deleteDelay = 200, suppressNotifications = true } = settings.store;

    const body: any = {
        content,
        nonce: messageId,
        flags: suppressNotifications ? 4096 : 0,
        mobile_network_type: "unknown",
        tts: false
    };

    const ref = originalMessage?.message_reference || originalMessage?.messageReference;
    if (ref?.message_id) {
        body.message_reference = {
            channel_id: ref.channel_id,
            message_id: ref.message_id,
            guild_id: ref.guild_id
        };
    }

    // 1. Post the new edited message content to Discord server FIRST before ending edit or deleting original
    await RestAPI.post({
        url: Constants.Endpoints.MESSAGES(channelId),
        body
    });

    // 2. Now that POST succeeded, clear pending state and close Discord's inline editor
    pendingSilentEdits.delete(messageId);
    FluxDispatcher.dispatch({ type: "MESSAGE_END_EDIT", channelId });

    if (deleteOriginalMessage) {
        await sleep(Math.max(0, deleteDelay));

        // 3. Delete the original message from Discord's server
        const deleted = await RestAPI.del({
            url: Constants.Endpoints.MESSAGE(channelId, messageId)
        }).then(() => true).catch(err => {
            console.error("[SilentEdit] Failed to delete original message:", err);
            showToast("Silent Edit sent new message, but failed to delete original.", Toasts.Type.FAILURE);
            return false;
        });

        if (deleted) {
            // 4. Purge the original message from local MessageLogger & MessageLoggerEnhanced so it doesn't show in red
            FluxDispatcher.dispatch({
                type: "MESSAGE_DELETE",
                channelId,
                id: messageId,
                mlDeleted: true
            });

            const mleDb = await import("../../equicordplugins/messageLoggerEnhanced/db").catch(() => null);
            if (mleDb?.deleteMessageIDB) {
                await mleDb.deleteMessageIDB(messageId).catch(() => {});
            }
        }
    }
}

function startSilentEdit(channelId: string, message: any) {
    if (messageHasNonTextMedia(message)) {
        showToast("Silent Edit skipped: messages with attachments or stickers cannot be reposted without losing media.", Toasts.Type.FAILURE);
        return;
    }

    pendingSilentEdits.set(message.id, { channelId, message });

    // Open inline edit box in Discord UI
    if (typeof (MessageActions as any).startEditMessage === "function") {
        (MessageActions as any).startEditMessage(channelId, message.id, message.content);
    } else {
        FluxDispatcher.dispatch({
            type: "MESSAGE_START_EDIT",
            channelId,
            messageId: message.id,
            content: message.content
        });
    }
}

const messageContextMenuPatch: NavContextMenuPatchCallback = (children, { message }) => {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!message || !currentUserId || message.author?.id !== currentUserId || message.deleted) return;

    const group = findGroupChildrenByChildId("edit", children) ?? children;
    group.push(
        <Menu.MenuItem
            id="tc-silent-edit"
            label={<span style={{ color: getAccentColor() }}>Silent Edit</span>}
            action={() => startSilentEdit(message.channel_id, message)}
            icon={SilentEditIcon}
        />
    );
};

export default definePlugin({
    id: "SilentEdit",
    name: "SilentEdit",
    description: "\"Silently\" edit a message without showing the (edited) tag and bypass message loggers.",
    tags: ["Chat", "Privacy"],
    authors: [{ name: "Aurick", id: 1348025017233047634n }, TestcordDevs.nnenaza, TestcordDevs.x2b],
    dependencies: ["MessagePopoverAPI", "ContextMenuAPI"],
    settings,

    contextMenus: {
        "message": messageContextMenuPatch
    },

    flux: {
        MESSAGE_END_EDIT({ channelId }: { channelId?: string; }) {
            if (!channelId) {
                pendingSilentEdits.clear();
                return;
            }
            for (const [msgId, entry] of pendingSilentEdits) {
                if (entry.channelId === channelId) {
                    pendingSilentEdits.delete(msgId);
                }
            }
        },
        CHANNEL_SELECT() {
            pendingSilentEdits.clear();
        }
    },

    start() {
        // Intercept MessageActions.editMessage so when the user presses Enter, we run our silent edit flow instead
        if (MessageActions && (MessageActions as any).editMessage && !originalEditMessage) {
            const orig = (MessageActions as any).editMessage;
            const wrapper = async function (this: unknown, channelId: string, messageId: string, contentObj: any) {
                if (pendingSilentEdits.has(messageId)) {
                    const pending = pendingSilentEdits.get(messageId)!;
                    const content = typeof contentObj === "string" ? contentObj : (contentObj?.content ?? "");
                    if (!content.trim()) {
                        showToast("Silent Edit failed: message content cannot be empty.", Toasts.Type.FAILURE);
                        return;
                    }

                    try {
                        await handleSilentEditSubmit(channelId, messageId, content, pending.message);
                    } catch (error: any) {
                        console.error("[SilentEdit] Error submitting silent edit:", error);
                        showToast(error?.message || "Silent Edit failed — original message preserved.", Toasts.Type.FAILURE);
                    }
                    return;
                }

                return orig.apply(this, arguments);
            };

            try {
                (MessageActions as any).editMessage = wrapper;
                originalEditMessage = orig;
                wrappedEditMessage = wrapper;
            } catch (error) {
                console.error("[SilentEdit] Failed to wrap MessageActions.editMessage:", error);
                originalEditMessage = null;
                wrappedEditMessage = null;
            }
        }

        addButton("SilentEdit", msg => {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId || msg.author?.id !== currentUserId || msg.deleted) return null;

            return {
                label: "Silent Edit",
                icon: SilentEditIcon,
                message: msg,
                channel: ChannelStore.getChannel(msg.channel_id),
                onClick: () => startSilentEdit(msg.channel_id, msg)
            };
        }, SilentEditIcon);
    },

    stop() {
        removeButton("SilentEdit");
        if (originalEditMessage && wrappedEditMessage && MessageActions) {
            try {
                if ((MessageActions as any).editMessage === wrappedEditMessage) {
                    (MessageActions as any).editMessage = originalEditMessage;
                }
            } catch (error) {
                console.error("[SilentEdit] Failed to restore MessageActions.editMessage:", error);
            } finally {
                originalEditMessage = null;
                wrappedEditMessage = null;
            }
        }
        pendingSilentEdits.clear();
    }
});
