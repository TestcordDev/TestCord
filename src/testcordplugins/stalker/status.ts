/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import type { OnlineStatus } from "@vencord/discord-types";
import { ChannelStore, NavigationRouter, PresenceStore, UserStore } from "@webpack/common";

import { logStalkerEvent, settings, targetSet } from ".";

const lastStatuses = new Map<string, OnlineStatus>();

const NOTIFICATION_COLOR = "#5865f2";

const shouldNotifyForTransition = (lastStatus: OnlineStatus, newStatus: OnlineStatus): boolean => {
    if (lastStatus === "offline" && settings.store.notifyGoOnline) return true;
    if (newStatus === "dnd" && settings.store.notifyDnd) return true;
    if (newStatus === "idle" && settings.store.notifyIdle) return true;
    if (newStatus === "online" && settings.store.notifyOnline) return true;
    if (newStatus === "offline" && settings.store.notifyOffline) return true;
    return false;
};

const formatStatus = (status: OnlineStatus): string =>
    status === "dnd" ? "in dnd" : status;

const getCurrentStatus = (userId: string): OnlineStatus =>
    PresenceStore.getState()?.statuses?.[userId] ?? PresenceStore.getStatus?.(userId, null, "offline") ?? "offline";

export const syncTargets = (currentTargets: ReadonlySet<string>) => {
    for (const userId of lastStatuses.keys()) {
        if (!currentTargets.has(userId)) lastStatuses.delete(userId);
    }
    for (const userId of currentTargets) {
        if (!lastStatuses.has(userId)) {
            lastStatuses.set(userId, getCurrentStatus(userId));
        }
    }
};

export const init = () => {
    lastStatuses.clear();
    syncTargets(targetSet);
};

export const deinit = () => {
    lastStatuses.clear();
};

export const handlePresenceUpdate = (userId: string) => {
    if (!targetSet.has(userId)) return;

    const newStatus = getCurrentStatus(userId);
    if (!lastStatuses.has(userId)) {
        lastStatuses.set(userId, newStatus);
        return;
    }

    const lastStatus = lastStatuses.get(userId) ?? "offline";
    if (lastStatus === newStatus) return;

    lastStatuses.set(userId, newStatus);

    const user = UserStore.getUser(userId);
    if (!user) return;

    if (shouldNotifyForTransition(lastStatus, newStatus)) {
        showNotification({
            title: "Stalker",
            body: `${user.username} is now ${formatStatus(newStatus)}`,
            color: NOTIFICATION_COLOR,
            icon: user.getAvatarURL(),
            onClick: () => {
                const channelId = ChannelStore.getDMFromUserId(user.id);
                if (channelId) NavigationRouter.transitionTo(`/channels/@me/${channelId}`);
            },
        });
    }

    logStalkerEvent({
        timestamp: new Date().toISOString(),
        userId: user.id,
        username: user.username,
        action: "status_change",
        details: `Status changed from ${lastStatus} to ${newStatus}.`
    });
};
