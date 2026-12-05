/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { currentNotice, noticesQueue, popNotice, showNotice } from "@api/Notices";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { makeRange, OptionType, type PluginNative } from "@utils/types";
import type { OnlineStatus } from "@vencord/discord-types";
import { FluxDispatcher, IdleStore, SelfPresenceStore, useStateFromStores } from "@webpack/common";

import type { MonitorSnapshot, WatchEvent } from "./native";

const backOnlineMessage = "Welcome back! Click Exit idle or select Online from your status menu. Dismiss this notice to stay idle.";
const Native = IS_WEB ? undefined : VencordNative.pluginHelpers.CustomIdle as PluginNative<typeof import("./native")> | undefined;
let running = false;
let generation = 0;
let session = "";
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let ready = false;
let sourceIdle: boolean | undefined;
let suppressIdle = false;
let ownsIdle = false;
let previousAfk: boolean | undefined;
let appliedAfk: boolean | undefined;
let notificationsIdle = false;
let failureNotice = "";

function noticeMessage(notice: unknown) {
    return (notice as { message?: unknown; } | undefined)?.message;
}

function clearNotice(message: string) {
    if (!message) return;
    for (let i = noticesQueue.length - 1; i >= 0; i--)
        if (noticeMessage(noticesQueue[i]) === message) noticesQueue.splice(i, 1);
    if (noticeMessage(currentNotice) === message) popNotice();
}

function exitIdle() {
    suppressIdle = ready && sourceIdle !== false;
    ownsIdle = false;
    FluxDispatcher.dispatch({ type: "IDLE", idle: false });
    clearNotice(backOnlineMessage);
}

function applyAfk(force = false) {
    const afk = settings.store.alwaysSendPushNotifications || notificationsIdle;
    appliedAfk = afk;
    if (force || IdleStore.isAFK() !== afk) FluxDispatcher.dispatch({ type: "AFK", afk });
}

function releaseSource() {
    const wasReady = ready;
    ready = false;
    if (previousAfk !== undefined && IdleStore.isAFK() === appliedAfk && previousAfk !== appliedAfk)
        FluxDispatcher.dispatch({ type: "AFK", afk: previousAfk });
    if (ownsIdle && !settings.store.remainInIdle && IdleStore.isIdle())
        FluxDispatcher.dispatch({ type: "IDLE", idle: false });
    previousAfk = appliedAfk = undefined;
    sourceIdle = undefined;
    suppressIdle = ownsIdle = notificationsIdle = false;
    if (wasReady) clearNotice(backOnlineMessage);
}

function showFailure(error: string) {
    clearNotice(failureNotice);
    failureNotice = `CustomIdle system detection: ${error} Normal Discord idle detection remains active.`;
    showNotice({ message: failureNotice, buttonText: "Dismiss" });
}

function acceptSnapshot(snapshot: MonitorSnapshot) {
    if (!snapshot.ready) return;
    if (!ready) {
        previousAfk = IdleStore.isAFK();
        ownsIdle = IdleStore.isIdle();
        ready = true;
        applyAfk();
    }
    for (const event of snapshot.events) handleWatchEvent(event);
}

function handleWatchEvent(event: WatchEvent) {
    if ("StatusIdle" in event) {
        const changed = sourceIdle !== event.StatusIdle;
        sourceIdle = event.StatusIdle;
        if (!event.StatusIdle) {
            suppressIdle = false;
            if (changed && ownsIdle && IdleStore.isIdle()) plugin.handleOnline(true);
        } else if (changed && !suppressIdle && settings.store.idleTimeout !== 0 && !IdleStore.isIdle()) {
            ownsIdle = true;
            FluxDispatcher.dispatch({ type: "IDLE", idle: true, idleSince: Date.now() - settings.store.idleTimeout * 60000 });
        }
    } else {
        notificationsIdle = (settings.store.pushNotificationsTimeout !== 0 || settings.store.idleTimeout !== 0) && event.NotifsIdle;
        applyAfk();
    }
}

async function updateDetection() {
    const epoch = ++generation;
    clearTimeout(pollTimer);
    pollTimer = undefined;
    const old = session;
    session = "";
    releaseSource();
    clearNotice(failureNotice);
    failureNotice = "";
    try {
        if (old && Native) await Native.stopMonitor(old);
        if (epoch !== generation || !running || !settings.store.enableDetection) return;
        if (!Native) return showFailure("A desktop native helper is required.");
        const snapshot = await Native.startMonitor({
            executable: settings.store.monitorPath,
            sha256: settings.store.monitorSha256,
            statusTimeout: Math.max(1, Math.ceil(settings.store.idleTimeout || 60)),
            pushTimeout: Math.max(1, Math.ceil(settings.store.pushNotificationsTimeout || settings.store.idleTimeout || 60))
        });
        if (epoch !== generation || !running) {
            if (snapshot.session) await Native.stopMonitor(snapshot.session);
            return;
        }
        if (snapshot.error) return showFailure(snapshot.error);
        session = snapshot.session;
        const poll = async () => {
            if (epoch !== generation || !Native) return;
            try {
                const next = await Native.pollMonitor(snapshot.session);
                if (epoch !== generation) return;
                if (next.error || next.session !== snapshot.session) throw new Error(next.error || "The monitor session changed.");
                acceptSnapshot(next);
                pollTimer = setTimeout(poll, 250);
            } catch {
                if (epoch !== generation) return;
                session = "";
                releaseSource();
                await Native.stopMonitor(snapshot.session).catch(() => undefined);
                if (epoch === generation && running)
                    showFailure("The monitor stopped or its protocol failed. Toggle system detection to retry.");
            }
        };
        void poll();
    } catch {
        if (epoch === generation && running && settings.store.enableDetection)
            showFailure("The native monitor could not be started or stopped.");
    }
}

