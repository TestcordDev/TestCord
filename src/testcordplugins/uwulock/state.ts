/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface LogEntry { t: number; ok: boolean; user: string; channel: string; msg: string }

const listeners = new Set<() => void>();

/** armed = whether the plugin is actively running in THIS client (after startup confirmation) */
export const state = { armed: false, epoch: 0 };
export const logEntries: LogEntry[] = [];
const disarmCallbacks = new Set<() => void>();

export function emit() { listeners.forEach(l => l()); }
export function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
export function onDisarm(cb: () => void) { disarmCallbacks.add(cb); return () => { disarmCallbacks.delete(cb); }; }
export function setArmed(v: boolean) {
    if (state.armed === v) return;
    state.armed = v;
    if (!v) {
        state.epoch++;
        disarmCallbacks.forEach(cb => cb());
    }
    emit();
}
export function addLog(e: Omit<LogEntry, "t">) {
    logEntries.unshift({ t: Date.now(), ...e });
    if (logEntries.length > 25) logEntries.length = 25;
    emit();
}
