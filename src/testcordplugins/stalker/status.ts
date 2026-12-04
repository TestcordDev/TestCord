/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import type { OnlineStatus } from "@vencord/discord-types";
import { ChannelStore, NavigationRouter, PresenceStore, Toasts, UserStore } from "@webpack/common";

import { getStatusPreference, logStalkerEvent, settings, targets } from ".";
import { formatStatusTemplate, getHistoryAccount, historyReady, recordStatus, statusDelivery } from "./statusHistory";

let lastStatuses = new Map<string, OnlineStatus>();
const shouldNotifyForTransition = (previous: OnlineStatus, current: OnlineStatus) =>
    previous === "offline" && settings.store.notifyGoOnline
    || current === "dnd" && settings.store.notifyDnd
    || current === "idle" && settings.store.notifyIdle
    || current === "online" && settings.store.notifyOnline
    || current === "offline" && settings.store.notifyOffline;

export const init = () => {
    lastStatuses = new Map(targets.map(id => [id, PresenceStore.getStatus(id) ?? "offline"]));
    PresenceStore.addChangeListener(statusChange);
};
export const deinit = () => {
    PresenceStore.removeChangeListener(statusChange);
    lastStatuses.clear();
};
export const statusChange = () => {
    const ownId = UserStore.getCurrentUser()?.id;
    if (!historyReady() || getHistoryAccount() !== ownId) return;
    const ownStatus = ownId ? PresenceStore.getStatus(ownId) : "offline";
    for (const id of lastStatuses.keys()) if (!targets.includes(id)) lastStatuses.delete(id);
    for (const id of targets) {
        const current = PresenceStore.getStatus(id) ?? "offline";
        const previous = lastStatuses.get(id);
        lastStatuses.set(id, current);
        if (previous == null || previous === current) continue;
        const user = UserStore.getUser(id);
        if (!user) continue;
        const statusPreference = getStatusPreference(current);
        const loginPreference = getStatusPreference("login");
        const preference = statusPreference.mode === "auto" && previous === "offline" && current !== "offline" && (loginPreference.mode !== "auto" || settings.store.notifyGoOnline)
            ? loginPreference : statusPreference;
        const body = formatStatusTemplate(preference.template, user.username, previous, current);
        let delivery = statusDelivery(preference.mode, shouldNotifyForTransition(previous, current), settings.store.muteOnDND, ownStatus);
        const onClick = () => {
            const channelId = ChannelStore.getDMFromUserId(id);
            if (channelId) NavigationRouter.transitionTo(`/channels/@me/${channelId}`);
        };
        if (delivery === "desktop") {
            if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                const notification = new Notification("Stalker", { body, icon: user.getAvatarURL() });
                notification.onclick = onClick;
            } else delivery = "toast";
        }
        if (delivery === "toast") Toasts.show({ id: Toasts.genId(), message: body, type: Toasts.Type.MESSAGE });
        else if (delivery === "auto") void showNotification({ title: "Stalker", body, icon: user.getAvatarURL(), onClick, noPersist: true });
        const timestamp = Date.now();
        if (settings.store.enableStatusHistory) recordStatus({ timestamp, userId: id, username: user.username, from: previous, to: current, body, delivery }, settings.store.statusHistoryLimit);
        logStalkerEvent({ timestamp: new Date(timestamp).toISOString(), userId: id, username: user.username, action: "status_change", details: `Status changed from ${previous} to ${current}.`, metadata: { from: previous, to: current } });
    }
};
