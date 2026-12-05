/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PluginNative } from "@utils/types";
import { UserStore } from "@webpack/common";

import { ProviderStatus } from "./providers";

export interface BackendOptions {
    pythonPath: string;
    simplexBinary: string;
    simplexName: string;
    cwtchLibrary: string;
    torPath: string;
}
export interface PublicContact {
    conversationId: string;
    handle: string;
    name: string;
    connected: boolean;
}

const Native = VencordNative.pluginHelpers.E2EEPrivateChat as PluginNative<typeof import("./native")>;
const status = new Map<string, ProviderStatus>();
const contacts = new Map<string, PublicContact[]>();
const listeners = new Set<() => void>();
export let backendRevision = 0;
let generation = 0;
let bridgeKey = "";
function current(ticket: number, owner: string) { return ticket === generation && ownerId() === owner; }

export function notifyBackend() {
    backendRevision++;
    for (const listener of listeners) listener();
}
export function subscribeBackend(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
export function providerStatus(provider: string): ProviderStatus | undefined {
    return status.get(provider);
}
export function providerContacts(provider: string): PublicContact[] {
    return contacts.get(provider) ?? [];
}
function ownerId(): string {
    return UserStore.getCurrentUser()?.id ?? "";
}
function request(action: string, payload: Record<string, unknown> = {}) {
    return Native.call(action, { ...payload, ownerId: ownerId() });
}

export async function refreshContacts(provider: string): Promise<PublicContact[]> {
    const requestOwner = ownerId(), ticket = generation;
    const response = await request("contacts", { provider });
    if (!current(ticket, requestOwner)) return [];
    const list = Array.isArray(response.contacts) ? response.contacts as PublicContact[] : [];
    contacts.set(provider, list);
    notifyBackend();
    return list;
}

/** No provider process starts until the user explicitly connects an account. */
export async function startProvider(provider: string, options: BackendOptions): Promise<ProviderStatus> {
    const requestOwner = ownerId();
    const key = JSON.stringify([requestOwner, options.pythonPath, options.simplexBinary, options.cwtchLibrary, options.torPath]);
    if (bridgeKey !== key) {
        generation++; bridgeKey = key;
        status.clear(); contacts.clear(); notifyBackend();
    }
    const ticket = generation;
    const started = await Native.start({
        ownerId: requestOwner, pythonPath: options.pythonPath, simplexBinary: options.simplexBinary,
        cwtchLibrary: options.cwtchLibrary, torPath: options.torPath,
    });
    if (!current(ticket, requestOwner)) throw new Error("Account or provider session changed while starting.");
    if (!started?.ok) {
        const failure = { detected: false, configured: false, connected: false, detail: String(started?.error ?? "Provider process failed to start.") };
        status.set(provider, failure);
        notifyBackend();
        return failure;
    }
    const result = await request("connect", { provider, options: { name: options.simplexName } });
    if (!current(ticket, requestOwner)) throw new Error("Account or provider session changed while connecting.");
    const next = await request("status", { provider });
    if (!current(ticket, requestOwner)) throw new Error("Account or provider session changed while connecting.");
    const merged: ProviderStatus = { ...next, detected: true, configured: !!next?.connected, connected: !!next?.connected };
    status.set(provider, merged);
    if (!result?.connected && result?.detail) merged.detail = String(result.detail);
    if (!merged.connected) merged.configured = false;
    notifyBackend();
    if (merged.connected) void refreshContacts(provider);
    return merged;
}
export async function refreshProvider(provider: string): Promise<ProviderStatus> {
    const requestOwner = ownerId(), ticket = generation;
    const next = await request("status", { provider });
    if (!current(ticket, requestOwner)) throw new Error("Provider session changed while refreshing.");
    const merged: ProviderStatus = { ...next, detected: !!next?.detected, configured: !!next?.connected, connected: !!next?.connected };
    status.set(provider, merged);
    if (merged.connected) void refreshContacts(provider);
    notifyBackend();
    return merged;
}
export async function detectProvider(provider: string, options: BackendOptions): Promise<ProviderStatus> {
    const requestOwner = ownerId(), ticket = generation;
    const next = await Native.detect(provider, { simplexBinary: options.simplexBinary, cwtchLibrary: options.cwtchLibrary });
    if (!current(ticket, requestOwner)) return { detected: false, configured: false, connected: false };
    const merged = { ...status.get(provider), ...next } as ProviderStatus;
    status.set(provider, merged);
    notifyBackend();
    return merged;
}
export async function stopProvider(provider: string): Promise<void> {
    const requestOwner = ownerId(), ticket = generation;
    await request("disconnect", { provider });
    if (!current(ticket, requestOwner)) return;
    status.delete(provider);
    contacts.delete(provider);
    notifyBackend();
}
export function stopAll() {
    generation++; bridgeKey = "";
    status.clear();
    contacts.clear();
    notifyBackend();
    return Native.stop();
}

export function openPublicConversation(provider: string, address: string) {
    return request("open", { provider, address });
}
export function openLocalConversation(provider: string, conversationId: string) {
    return request("open", { provider, localId: conversationId });
}
export function sendProviderMessage(provider: string, conversationId: string, text: string) {
    return request("send", { provider, conversationId, text });
}
export function providerHistory(provider: string, conversationId: string, limit = 500) {
    return request("history", { provider, conversationId, limit });
}
export function pollProviders() {
    return request("poll_all");
}
export function providerAddress(provider: string) {
    return request("address", { provider });
}
export async function chooseProviderPath(kind: string) {
    return Native.choosePath(kind);
}
export function installedTelegramClients() {
    return Native.telegramClients();
}
