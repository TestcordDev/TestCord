/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface VisitState {
    activeChannelId: string | null;
    sequence: number;
    confirmed: boolean;
}

export function createVisitState(): VisitState {
    return { activeChannelId: null, sequence: 0, confirmed: false };
}

export function resetVisit(state: VisitState): void {
    state.activeChannelId = null;
    state.sequence++;
    state.confirmed = false;
}

export function selectChannel(state: VisitState, channelId?: string | null): void {
    const nextChannelId = typeof channelId === "string" ? channelId : null;
    if (nextChannelId === state.activeChannelId) return;
    state.activeChannelId = nextChannelId;
    state.sequence++;
    state.confirmed = false;
}

export function ensureActiveChannel(state: VisitState, channelId: string): void {
    if (state.activeChannelId === channelId) return;
    state.activeChannelId = channelId;
    state.sequence++;
    state.confirmed = false;
}

export function confirmCurrentVisit(state: VisitState, channelId: string, sequence: number): boolean {
    if (state.activeChannelId !== channelId || state.sequence !== sequence) return false;
    state.confirmed = true;
    return true;
}
