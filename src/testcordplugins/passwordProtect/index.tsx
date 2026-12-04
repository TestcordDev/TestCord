/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { SelectedChannelStore } from "@webpack/common";

import { contextMenus } from "./components/contextMenus";
import { startOverlay, stopOverlay } from "./components/overlay";
import { clearAccess, initData, selectChannel } from "./data";
import { startIdleWatcher, stopIdleWatcher } from "./idleLock";
import { settings } from "./settings";

function onChannelChange() {
    selectChannel(SelectedChannelStore.getChannelId(), settings.store.relockOnLeave);
}

export default definePlugin({
    id: "PasswordProtect",
    name: "PasswordProtect",
    description: "Local password privacy screens for channels and DMs, with leave and optional idle relocking. Does not encrypt messages. Disabling the plugin removes the screen.",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.x2b],
    settings,
    contextMenus,
    start() {
        clearAccess();
        onChannelChange();
        SelectedChannelStore.addChangeListener(onChannelChange);
        startOverlay();
        startIdleWatcher();
        void initData();
    },
    stop() {
        SelectedChannelStore.removeChangeListener(onChannelChange);
        stopIdleWatcher();
        stopOverlay();
        clearAccess();
    }
});
