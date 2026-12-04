/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SelectedChannelStore } from "@webpack/common";

import { isLocked, isPasswordProtected, lockChannel, subscribeLocks } from "./data";
import { isIdleLockEnabled, settings } from "./settings";

const EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
let timer: ReturnType<typeof setTimeout> | undefined;
let active = false;
let unsubscribe: (() => void) | undefined;

export function resetIdleTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!active) return;
    const channelId = SelectedChannelStore.getChannelId();
    const seconds = settings.store.idleSeconds;
    if (!channelId || !isPasswordProtected(channelId) || isLocked(channelId) || !isIdleLockEnabled(channelId) || !Number.isFinite(seconds) || seconds < 5 || seconds > 86400) return;
    timer = setTimeout(() => {
        timer = undefined;
        if (active && SelectedChannelStore.getChannelId() === channelId) lockChannel(channelId);
    }, seconds * 1000);
}

export function startIdleWatcher() {
    if (active) return;
    active = true;
    EVENTS.forEach(event => document.addEventListener(event, resetIdleTimer, { passive: true }));
    unsubscribe = subscribeLocks(resetIdleTimer);
    resetIdleTimer();
}

export function stopIdleWatcher() {
    active = false;
    EVENTS.forEach(event => document.removeEventListener(event, resetIdleTimer));
    unsubscribe?.();
    unsubscribe = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
}