const settings = definePluginSettings({
    idleTimeout: {
        description: "Minutes before Discord goes idle (0 to disable auto-idle)",
        type: OptionType.SLIDER,
        markers: makeRange(0, 60, 5),
        default: 10,
        stickToMarkers: false,
        restartNeeded: true, // Because of the setInterval patch
        onChange: updateDetection
    },
    remainInIdle: {
        description: "When you come back to Discord, remain idle until you confirm you want to go online",
        type: OptionType.BOOLEAN,
        default: true
    },
    enableDetection: {
        description: "Use a verified local WayAFKNext monitor on Linux Wayland. Off by default; nothing is downloaded.",
        type: OptionType.BOOLEAN,
        default: false,
        target: "DESKTOP",
        onChange: updateDetection
    },
    monitorPath: {
        description: "Absolute path to your trusted wayafknext-monitor, or empty to check standard local installation paths.",
        type: OptionType.STRING,
        default: "",
        target: "DESKTOP",
        isValid: value => typeof value === "string" && (value === "" || (value.startsWith("/") && value.length <= 4096 && !value.includes("\0"))) || "Use an absolute executable path, not a command.",
        onChange: updateDetection
    },
    monitorSha256: {
        description: "Trusted SHA256 for a custom monitor build. Empty requires the pinned upstream v0.3.1 digest. Verify your binary before opting in.",
        type: OptionType.STRING,
        default: "",
        target: "DESKTOP",
        isValid: value => typeof value === "string" && (value === "" || /^[a-f\d]{64}$/i.test(value)) || "Enter a 64-digit hexadecimal SHA256.",
        onChange: updateDetection
    },
    pushNotificationsTimeout: {
        description: "With system detection, minutes before enabling mobile push notifications. 0 follows idleTimeout; both 0 disables timed push.",
        type: OptionType.SLIDER,
        markers: [0, 1, 2, 3, 4, 5, 10, 15, 20, 30, 45, 60],
        default: 0,
        stickToMarkers: true,
        target: "DESKTOP",
        onChange: updateDetection
    },
    alwaysSendPushNotifications: {
        description: "Always request mobile push while the verified system monitor is active, independent of idle status. Discord delivery rules still apply.",
        type: OptionType.BOOLEAN,
        default: false,
        target: "DESKTOP",
        onChange: updateDetection
    }
});

const plugin = definePlugin({
    id: "CustomIdle",
    name: "CustomIdle",
    description: "Allows you to set the time before Discord goes idle (or disable auto-idle), with optional Linux Wayland system detection.",
    tags: ["Activity", "Customisation"],
    authors: [Devs.newwares],
    settings,
    patches: [
        {
            find: 'type:"IDLE",idle:',
            replacement: [
                {
                    match: /(?<=Date\.now\(\)-\i>)6e5(?=\|\|)/,
                    replace: "$self.getIdleTimeout()"
                },
                {
                    match: /Math\.min\((\i\*\i\.\i\.\i\.SECOND),6e5\)/,
                    replace: "$1" // Decouple idle from afk (phone notifications will remain at user setting or 10 min maximum)
                },
                {
                    match: /\i\.\i\.dispatch\({type:"IDLE",idle:!1}\)/,
                    replace: "$self.handleOnline()"
                },
                {
                    match: /\i\.\i\.dispatch\({type:"IDLE",idle:!0,idleSince:\i}\)/,
                    replace: "($self.useSystemIdle()?void 0:$&)"
                }
            ]
        },
        {
            find: 'type:"AFK",afk:',
            replacement: {
                match: /\i\.\i\.dispatch\({type:"AFK",afk:![01]}\)/g,
                replace: "($self.useSystemIdle()?void 0:$&)"
            }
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

    start() {
        running = true;
        void updateDetection();
    },

    stop() {
        running = false;
        void updateDetection();
    },

    flux: {
        CONNECTION_OPEN() {
            const epoch = generation;
            queueMicrotask(() => { if (ready && epoch === generation) applyAfk(true); });
        }
    },

    useSystemIdle() {
        return ready;
    },

    handleOnline(fromSystem = false) {
        if (ready && !fromSystem) return;
        if (!settings.store.remainInIdle) {
            ownsIdle = false;
            FluxDispatcher.dispatch({ type: "IDLE", idle: false });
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
        if (ready) {
            suppressIdle = sourceIdle !== false;
            ownsIdle = false;
            clearNotice(backOnlineMessage);
        }
        if (status === "online" && IdleStore.isIdle()) exitIdle();
    },

    useSelfStatus() {
        return useStateFromStores([SelfPresenceStore], () => SelfPresenceStore.getStatus());
    },

    getIdleTimeout() {
        // milliseconds, default is 6e5
        const { idleTimeout } = settings.store;
        return ready || idleTimeout === 0 ? Infinity : idleTimeout * 60000;
    }
});

export default plugin;
