/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addContextMenuPatch, NavContextMenuPatchCallback, removeContextMenuPatch } from "@api/ContextMenu";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Menu, NavigationRouter, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const logger = new Logger("DirectMessageBypass");

let opening = false;

async function openDm(userId: string, username?: string) {
    if (opening) return;
    opening = true;
    try {
        const { body } = await RestAPI.post({
            url: "/users/@me/channels",
            body: { recipients: [userId] }
        });

        if (body?.id) {
            NavigationRouter.transitionTo(`/channels/@me/${body.id}`);
        } else {
            showToast("Could not open DM with this user.", Toasts.Type.FAILURE);
        }
    } catch (e: any) {
        logger.error("Failed to open DM", e);
        const code = e?.body?.code;
        if (code === 50007) showToast("This user has DMs closed or has blocked you.", Toasts.Type.FAILURE);
        else showToast("Could not open DM with this user.", Toasts.Type.FAILURE);
    } finally {
        opening = false;
    }
}

const menuPatch: NavContextMenuPatchCallback = (children, props) => {
    const user = props?.user;
    if (!user || user.id === UserStore.getCurrentUser()?.id) return;

    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem
            id="dm-bypass-open"
            label="Message (no friend request)"
            action={() => openDm(user.id, user.username)}
        />
    );
};

export default definePlugin({
    id: "DirectMessageBypass",
    name: "DirectMessageBypass",
    description: "Open a DM with any user — including hidden/private profiles — without going through their profile or accepting their friend request.",
    tags: ["Utility", "Friends"],
    authors: [TestcordDevs.x2b],
    dependencies: ["ContextMenuAPI"],

    start() {
        addContextMenuPatch("user-context", menuPatch);
        addContextMenuPatch("user-profile-actions", menuPatch);
    },

    stop() {
        removeContextMenuPatch("user-context", menuPatch);
        removeContextMenuPatch("user-profile-actions", menuPatch);
    }
});
