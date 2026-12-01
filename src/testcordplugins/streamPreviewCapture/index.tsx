/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addChannelToolbarButton, removeChannelToolbarButton } from "@api/HeaderBar";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

import { onVoiceStateUpdates, startCapture, stopCapture } from "./capture";
import { ChannelToolbarEntry, HeaderBarEntry } from "./HeaderButtons";
import { StreamPreviewIcon } from "./Icons";
import { channelMenu, groupMenu, guildMenu, userMenu } from "./menus";
import { closePluginMenu } from "./PluginMenu";
import { settings } from "./settings";
import { getNative, injectStyles, PLUGIN_NAME, removeStyles } from "./utils";

const TOOLBAR_BUTTON_ID = `${PLUGIN_NAME}-toolbar`;

export default definePlugin({
    id: "StreamPreviewCapture",
    name: "StreamPreviewCapture",
    description: "Saves every new stream preview in the background across servers, voice channels, group chats, and specific users, with a menu, gallery, and stats.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,

    // Window title bar button, shown or hidden based on settings (see HeaderButtons.tsx).
    headerBarButton: {
        icon: StreamPreviewIcon,
        render: HeaderBarEntry,
        priority: 50,
        location: "headerbar"
    },

    // Updates LIVE badges right away and speeds up the first capture when a tracked user starts streaming.
    flux: {
        VOICE_STATE_UPDATES: onVoiceStateUpdates
    },

    contextMenus: {
        "guild-context": guildMenu,
        "guild-header-popout": guildMenu,
        "channel-context": channelMenu,
        "gdm-context": groupMenu,
        "user-context": userMenu
    },

    start() {
        if (IS_WEB) return;
        injectStyles();

        if (!getNative()) {
            showToast(
                "StreamPreviewCapture: Native helper is unavailable, so saving to disk will not work in this client.",
                Toasts.Type.FAILURE
            );
            return;
        }

        // Alternative button location in the channel toolbar
        addChannelToolbarButton(TOOLBAR_BUTTON_ID, ChannelToolbarEntry, 50);
        startCapture();
    },

    stop() {
        stopCapture();
        removeChannelToolbarButton(TOOLBAR_BUTTON_ID);
        closePluginMenu();
        removeStyles();
    }
});
