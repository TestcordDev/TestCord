/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Devs } from "@utils/constants";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { Message } from "@vencord/discord-types";
import { Button, FluxDispatcher, Forms, Menu, TextArea, useState } from "@webpack/common";

const MAX_LOCAL_ITEMS = 500;
const localEdits = new Map<string, string>();
const localDeletes = new Set<string>();

function setLocalEdit(key: string, value: string) {
    localEdits.delete(key);
    localEdits.set(key, value);
    while (localEdits.size > MAX_LOCAL_ITEMS) {
        const oldest = localEdits.keys().next().value;
        if (oldest === undefined) break;
        localEdits.delete(oldest);
    }
}

function addLocalDelete(key: string) {
    localDeletes.delete(key);
    localDeletes.add(key);
    while (localDeletes.size > MAX_LOCAL_ITEMS) {
        const oldest = localDeletes.values().next().value;
        if (oldest === undefined) break;
        localDeletes.delete(oldest);
    }
}

function getLocalEdit(channelId: string, messageId: string) {
    const key = `${channelId}-${messageId}`;
    return localEdits.get(key);
}

function isLocallyDeleted(channelId: string, messageId: string) {
    const key = `${channelId}-${messageId}`;
    return localDeletes.has(key);
}

function EditModal({ message, modalProps }: { message: Message; modalProps: any; }) {
    const key = `${message.channel_id}-${message.id}`;
    const [content, setContent] = useState(localEdits.get(key) || message.content);

    return (
        <ModalRoot {...modalProps}>
            <ModalHeader>
                <Forms.FormTitle tag="h2">Edit Message (Local Demo)</Forms.FormTitle>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent>
                <Forms.FormText style={{ marginBottom: "8px" }}>
                    This will only change the message locally on your client. Perfect for demonstrating security vulnerabilities.
                </Forms.FormText>
                <TextArea
                    value={content}
                    onChange={setContent}
                    placeholder="Enter new message content..."
                    rows={5}
                />
            </ModalContent>
            <ModalFooter>
                <Button
                    onClick={() => {
                        console.log(`[LocalMessageEditor] Editing message ${message.id} to: "${content}"`);
                        setLocalEdit(key, content);

                        // Direct DOM manipulation - find and update the message element
                        const selectors = [
                            `#chat-messages-${message.id}`,
                            `[id*="${message.id}"]`,
                            `li[id*="${message.id}"]`,
                            `div[id*="${message.id}"]`
                        ];

                        let found = false;
                        for (const selector of selectors) {
                            const messageElements = document.querySelectorAll(selector);

                            if (messageElements.length > 0) {
                                messageElements.forEach(element => {
                                    const textContent =
                                        element.querySelector('[class*="messageContent"]') ||
                                        element.querySelector('[class*="message-content"]') ||
                                        element.querySelector('[class*="markup"]') ||
                                        element.querySelector('div[class*="content"] > div');

                                    if (textContent) {
                                        textContent.textContent = content;
                                        found = true;
                                        console.log(`[LocalMessageEditor] ✅ Message ${message.id} edited in DOM`);
                                    }
                                });

                                if (found) break;
                            }
                        }

                        if (!found) {
                            console.warn(`[LocalMessageEditor] Could not find message ${message.id} in DOM, stored for later`);
                        }

                        FluxDispatcher.dispatch({
                            type: "MESSAGE_UPDATE",
                            message: {
                                id: message.id,
                                channel_id: message.channel_id
                            }
                        });

                        console.log("[LocalMessageEditor] Message edited locally");
                        modalProps.onClose();
                    }}
                >
                    Save Local Edit
                </Button>
                <Button
                    color={Button.Colors.TRANSPARENT}
                    onClick={modalProps.onClose}
                >
                    Cancel
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

const messageCtxPatch: NavContextMenuPatchCallback = (children, { message }: { message: Message; }) => {
    if (!message) return;

    const group = findGroupChildrenByChildId("copy-text", children);
    if (!group) return;

    const key = `${message.channel_id}-${message.id}`;
    const hasLocalEdit = localEdits.has(key);
    const hasLocalDelete = localDeletes.has(key);

    const insertIndex = group.findIndex(c => c?.props?.id === "copy-text") + 1;

    const items = [
        <Menu.MenuItem
            key="vc-local-edit"
            id="vc-local-edit"
            label={hasLocalEdit ? "Edit Again (Local Demo)" : "Edit Message (Local Demo)"}
            action={() => {
                openModal(props => <EditModal message={message} modalProps={props} />);
            }}
        />
    ];

    if (!hasLocalDelete) {
        items.push(
            <Menu.MenuItem
                key="vc-local-delete"
                id="vc-local-delete"
                label="Delete Message (Local Demo)"
                color="danger"
                action={() => {
                    console.log(`[LocalMessageEditor] Deleting message ${message.id}`);
                    addLocalDelete(key);
                    FluxDispatcher.dispatch({
                        type: "MESSAGE_DELETE",
                        id: message.id,
                        channelId: message.channel_id
                    });
                }}
            />
        );
    }

    if (hasLocalEdit || hasLocalDelete) {
        items.push(
            <Menu.MenuItem
                key="vc-local-restore"
                id="vc-local-restore"
                label="Restore Original Message"
                action={() => {
                    console.log(`[LocalMessageEditor] Restoring message ${message.id}`);
                    localEdits.delete(key);
                    localDeletes.delete(key);

                    FluxDispatcher.dispatch({
                        type: "MESSAGE_UPDATE",
                        message: {
                            id: message.id,
                            channel_id: message.channel_id
                        }
                    });

                    console.log("[LocalMessageEditor] Message restored");
                }}
            />
        );
    }

    group.splice(insertIndex, 0, ...items);
};

export default definePlugin({
    id: "LocalMessageEditor",
    name: "LocalMessageEditor",
    description: "Edit and delete any message locally to demonstrate Discord security vulnerabilities",
    tags: ["Chat", "Utility"],
    authors: [(Devs as any).nobody],
    dependencies: ["ContextMenuAPI"],

    patches: [
        {
            find: ".NITRO_NOTIFICATION,[",
            replacement: {
                match: /hideActivityInvite:\i\}=\i;/,
                replace: "$&if($self.checkDeleted(arguments[0]?.message))return null;"
            }
        },
        {
            find: "__invalid_messageContent",
            replacement: {
                match: /(childrenMessageContent:\(0,\i\.jsx\)\(\i\.\i,\{className:\i\(\)\(\i\.__invalid_messageContent,\{\[\i\.oE\]:\i\}\),message:(\i),content:)\i/,
                replace: "$1$self.getContent($2)"
            }
        }
    ],

    checkDeleted(message: any) {
        if (!message) return false;
        return isLocallyDeleted(message.channel_id, message.id);
    },

    getContent(message: any) {
        if (!message) return message?.content;
        const edited = getLocalEdit(message.channel_id, message.id);
        return edited !== undefined ? edited : message.content;
    },

    contextMenus: {
        "message": messageCtxPatch
    },

    start() {
        console.log("[LocalMessageEditor] Plugin started!");
    },

    stop() {
        localEdits.clear();
        localDeletes.clear();
        console.log("[LocalMessageEditor] Stopped");
    }

});
