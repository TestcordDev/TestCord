/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

import { hashPassword, verifyPassword } from "./utils";

let data: Record<string, string> = {};
const accessedChannels = new Set<string>();
const listeners = new Set<() => void>();
let selectedChannel: string | undefined;
let loaded = false;
let loading: Promise<void> | undefined;
let loadError = "";
let writes = Promise.resolve();

function changed() { listeners.forEach(fn => fn()); }
export function subscribeLocks(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
export function getLoadError() { return loadError; }
export function isDataLoaded() { return loaded; }

export function initData() {
    if (loaded) return Promise.resolve();
    if (loading) return loading;
    loading = (async () => {
        try {
            const stored = await DataStore.get<unknown>("passwordProtect");
            if (stored != null && (typeof stored !== "object" || Array.isArray(stored) || Object.values(stored).some(value => typeof value !== "string"))) {
                throw new Error("Saved locks are invalid. They have not been changed.");
            }
            data = stored == null ? {} : stored as Record<string, string>;
            loaded = true;
            loadError = "";
        } catch {
            loadError = "Unable to read saved locks. No passwords have been reset. Retry loading or disable PasswordProtect to recover access.";
        } finally {
            loading = undefined;
            changed();
        }
    })();
    return loading;
}

function editData(edit: (next: Record<string, string>) => Promise<void> | void) {
    const write = writes.catch(() => {}).then(async () => {
        await initData();
        if (!loaded) throw new Error(loadError);
        const next = { ...data };
        await edit(next);
        await DataStore.set("passwordProtect", next);
        data = next;
        changed();
    });
    writes = write;
    return write;
}

export function isLocked(channelId: string) {
    return !loaded || (isPasswordProtected(channelId) && !accessedChannels.has(channelId));
}
export function isPasswordProtected(channelId: string) { return Object.hasOwn(data, channelId); }
export function getPasswordHash(channelId: string) { return data[channelId]; }

export function setPassword(channelId: string, password: string) {
    return editData(async next => {
        if (!channelId || !password || password.length > 1024) throw new Error("Enter a password of 1 to 1024 characters.");
        if (Object.hasOwn(next, channelId)) throw new Error("This chat already has a password. Remove protection with the current password first.");
        next[channelId] = await hashPassword(password);
        accessedChannels.delete(channelId);
    });
}

export function removePassword(channelId: string, password: string) {
    return editData(async next => {
        if (!await verifyPassword(password, next[channelId])) throw new Error("Incorrect password.");
        delete next[channelId];
        accessedChannels.delete(channelId);
    });
}

export async function checkPassword(input: string, channelId: string) {
    await initData();
    return loaded && await verifyPassword(input, getPasswordHash(channelId));
}

export async function unlockChannel(channelId: string, password: string) {
    await initData();
    const selectedAtStart = selectedChannel;
    const hash = getPasswordHash(channelId);
    if (!await checkPassword(password, channelId) || getPasswordHash(channelId) !== hash || selectedAtStart !== selectedChannel) return false;
    accessedChannels.add(channelId);
    changed();
    return true;
}

export function lockChannel(channelId: string) {
    accessedChannels.delete(channelId);
    changed();
}

export function selectChannel(channelId: string | undefined, relockOnLeave: boolean) {
    if (selectedChannel === channelId) return;
    if (relockOnLeave && selectedChannel) accessedChannels.delete(selectedChannel);
    selectedChannel = channelId;
    changed();
}

export function clearAccess() {
    accessedChannels.clear();
    selectedChannel = undefined;
    changed();
}
