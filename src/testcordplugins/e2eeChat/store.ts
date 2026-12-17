/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

export interface Conversation {
    channelId: string;
    providerCode: number;
    providerConversationId: string;
    peerUserId: string;
    peerName: string;
    updatedAt: number;
    autoDeleteSeconds: number;
    hiddenBefore?: number;
    closed?: boolean;
}
export interface StoredMessage {
    id: string;
    content: string;
    timestamp: number;
    outgoing: boolean;
}
export interface PendingInvite {
    raw: string;
    channelId: string;
    target: string;
    scope: "dm" | "server";
    expiresAt: number;
    autoDeleteSeconds: number;
    messageId?: string;
    deleteAt?: number;
}
export interface Pairing {
    nonce: string;
    providerCode: number;
    conversationId: string;
    peerUserId: string;
    digest: string;
    proof?: string;
    invitation?: string;
    sentAt?: number;
    role: "initiator" | "recipient";
    channelId: string;
    autoDeleteSeconds: number;
}
interface State {
    conversations: Conversation[];
    invites: Record<string, PendingInvite>;
    pairings: Pairing[];
    accepted: Record<string, string>;
    receipts: Record<string, { peerUserId: string; code: number; digest: string; channelId: string; conversationId?: string; }>;
}
function empty(): State { return { conversations: [], invites: {}, pairings: [], accepted: {}, receipts: {} }; }
let owner = "";
let data = empty();
const cache = new Map<string, StoredMessage[]>();
let writes = Promise.resolve();
let generation = 0;

export async function loadStore(ownerId: string): Promise<void> {
    const ticket = ++generation;
    owner = ""; data = empty(); cache.clear();
    await writes.catch(() => {});
    if (ticket !== generation) return;
    const stored = await DataStore.get<State>(`e2eeChat-v2:${ownerId}`);
    if (ticket !== generation) return;
    owner = ownerId;
    data = stored?.conversations && stored?.invites && stored?.pairings && stored?.accepted && stored?.receipts ? stored : empty();
}
export function clearStore(): void { generation++; owner = ""; data = empty(); cache.clear(); }
export function state(): State { return data; }
export function saveStore(): Promise<void> {
    if (!owner) return Promise.reject(new Error("No private-chat account."));
    const key = `e2eeChat-v2:${owner}`;
    const snapshot = structuredClone(data);
    const next = writes.catch(() => {}).then(() => DataStore.set(key, snapshot));
    writes = next;
    return next;
}
export function allConversations(): Conversation[] { return data.conversations; }
export function conversationByChannel(id: string) { return data.conversations.find(c => c.channelId === id); }
export function conversationByProvider(code: number, id: string) { return data.conversations.find(c => c.providerCode === code && c.providerConversationId === id); }
export async function upsertConversation(next: Conversation): Promise<void> {
    const i = data.conversations.findIndex(c => c.channelId === next.channelId);
    if (i < 0) data.conversations.push(next); else data.conversations[i] = next;
    await saveStore();
}
export function messagesFor(id: string): StoredMessage[] { return cache.get(id) ?? []; }
export function replaceMessages(id: string, messages: StoredMessage[]): void {
    cache.set(id, messages.filter(m => typeof m.content === "string" && Number.isFinite(m.timestamp)).slice(-1000));
}
export function appendMessage(id: string, message: StoredMessage): void {
    const list = cache.get(id) ?? [];
    if (list.some(m => m.id === message.id)) return;
    const next = list.slice(-999);
    next.push(message);
    cache.set(id, next);
}
export async function clearHistory(id: string): Promise<void> {
    const conversation = conversationByChannel(id);
    if (!conversation) return;
    conversation.hiddenBefore = Date.now();
    cache.delete(id);
    await saveStore();
}
