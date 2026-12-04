/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

export type DeliveryMode = "auto" | "disabled" | "toast" | "desktop";
export interface StatusHistoryEntry {
    timestamp: number;
    userId: string;
    username: string;
    from: string;
    to: string;
    body: string;
    delivery: string;
}
const listeners = new Set<() => void>();
let accountId: string | undefined;
let generation = 0;
let ready = false;
let history: StatusHistoryEntry[] = [];
let watched: string[] = [];
export const getStatusTargets = () => watched;
export function saveStatusTargets(targets: string[]) {
    if (!ready || !accountId) return;
    watched = [...new Set(targets.filter(id => /^\d+$/.test(id)))];
    const key = `Stalker_targets:${accountId}`;
    const snapshot = [...watched];
    const write = writes.then(() => DataStore.set(key, snapshot));
    writes = write.catch(error => console.error("Failed to save Stalker targets:", error));
    changed();
}
let writes: Promise<void> = Promise.resolve();
export const flushStatusHistory = () => writes;
export const getStatusHistory = () => history;
export const getHistoryAccount = () => accountId;
export const historyReady = () => ready;
export const subscribeHistory = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const changed = () => listeners.forEach(listener => listener());
export async function bindStatusHistory(account?: string) {
    const token = ++generation;
    accountId = account;
    history = [];
    watched = [];
    ready = false;
    changed();
    if (!account) return;
    await writes;
    if (token !== generation) return;
    const [saved, targets] = await Promise.all([
        DataStore.get<StatusHistoryEntry[]>(`Stalker_status:${account}`),
        DataStore.get<string[]>(`Stalker_targets:${account}`)
    ]);
    if (token !== generation) return;
    if (saved && !Array.isArray(saved)) throw new Error("Invalid status history. Stored data has not been overwritten.");
    history = (saved ?? []).filter(row => Number.isFinite(row.timestamp) && typeof row.userId === "string").slice(0, 5000);
    watched = Array.isArray(targets) ? targets.filter(id => typeof id === "string" && /^\d+$/.test(id)) : [];
    ready = true;
    changed();
}
function persist() {
    if (!ready || !accountId) return Promise.resolve();
    const key = `Stalker_status:${accountId}`;
    const snapshot = structuredClone(history);
    const write = writes.then(() => DataStore.set(key, snapshot));
    writes = write.catch(error => console.error("Failed to save Stalker status history:", error));
    return write;
}
export function recordStatus(entry: StatusHistoryEntry, limit: number) {
    if (!ready) return;
    history.unshift(entry);
    history.length = Math.min(history.length, Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.floor(limit))) : 500);
    changed();
    void persist().catch(() => undefined);
}
export async function clearStatusHistory() {
    history = [];
    await persist();
    changed();
}
export function formatStatusTemplate(template: string, username: string, from: string, to: string) {
    const replacements: Record<string, string> = { user: username, statusOld: from, status: to };
    return template.replace(/\$(statusOld|status|user)\b/g, (_, key: string) => replacements[key]);
}
export function statusDelivery(mode: DeliveryMode, legacyEnabled: boolean, muteOnDND: boolean, ownStatus: string) {
    if (muteOnDND && ownStatus === "dnd") return "muted-dnd";
    return mode === "auto" && !legacyEnabled ? "disabled" : mode;
}
