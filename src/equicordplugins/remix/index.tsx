/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { PaintbrushIcon } from "@components/Icons";
import { EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { extractAndLoadChunksLazy } from "@webpack";
import { ChannelStore, closeModal, DraftType, FluxDispatcher, Menu, openModal, PendingReplyStore, SelectedChannelStore, UploadHandler } from "@webpack/common";

import RemixModal from "./RemixModal";
import css from "./styles.css?managed";

const settings = definePluginSettings({
    interceptUploads: {
        type: OptionType.BOOLEAN,
        description: "Open Remix when you add an image to the composer, instead of attaching it straight away",
        default: false
    }
});

const requireCreateStickerModal = extractAndLoadChunksLazy([".CREATE_STICKER_MODAL,", "isDisplayingIndividualStickers"]);
const requireSettingsMenu = extractAndLoadChunksLazy(['type:"USER_SETTINGS_MODAL_OPEN"']);

const validMediaTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];

const UploadContextMenuPatch: NavContextMenuPatchCallback = (children, props) => {
    if (children.find(c => c?.props?.id === "vc-remix")) return;

    children.push(<Menu.MenuItem
        id="vc-remix"
        label="Remix"
        action={() => {
            const key = openModal(props =>
                <RemixModal modalProps={props} close={() => closeModal(key)} />
            );
        }}
    />);
};

const MessageContextMenuPatch: NavContextMenuPatchCallback = (children, props) => {
    const url = props.itemHref ?? props.itemSrc;
    if (!url) return;
    if (props.attachment && !validMediaTypes.includes(props.attachment.content_type)) return;

    const group = findGroupChildrenByChildId("copy-text", children);
    if (!group) return;
    if (group.find(c => c?.props?.id === "vc-remix")) return;

    const index = group.findIndex(c => c?.props?.id === "copy-text");

    group.splice(index + 1, 0, <Menu.MenuItem
        id="vc-remix"
        label="Remix"
        icon={PaintbrushIcon}
        leadingAccessory={{ type: "icon", icon: PaintbrushIcon }}
        action={() => {
            const key = openModal(modalProps =>
                <RemixModal modalProps={modalProps} close={() => closeModal(key)} url={url} />
            );
        }}
    />);
};

export function sendRemix(blob: Blob) {
    const currentChannelId = SelectedChannelStore.getChannelId();
    const channel = ChannelStore.getChannel(currentChannelId);
    const reply = PendingReplyStore.getPendingReply(currentChannelId);
    if (reply) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", currentChannelId });

    const file = new File([blob], "remix.png", { type: "image/png" });
    UploadHandler.promptToUpload([file], channel, DraftType.ChannelMessage);
}

/* Remix revealed: edit before sending.
 * Intercepts image files added to the composer (Clipify's upload interception),
 * offers "send original" or the existing Remix editor, and re-adds afterwards.
 */
const approved = new WeakSet<File>();

let interceptor: ((action: unknown) => void) | null = null;

function reAddFiles(files: File[], channelId: string, draftType: number) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return;
    files.forEach(f => approved.add(f));
    UploadHandler.promptToUpload(files, channel, draftType);
}

function handleUploadAction(action: unknown): void {
    if (!action || typeof action !== "object" || !("type" in action)) return;
    const payload = action as { type: string; channelId?: string; draftType?: number; files?: unknown; };
    if (payload.type !== "UPLOAD_ATTACHMENT_ADD_FILES") return;
    if ((payload.draftType ?? DraftType.ChannelMessage) !== DraftType.ChannelMessage) return;
    if (!Array.isArray(payload.files)) return;

    const files = payload.files.filter((f): f is File => f instanceof File && !approved.has(f));
    const target = files.find(f => validMediaTypes.includes(f.type));
    if (!target) return;

    const channelId = payload.channelId ?? SelectedChannelStore.getChannelId();
    if (!channelId) return;

    const others = files.filter(f => f !== target);
    const draftType = payload.draftType ?? DraftType.ChannelMessage;

    // Neutralise the original action; files are re-added once the user decides.
    payload.files = [];
    const url = URL.createObjectURL(target);

    // Opening a modal dispatches, so defer out of the current dispatch.
    setTimeout(() => {
        const key = openModal(modalProps => (
            <RemixModal
                modalProps={modalProps}
                close={() => closeModal(key)}
                url={url}
                onSendOriginal={() => reAddFiles([target, ...others], channelId, draftType)}
            />
        ));
    }, 0);
}

export default definePlugin({
    id: "RemixRevived",
    name: "RemixRevived",
    description: "Revives Remix and brings it to Desktop",
    tags: ["Customisation", "Fun"],
    authors: [EquicordDevs.MrDiamond, EquicordDevs.meowabyte],
    settings,
    contextMenus: {
        "channel-attach": UploadContextMenuPatch,
        "message": MessageContextMenuPatch,
    },
    managedStyle: css,
    start() {
        if (!interceptor) {
            interceptor = action => {
                try {
                    if (settings.store.interceptUploads) handleUploadAction(action);
                } catch (error) {
                    console.error("[Remix] Upload interception failed", error);
                }
            };
            FluxDispatcher.addInterceptor(interceptor);
        }
    },
    stop() {
        if (interceptor) {
            const index = FluxDispatcher._interceptors?.indexOf(interceptor) ?? -1;
            if (index >= 0) FluxDispatcher._interceptors.splice(index, 1);
            interceptor = null;
        }
    },
});
