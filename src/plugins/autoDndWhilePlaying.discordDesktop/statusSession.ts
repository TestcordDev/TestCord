/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface StatusSession {
    saved: string | null;
    applied: string | null;
    active: boolean;
}

/** A manual change during an automatic session always wins. */
export function transitionStatus(state: StatusSession, current: string, active: boolean, wanted: string) {
    const next = { ...state };
    if (state.active && state.applied !== null && current !== state.applied) {
        next.saved = null;
        next.applied = null;
    }
    if (active) {
        if (!state.active && current !== "invisible" && current !== wanted) {
            next.saved = current;
            next.applied = wanted;
        }
        next.active = true;
        return { state: next, status: !state.active && next.applied !== null ? wanted : null };
    }
    return {
        state: { saved: null, applied: null, active: false },
        status: next.saved !== null && current === next.applied ? next.saved : null
    };
}
