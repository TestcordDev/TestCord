/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { UserStore } from "@webpack/common";

import { openLocalConversation, pollProviders, providerContacts, providerHistory, providerStatus, sendProviderMessage, stopAll } from "./backend";
import { providerByCode, PROVIDERS } from "./providers";
import { allConversations, appendMessage, clearHistory, clearStore, conversationByChannel, conversationByProvider, loadStore, messagesFor, replaceMessages, saveStore, StoredMessage, upsertConversation } from "./store";

export interface ControllerSettings { invitationTtlMinutes: number; autoDeleteHours: number; localRetentionHours: number; defaultProvider: string; notifications: boolean; }
let settings: () => ControllerSettings;
let owner = "";
let epoch = 0;
const listeners = new Set<() => void>();
export function configureController(get: () => ControllerSettings) { settings = get; }
export function preferredProvider(): string { return settings?.().defaultProvider ?? "cwtch"; }
export function controllerSettings(): ControllerSettings { return settings(); }
export function subscribeUi(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function notifyUi() { for (const listener of listeners) listener(); }
export function isAccountCurrent(): boolean { return !!owner && UserStore.getCurrentUser()?.id === owner; }
export async function initStore() {
    const user = UserStore.getCurrentUser();
    const ticket = ++epoch;
    if (!user) return;
    owner = user.id;
    await loadStore(owner);
    if (ticket !== epoch || !isAccountCurrent()) return;
    notifyUi();
}
export function stopController() { epoch++; owner = ""; stopAll(); clearStore(); notifyUi(); }
export function listConversations() { return isAccountCurrent() ? allConversations().filter(c => !c.closed) : []; }
export function history(id: string): StoredMessage[] { return isAccountCurrent() ? messagesFor(id) : []; }
export async function showConversation(id: string) {
    if (!isAccountCurrent() || !conversationByChannel(id)) throw new Error("This private conversation belongs to another account.");
    const view = await import("./ChatView");
    view.showChat(id);
    await refreshHistory(id);
}
export async function openContact(code: number, cid: string, name: string, peerUserId = "", autoDeleteSeconds = Math.round(settings().localRetentionHours * 3600)): Promise<void> {
    if (!isAccountCurrent()) throw new Error("Sign into your private-chat account first.");
    const provider = providerByCode(code);
    if (!provider || !providerStatus(provider.id)?.connected) throw new Error("Connect this provider first.");
    const ticket = epoch;
    const result = await openLocalConversation(provider.id, cid);
    if (ticket !== epoch || !isAccountCurrent()) throw new Error("Account changed while opening the contact.");
    if (result.error || result.conversationId !== cid) throw new Error("This provider contact is unavailable.");
    const existing = conversationByProvider(code, cid);
    const user = peerUserId ? UserStore.getUser(peerUserId) : undefined;
    const conversation = existing ?? {
        channelId: `e2ee-${code}-${cid}`, providerCode: code, providerConversationId: cid,
        peerUserId, peerName: user?.globalName || user?.username || name, updatedAt: Date.now(), autoDeleteSeconds,
    };
    conversation.closed = false;
    await upsertConversation(conversation);
    if (ticket !== epoch || !isAccountCurrent()) return;
    notifyUi();
    await showConversation(conversation.channelId);
}
export async function refreshHistory(id: string, limit = 200): Promise<void> {
    if (!isAccountCurrent()) return;
    const convo = conversationByChannel(id);
    const ticket = epoch;
    const provider = convo && providerByCode(convo.providerCode);
    if (!convo || !provider || !providerStatus(provider.id)?.connected) return;
    const response = await providerHistory(provider.id, convo.providerConversationId, limit);
    if (ticket !== epoch || !isAccountCurrent()) return;
    if (response.error) throw new Error("Provider history is unavailable. Reconnect and try again.");
    const cutoff = Math.max(convo.hiddenBefore ?? 0, convo.autoDeleteSeconds ? Date.now() - convo.autoDeleteSeconds * 1000 : 0);
    const rows = Array.isArray(response.messages) ? response.messages : [];
    const messages: StoredMessage[] = [];
    for (const value of rows) {
        if (!value || typeof value !== "object") continue;
        const row = value as Record<string, unknown>;
        if (typeof row.text !== "string" || row.text.startsWith("e2e-control:")) continue;
        const time = typeof row.timestamp === "number" ? row.timestamp : Date.parse(String(row.timestamp));
        if (!Number.isFinite(time) || time <= cutoff) continue;
        messages.push({ id: String(row.id), content: row.text, timestamp: time, outgoing: row.outgoing === true });
    }
    replaceMessages(id, messages);
    notifyUi();
}
export async function sendFromComposer(id: string, text: string): Promise<void> {
    if (!isAccountCurrent()) throw new Error("This private-chat account is no longer active.");
    const convo = conversationByChannel(id);
    const provider = convo && providerByCode(convo.providerCode);
    if (!convo || !provider || !providerStatus(provider.id)?.connected) throw new Error("Connect this messaging provider first.");
    if (!text.trim() || new TextEncoder().encode(text).length > 10_000) throw new Error("Messages must contain 1 to 10000 UTF-8 bytes.");
    const ticket = epoch;
    const response = await sendProviderMessage(provider.id, convo.providerConversationId, text);
    if (ticket !== epoch || !isAccountCurrent()) throw new Error("Account changed while sending. Check provider history before retrying.");
    if (!response.ok) throw new Error("Send was not confirmed. Your draft is kept; check history before retrying.");
    appendMessage(id, { id: String(response.messageId), content: text, timestamp: Date.now(), outgoing: true });
    notifyUi();
}
export async function closeAndForget(id: string) {
    const convo = conversationByChannel(id);
    if (!convo || !isAccountCurrent()) return;
    convo.closed = true;
    await saveStore();
    notifyUi();
}
export async function clearLocalHistory(id: string) { if (isAccountCurrent()) { await clearHistory(id); notifyUi(); } }
export function purgeExpired() {
    if (!isAccountCurrent()) return;
    let changed = false;
    for (const convo of allConversations()) {
        const cutoff = Math.max(convo.hiddenBefore ?? 0, convo.autoDeleteSeconds ? Date.now() - convo.autoDeleteSeconds * 1000 : 0);
        const messages = messagesFor(convo.channelId);
        if (!messages.some(m => m.timestamp <= cutoff)) continue;
        replaceMessages(convo.channelId, messages.filter(m => m.timestamp > cutoff));
        changed = true;
    }
    if (changed) notifyUi();
}
export async function pump(): Promise<void> {
    if (!isAccountCurrent()) return;
    const ticket = epoch;
    const result = await pollProviders();
    if (ticket !== epoch || !isAccountCurrent()) return;
    const entries = result.messages as Record<string, { messages?: { conversationId: string; providerMessageId: string; text: string; timestamp: string; }[]; }> | undefined;
    if (!entries) return;
    const { handleControl } = await import("./invitations");
    let received = false;
    for (const provider of PROVIDERS) {
        for (const item of entries[provider.id]?.messages ?? []) {
            if (ticket !== epoch || !isAccountCurrent()) return;
            if (item.text.startsWith("e2e-control:")) { await handleControl(provider.code, item.conversationId, item.text); received = true; continue; }
            const convo = conversationByProvider(provider.code, item.conversationId);
            if (!convo) continue;
            const timestamp = Date.parse(item.timestamp);
            if (!Number.isFinite(timestamp) || timestamp <= (convo.hiddenBefore ?? 0)) continue;
            if (convo.autoDeleteSeconds && Date.now() - timestamp >= convo.autoDeleteSeconds * 1000) continue;
            appendMessage(convo.channelId, { id: item.providerMessageId, content: item.text, timestamp, outgoing: false });
            received = true;
            if (settings().notifications) showNotification({ title: `${provider.name}: private message`, body: "Open your private chat to read it.", onClick: () => { void showConversation(convo.channelId); } });
        }
    }
    if (received) notifyUi();
}
export function contactName(code: number, cid: string): string {
    const provider = providerByCode(code);
    return providerContacts(provider?.id ?? "").find(c => c.conversationId === cid)?.name ?? "Private contact";
}
