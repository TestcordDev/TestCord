/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

interface PendingListeners {
    load: EventListener;
    error: EventListener;
}

const pending = new Map<EventTarget, PendingListeners>();

export function addStylesheetLoadListener(target: EventTarget, listener: EventListener) {
    if (pending.has(target)) return;

    const onLoad: EventListener = event => {
        removeStylesheetLoadListener(target);
        listener(event);
    };
    const onError: EventListener = () => removeStylesheetLoadListener(target);
    pending.set(target, { load: onLoad, error: onError });
    target.addEventListener("load", onLoad, { once: true });
    target.addEventListener("error", onError, { once: true });
}

export function removeStylesheetLoadListener(target: EventTarget) {
    const listeners = pending.get(target);
    if (!listeners) return;

    pending.delete(target);
    target.removeEventListener("load", listeners.load);
    target.removeEventListener("error", listeners.error);
}

export function clearStylesheetLoadListeners() {
    for (const [target, listeners] of pending) {
        target.removeEventListener("load", listeners.load);
        target.removeEventListener("error", listeners.error);
    }
    pending.clear();
}
