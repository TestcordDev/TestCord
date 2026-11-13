/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { Channel } from "@vencord/discord-types";

import { isChannelCurrent, reloadChannel, sha256 } from "./utils";

let data: Record<string, string> = {};
const accessedChannels = new Set<string>();
let reloadingChannelId: string | null = null;

export async function initData() {
    const newData = await DataStore.get("passwordProtect");
    if (newData) {
        data = newData;
    }
}

export async function saveData() {
    await DataStore.set("passwordProtect", data);
}

export function isLocked(channelId?: string | null, guildId?: string | null) {
    if (channelId && accessedChannels.has(channelId)) return false;
    return isChannelProtected(channelId, guildId);
}

export function isChannelProtected(channelId?: string | null, guildId?: string | null) {
    return Boolean((channelId && isPasswordProtected(channelId)) || (guildId && isPasswordProtected(guildId)));
}

export function isPasswordProtected(channelId?: string | null) {
    return Boolean(channelId && data?.[channelId] !== undefined);
}

export function getPasswordHash(channelId: string) {
    return data?.[channelId];
}

export async function setPassword(channelId: string, password: string) {
    data![channelId] = await sha256(password);
    await saveData();
}

export async function removePassword(channelId: string) {
    delete data![channelId];
    accessedChannels.delete(channelId);
    await saveData();
}

export async function checkPassword(input: string, channelId: string) {
    return await sha256(input) === getPasswordHash(channelId);
}

export function accessChannel(channel: Channel) {
    accessedChannels.clear();
    accessedChannels.add(channel.id);
    if (isChannelCurrent(channel.id)) {
        reloadingChannelId = channel.id;
        void reloadChannel().finally(() => {
            if (reloadingChannelId === channel.id) {
                reloadingChannelId = null;
            }
        });
    }
}

export function handleChannelSelect(channelId?: string | null) {
    if (reloadingChannelId !== null && (channelId == null || channelId === reloadingChannelId)) {
        return;
    }
    if (!channelId) {
        accessedChannels.clear();
        return;
    }
    for (const id of accessedChannels) {
        if (id !== channelId) {
            accessedChannels.delete(id);
        }
    }
}

export function clearAccessedChannels() {
    reloadingChannelId = null;
    accessedChannels.clear();
}
