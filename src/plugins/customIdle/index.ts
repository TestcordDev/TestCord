/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { currentNotice, noticesQueue, popNotice, showNotice } from "@api/Notices";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import type { OnlineStatus } from "@vencord/discord-types";
import { FluxDispatcher, IdleStore, SelfPresenceStore, useStateFromStores } from "@webpack/common";

const backOnlineMessage = "Welcome back! Click Exit idle or select Online from your status menu. Dismiss this notice to stay idle.";

function noticeMessage(notice: unknown) {
    return (notice as { message?: unknown; } | undefined)?.message;
}

function exitIdle() {
    FluxDispatcher.dispatch({ type: "IDLE", idle: false });
    const queuedIndex = noticesQueue.findIndex(notice => noticeMessage(notice) === backOnlineMessage);
    if (queuedIndex !== -1) noticesQueue.splice(queuedIndex, 1);
    if (noticeMessage(currentNotice) === backOnlineMessage) popNotice();
}

const settings = definePluginSettings({
    idleTimeout: {
        description: "Minutes before Discord goes idle (0 to disable auto-idle)",
        type: OptionType.SLIDER,
        markers: makeRange(0, 60, 5),
        default: 10,
        stickToMarkers: false,
        restartNeeded: true // Because of the setInterval patch
    },
    remainInIdle: {
        description: "When you come back to Discord, remain idle until you confirm you want to go online",
        type: OptionType.BOOLEAN,
        default: true
    }
});

export default definePlugin({
    id: "CustomIdle",
    name: "CustomIdle",
    description: "Allows you to set the time before Discord goes idle (or disable auto-idle)",
    tags: ["Activity", "Customisation"],
    authors: [Devs.newwares],
    settings,
    patches: [
        {
            find: 'type:"IDLE",idle:',
            replacement: [
                {
                    match: /(?<=Date\.now\(\)-\i>)6e5\|\|/,
                    replace: "$self.getIdleTimeout()||"
                },
                {
                    match: /Math\.min\((\i\*\i\.\i\.\i\.SECOND),6e5\)/,
                    replace: "$1" // Decouple idle from afk (phone notifications will remain at user setting or 10 min maximum)
                },
                {
                    match: /\i\.\i\.dispatch\({type:"IDLE",idle:!1}\)/,
                    replace: "$self.handleOnline()"
                }
            ]
        },
        {
            find: 'action:"PRESS_SET_STATUS"',
            replacement: [
                {
                    match: /(?<=action:\(\)=>\{)(?=\(0,\i\.\i\)\(\{nextStatus:(\i),prevStatus:\i\}\))/,
                    replace: "$self.handleStatusSelection($1);"
                },
                {
                    match: /(?<=let \i=)\(0,\i\.\i\)\(\[(\i\.\i)\],\(\)=>\1\.getStatus\(\i\.id\)\)(?=,\i=\i\(\i\.\i\.useSetting\(\)\))/,
                    replace: "$self.useSelfStatus()"
                }
            ]
        }
    ],

    handleOnline() {
        if (!settings.store.remainInIdle) {
            FluxDispatcher.dispatch({
                type: "IDLE",
                idle: false
            });
            return;
        }

        if (
            noticeMessage(currentNotice) === backOnlineMessage ||
            noticesQueue.some(notice => noticeMessage(notice) === backOnlineMessage)
        ) return;

        showNotice({
            message: backOnlineMessage,
            buttonText: "Exit idle",
            callback() {
                exitIdle();
            }
        });
    },

    handleStatusSelection(status: OnlineStatus) {
        if (status === "online" && IdleStore.isIdle()) exitIdle();
    },

    useSelfStatus() {
        return useStateFromStores([SelfPresenceStore], () => SelfPresenceStore.getStatus());
    },

    getIdleTimeout() {
        // milliseconds, default is 6e5
        const { idleTimeout } = settings.store;
        return idleTimeout === 0 ? Infinity : idleTimeout * 60000;
    }
});
