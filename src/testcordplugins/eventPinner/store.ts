/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { React } from "@webpack/common";

import { getMaxLogEntries } from "./settings";
import type { LogEntry, PersistedState, PinnedEvent } from "./types";

const logger = new Logger("EventPinner");
const KEY = "EventPinner_state_v1";

let state: PersistedState = { v: 1, pins: [], log: [] };
let ready = false;
let dirty = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit() {
    for (const l of [...listeners]) {
        try { l(); } catch (e) { logger.error("listener failed", e); }
    }
}

async function persist() {
    try {
        await DataStore.set(KEY, state);
    } catch (e) {
        logger.error("Failed to save state", e);
    }
}

function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        void persist();
    }, 250);
}

/** Every mutation creates a new state object so React detects the change. */
function commit(patch: Partial<PersistedState>) {
    dirty = true;
    state = { ...state, ...patch };
    emit();
    scheduleSave();
}

export async function loadState() {
    try {
        const saved = await DataStore.get<PersistedState>(KEY);
        if (saved && saved.v === 1 && Array.isArray(saved.pins) && Array.isArray(saved.log)) {
            if (dirty) {
                // State changed before loading finished, so merge carefully
                state = {
                    v: 1,
                    pins: [...state.pins, ...saved.pins.filter(s => !state.pins.some(p => p.uid === s.uid))],
                    log: [...state.log, ...saved.log].slice(0, getMaxLogEntries()),
                };
            } else {
                state = { v: 1, pins: saved.pins, log: saved.log.slice(0, getMaxLogEntries()) };
            }
        }
    } catch (e) {
        logger.error("Failed to load state", e);
    }
    ready = true;
    emit();
}

export async function flushState() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    if (dirty) await persist();
}

export const isReady = () => ready;
export const getState = () => state;
export const findPin = (uid: string) => state.pins.find(p => p.uid === uid);
export const findPinByEventId = (eventId: string) => state.pins.find(p => p.eventId === eventId);

export function addPin(pin: PinnedEvent) {
    commit({ pins: [...state.pins, pin] });
}

export function updatePin(uid: string, patch: Partial<PinnedEvent> | ((p: PinnedEvent) => Partial<PinnedEvent>)) {
    commit({
        pins: state.pins.map(p => p.uid === uid ? { ...p, ...(typeof patch === "function" ? patch(p) : patch) } : p),
    });
}

export function removePin(uid: string) {
    commit({ pins: state.pins.filter(p => p.uid !== uid) });
}

export function addLog(entry: LogEntry) {
    commit({ log: [entry, ...state.log].slice(0, getMaxLogEntries()) });
}

export function clearLog(guildId?: string) {
    commit({ log: guildId ? state.log.filter(e => e.guildId !== guildId) : [] });
}

export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** React hook that re-renders the component on any state change. */
export function useEventPinnerState() {
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    React.useEffect(() => {
        const off = subscribe(force);
        force();
        return off;
    }, []);
    return state;
}
