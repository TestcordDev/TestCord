/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SYM_LAZY_CACHED } from "@utils/lazy";
import type { Activity } from "@vencord/discord-types";
import { ActivityFlags, ActivityStatusDisplayType, ActivityType } from "@vencord/discord-types/enums";
import { FluxDispatcher } from "@webpack/common";

import { LocalAudioStore } from "./LocalAudioStore";

const SOCKET_ID = "LocalMusicControls";
const MAX_FIELD_LEN = 128;

let running = false;
let lastKey: string | null = null;

function sanitizeField(value: string | undefined): string | undefined {
    const cleaned = (value ?? "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    if (cleaned.length < 2) return undefined;
    return cleaned.length <= MAX_FIELD_LEN ? cleaned : `${cleaned.slice(0, MAX_FIELD_LEN - 1).trimEnd()}…`;
}

function clearActivity() {
    if (lastKey === null) return;
    lastKey = null;
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: SOCKET_ID,
        activity: null,
    });
}

function syncPresence() {
    if (!running) return;

    const store = LocalAudioStore[SYM_LAZY_CACHED];
    if (!store || !store.isPlaying || store.isStopped || !store.track) {
        clearActivity();
        return;
    }

    const { track } = store;
    const details = sanitizeField(track.name) ?? sanitizeField(track.file) ?? "Local Track";
    const state = sanitizeField(track.artist);
    const key = `${track.file}\u0000${details}\u0000${state ?? ""}\u0000${track.duration}\u0000${store.seekRevision}`;

    if (key === lastKey) return;
    lastKey = key;

    const now = Date.now();
    const posMs = store.position;
    const timestamps = track.duration > 0
        ? {
            start: Math.round(now - posMs),
            end: Math.round(now + Math.max(0, track.duration - posMs)),
        }
        : { start: Math.round(now - posMs) };

    const activity: Activity = {
        name: "Local Music",
        type: ActivityType.LISTENING,
        status_display_type: ActivityStatusDisplayType.DETAILS,
        details,
        ...(state ? { state } : {}),
        timestamps,
        flags: ActivityFlags.INSTANCE,
    };

    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        socketId: SOCKET_ID,
        activity,
    });
}

export function startLocalPresence() {
    if (running) {
        syncPresence();
        return;
    }

    running = true;
    lastKey = null;
    LocalAudioStore.addChangeListener(syncPresence);
    syncPresence();
}

export function stopLocalPresence() {
    if (!running) return;

    running = false;
    LocalAudioStore[SYM_LAZY_CACHED]?.removeChangeListener(syncPresence);
    clearActivity();
}
