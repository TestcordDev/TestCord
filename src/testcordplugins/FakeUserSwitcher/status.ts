/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Activity } from "@vencord/discord-types";

import type { SavedUser } from "./data";

export interface CustomStatus {
    text: string;
    emojiId: string;
    emojiName: string;
    createdAtMs?: string;
    expiresAtMs?: string;
}

let cachedStatus: CustomStatus | undefined;

export function getManualCustomStatus(manual?: Partial<SavedUser>): CustomStatus | undefined {
    if (!manual || !(manual.manualStatusText || manual.manualStatusEmojiId || manual.manualStatusEmojiName)) return undefined;
    const text = manual.manualStatusText ?? "";
    const emojiId = manual.manualStatusEmojiId || "0";
    const emojiName = manual.manualStatusEmojiName ?? "";
    if (cachedStatus?.text === text && cachedStatus.emojiId === emojiId && cachedStatus.emojiName === emojiName) return cachedStatus;
    return cachedStatus = {
        text,
        emojiId,
        emojiName,
        createdAtMs: String(Date.now()),
        expiresAtMs: "0",
    };
}

export function injectManualStatus(activities: Activity[], manual?: Partial<SavedUser>, realActivities = activities): Activity[] {
    const status = getManualCustomStatus(manual);
    if (!status) {
        if (activities === realActivities || activities.some(activity => activity.type === 4)) return activities;
        const realStatus = realActivities.find(activity => activity.type === 4);
        return realStatus ? [realStatus, ...activities] : activities;
    }
    return [{
        id: "fake-user-switcher-status", type: 4, name: "Custom Status", state: status.text || undefined, flags: 0 as Activity["flags"],
        emoji: status.emojiName || manual?.manualStatusEmojiId ? {
            id: manual?.manualStatusEmojiId ?? "", name: status.emojiName, animated: manual?.manualStatusEmojiAnimated ?? false,
        } : undefined,
    }, ...activities.filter(activity => activity.type !== 4)];
}
