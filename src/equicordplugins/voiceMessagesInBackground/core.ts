/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import * as Common from "@webpack/common";
import { ChannelRouter, ChannelStore, useEffect, UserStore, useState } from "@webpack/common";

export const logger = new Logger("AudioInBackground");

export interface LiveState {
    position: number;
    duration: number;
    paused: boolean;
    speed: number;
    volume: number;
    muted: boolean;
}

export const EMPTY_STATE: LiveState = { position: 0, duration: 0, paused: true, speed: 1, volume: 1, muted: false };

/** Everything the mini player needs. `read()` MUST be free of side effects (it's called while rendering). */
export interface PlaybackSource {
    readonly kind: "voice" | "media";
    readonly key: string;
    readonly title: string;
    readonly channelId?: string;
    readonly messageId?: string;
    readonly canVolume: boolean;
    isVisible(selectedChannelId: string | undefined): boolean;
    read(): LiveState;
    toggle(): void;
    seek(position: number): void;
    setSpeed(speed: number): void;
    setVolume(volume: number): void;
    toggleMute(): void;
    stop(): void;
}

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function nextSpeed(speed: number) {
    return SPEEDS.find(s => s > speed + 0.001) ?? SPEEDS[0];
}

let current: PlaybackSource | undefined;
const listeners = new Set<() => void>();

export const getCurrent = () => current;

export function emit() {
    for (const listener of [...listeners]) {
        try { listener(); } catch (e) { logger.error("listener failed", e); }
    }
}

export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

/** Make `next` the only active source. The previous one (if any) is stopped. */
export function claim(next: PlaybackSource) {
    const prev = current;
    current = next;
    if (prev && prev !== next) {
        try { prev.stop(); } catch (e) { logger.error("failed to stop previous source", e); }
    }
    emit();
}

export function release(source: PlaybackSource) {
    if (current !== source) return;
    current = undefined;
    emit();
}

export function useCurrentSource() {
    const [, bump] = useState(0);
    useEffect(() => subscribe(() => bump(v => (v + 1) % 1_000_000)), []);
    return current;
}

export function channelLabel(channelId?: string): string {
    if (!channelId) return "Unknown chat";
    const channel: any = ChannelStore.getChannel(channelId);
    if (!channel) return "Unknown chat";
    if (channel.name) return channel.name;
    const recipient = channel.recipients?.[0] && UserStore.getUser(channel.recipients[0]);
    return recipient?.globalName || recipient?.username || "Direct message";
}

export function openOrigin(source: PlaybackSource) {
    const { channelId, messageId } = source;
    if (!channelId) return;
    try {
        const router = (Common as any).NavigationRouter;
        const guildId = (ChannelStore.getChannel(channelId) as any)?.guild_id ?? "@me";
        if (messageId && router?.transitionTo) router.transitionTo(`/channels/${guildId}/${channelId}/${messageId}`);
        else ChannelRouter.transitionToChannel(channelId);
    } catch (e) {
        logger.error("failed to open origin", e);
    }
}
