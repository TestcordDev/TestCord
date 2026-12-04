/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface ProviderStatus {
    detected: boolean;
    configured: boolean;
    connected: boolean;
    address?: string;
    name?: string;
    version?: string;
    detail?: string;
}
export interface Provider {
    code: number;
    id: string;
    name: string;
    icon: string;
    capabilities: { text: true; attachments: boolean; presence: boolean; };
    note?: string;
}
export const PROVIDERS: readonly Provider[] = [
    { code: 2, id: "simplex", name: "SimpleX", icon: "S", capabilities: { text: true, attachments: false, presence: false } },
    { code: 3, id: "cwtch", name: "Cwtch", icon: "C", capabilities: { text: true, attachments: false, presence: true } },
];
export function providerByCode(code: number): Provider | undefined {
    return PROVIDERS.find(p => p.code === code);
}
export function providerById(id: string): Provider | undefined {
    return PROVIDERS.find(p => p.id === id);
}
export const PROVIDER_LIMITS = [
    "Telegram Secret Chats are not exposed by an installed Telegram client. A usable integration would need a separate TDLib session with its own MTProto login, API id/hash, and encryption keys. Cloud chats and bot forwarding are not substitutes.",
    "Briar's headless peer exposes REST and WebSocket APIs, but is not installed or configured on this client. No ordinary GUI automation is substituted.",
];
