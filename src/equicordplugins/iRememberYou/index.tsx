/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
import { PluginHealth } from "@api/PluginHealth";
import { EyeIcon } from "@components/Icons";
import SettingsPlugin from "@plugins/_core/settings";
import { EquicordDevs } from "@utils/constants";
import { removeFromArray } from "@utils/misc";
import definePlugin from "@utils/types";

import { Data } from "./components/data";
import DataUI from "./components/ui";

let dataManager: Data | undefined;

export default definePlugin({
    id: "IRememberYou",
    name: "IRememberYou",
    description: "Locally saves everyone you've been communicating with (including servers), in case of lose",
    tags: ["Chat", "Servers"],
    authors: [EquicordDevs.zoodogood, EquicordDevs.keircn, EquicordDevs.tt],
    dependencies: ["MessageEventsAPI"],

    patches: [],

    async start() {
        const data = dataManager = new Data();
        try {
            await data.initializeUsersCollection();
        } catch (error) {
            if (dataManager === data) PluginHealth.recordRuntimeError(this.name, "load collection", error);
            return;
        }
        if (dataManager !== data) return;

        data.writeGuildsOwnersToCollection();
        data.writeMembersFromUserGuildsToCollection();
        SettingsPlugin.customEntries.push({
            key: "equicord_i_remember_you",
            title: "I Remember You",
            Component: () => <DataUI usersCollection={data.usersCollection} />,
            Icon: EyeIcon
        });
        data._onMessagePreSend_preSend = addMessagePreSendListener(
            data.onMessagePreSend.bind(data)
        );
        data.storageAutoSaveProtocol();
    },

    stop() {
        removeFromArray(SettingsPlugin.customEntries, e => e.key === "equicord_i_remember_you");

        const data = dataManager;
        dataManager = undefined;
        if (!data) return;
        removeMessagePreSendListener(data._onMessagePreSend_preSend);
        clearInterval(data._storageAutoSaveProtocol_interval);
    },
});
