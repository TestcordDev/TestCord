/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface PlaybackGateState {
    attached: boolean;
    paused: boolean;
}

/** The background playback cache only needs its 1 Hz timer while detached, playing, and visible. */
export function shouldSyncPlayback(state: PlaybackGateState | undefined, hidden: boolean): boolean {
    return !!state && !state.attached && !state.paused && !hidden;
}
