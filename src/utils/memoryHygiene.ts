/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { clearFnSourceCache, find } from "@webpack";
import { FluxDispatcher, SelectedChannelStore } from "@webpack/common";

interface ChannelMessagesCache {
    forEach(cb: (messages: unknown, channelId: string) => void): void;
    clearCache(channelId: string): void;
}

interface DiscordProcessUtils {
    purgeMemory?: () => void;
    getHeapStats?: () => { usedHeapSize?: number; totalPhysicalSize?: number; };
    getBlinkMemoryInfo?: () => { allocated?: number; total?: number; };
    getPartitionAllocatorStats?: () => { pa_malloc_kb?: number; pa_blink_buffer_kb?: number; };
}

interface HygieneCallbacks {
    getLastUserInputTs: () => number;
    isUserInteracting: () => boolean;
}

const HYGIENE_CHECK_INTERVAL_MS = 30_000;
const VISIBLE_IDLE_THRESHOLD_MS = 15_000;
const HIDDEN_IDLE_THRESHOLD_MS = 8_000;
const HYGIENE_COOLDOWN_MS = 60_000;
const MAX_RECENT_CHANNELS_KEPT = 4;
const MIN_CHANNELS_TO_TRIM = 8;

let active = false;
let checkTimer: ReturnType<typeof setInterval> | null = null;
let postBootTimer: ReturnType<typeof setTimeout> | null = null;
let purgeFollowupTimer: ReturnType<typeof setTimeout> | null = null;
let consolidationDoneListener: (() => void) | null = null;
let channelSelectHandler: (() => void) | null = null;
let lastHygieneTs = 0;
let lastChannelSelectTs = 0;
let cachedChannelMessagesMod: ChannelMessagesCache | null | undefined;
const recentChannels: string[] = [];

function getProcessUtils(): DiscordProcessUtils | undefined {
    return (window as unknown as { DiscordNative?: { processUtils?: DiscordProcessUtils; }; }).DiscordNative?.processUtils;
}

function getChannelMessagesMod(): ChannelMessagesCache | null {
    if (cachedChannelMessagesMod !== undefined) return cachedChannelMessagesMod;
    try {
        const mod = find(
            m => m && typeof m.getOrCreate === "function" && typeof m.commit === "function" && typeof m.clearCache === "function" && typeof m.forEach === "function"
        ) as ChannelMessagesCache | undefined;
        cachedChannelMessagesMod = mod ?? null;
    } catch {
        cachedChannelMessagesMod = null;
    }
    return cachedChannelMessagesMod;
}

function recordActiveChannel() {
    try {
        lastChannelSelectTs = performance.now();
        const id = SelectedChannelStore?.getChannelId?.();
        if (!id) return;
        const idx = recentChannels.indexOf(id);
        if (idx !== -1) recentChannels.splice(idx, 1);
        recentChannels.push(id);
        while (recentChannels.length > MAX_RECENT_CHANNELS_KEPT) {
            recentChannels.shift();
        }
    } catch { }
}

function trimInactiveChannelMessages(activeChannelId: string | null): number {
    const cacheMod = getChannelMessagesMod();
    if (!cacheMod) return 0;

    const keep = new Set<string>(recentChannels);
    if (activeChannelId) keep.add(activeChannelId);

    const allIds: string[] = [];
    try {
        cacheMod.forEach((_cm, cid) => {
            if (cid) allIds.push(cid);
        });
    } catch {
        return 0;
    }

    if (allIds.length <= MIN_CHANNELS_TO_TRIM) return 0;

    let cleared = 0;
    for (let i = 0; i < allIds.length; i++) {
        const cid = allIds[i];
        if (keep.has(cid)) continue;
        try {
            cacheMod.clearCache(cid);
            cleared++;
        } catch { }
    }
    return cleared;
}

function shouldRunHygienePass(): boolean {
    const pu = getProcessUtils();
    if (!pu) return true;

    try {
        const hs = pu.getHeapStats?.();
        if (hs) {
            const usedMB = (hs.usedHeapSize ?? 0) / 1024;
            const totalMB = (hs.totalPhysicalSize ?? 0) / 1024;
            if (usedMB > 225 || totalMB - usedMB > 50) return true;
        }
        const pa = pu.getPartitionAllocatorStats?.();
        if (pa) {
            const paMB = ((pa.pa_malloc_kb ?? 0) + (pa.pa_blink_buffer_kb ?? 0)) / 1024;
            if (paMB > 235) return true;
        }
        const bl = pu.getBlinkMemoryInfo?.();
        if (bl) {
            const allocMB = (bl.allocated ?? 0) / 1024;
            const totalMB = (bl.total ?? 0) / 1024;
            if (totalMB - allocMB > 60) return true;
        }
    } catch { }

    const cacheMod = getChannelMessagesMod();
    if (cacheMod) {
        let count = 0;
        try {
            cacheMod.forEach(() => { count++; });
        } catch { }
        if (count > 12) return true;
    }

    return false;
}

function runHygienePass(trimChannels: boolean, isQuiet: () => boolean) {
    lastHygieneTs = performance.now();

    try { clearFnSourceCache(); } catch { }

    let activeChannelId: string | null = null;
    try {
        activeChannelId = SelectedChannelStore?.getChannelId?.() ?? null;
    } catch { }

    if (trimChannels) {
        trimInactiveChannelMessages(activeChannelId);
    }

    try {
        window.dispatchEvent(new CustomEvent("vc-memory-hygiene", { detail: { activeChannelId } }));
    } catch { }

    try {
        if (!IS_WEB && !IS_EXTENSION && !IS_USERSCRIPT) {
            VencordNative?.native?.clearResourceCache?.();
        }
    } catch { }

    if (purgeFollowupTimer !== null) clearTimeout(purgeFollowupTimer);
    const runPurge = () => {
        purgeFollowupTimer = null;
        if (!active) return;
        if (!isQuiet()) {
            purgeFollowupTimer = setTimeout(runPurge, 5_000);
            return;
        }
        try {
            getProcessUtils()?.purgeMemory?.();
        } catch { }
    };
    purgeFollowupTimer = setTimeout(runPurge, 150);
}

export function startMemoryHygiene({ getLastUserInputTs, isUserInteracting }: HygieneCallbacks) {
    if (active) return;
    active = true;
    cachedChannelMessagesMod = undefined;
    recentChannels.length = 0;

    recordActiveChannel();
    channelSelectHandler = recordActiveChannel;
    try {
        FluxDispatcher?.subscribe?.("CHANNEL_SELECT", channelSelectHandler);
    } catch { }

    const isQuiet = (requiredIdle: number) => {
        const lastActivity = Math.max(getLastUserInputTs(), lastChannelSelectTs);
        return !isUserInteracting() && (lastActivity === 0 || performance.now() - lastActivity >= requiredIdle);
    };
    const schedulePostBootClean = (delayMs: number) => {
        if (!active) return;
        if (postBootTimer !== null) clearTimeout(postBootTimer);
        postBootTimer = setTimeout(() => {
            postBootTimer = null;
            if (!active) return;
            if (!isQuiet(4_000)) {
                schedulePostBootClean(5_000);
                return;
            }
            runHygienePass(false, () => isQuiet(4_000));
        }, delayMs);
    };

    // Reclaim startup CSS consolidation fetch responses and detached stylesheet MemoryCache entries
    // once boot settles and user is quiet.
    consolidationDoneListener = () => schedulePostBootClean(6_000);
    window.addEventListener("vc-css-consolidation-done", consolidationDoneListener, { once: true });
    schedulePostBootClean(22_000);

    checkTimer = setInterval(() => {
        if (!active) return;
        if (isUserInteracting()) return;

        const now = performance.now();
        if (lastHygieneTs > 0 && now - lastHygieneTs < HYGIENE_COOLDOWN_MS) return;

        const requiredIdle = document.hidden ? HIDDEN_IDLE_THRESHOLD_MS : VISIBLE_IDLE_THRESHOLD_MS;
        if (!isQuiet(requiredIdle)) return;

        if (!shouldRunHygienePass()) return;
        runHygienePass(true, () => isQuiet(document.hidden ? HIDDEN_IDLE_THRESHOLD_MS : VISIBLE_IDLE_THRESHOLD_MS));
    }, HYGIENE_CHECK_INTERVAL_MS);
}

export function stopMemoryHygiene() {
    active = false;
    if (checkTimer !== null) {
        clearInterval(checkTimer);
        checkTimer = null;
    }
    if (postBootTimer !== null) {
        clearTimeout(postBootTimer);
        postBootTimer = null;
    }
    if (purgeFollowupTimer !== null) {
        clearTimeout(purgeFollowupTimer);
        purgeFollowupTimer = null;
    }
    if (consolidationDoneListener) {
        window.removeEventListener("vc-css-consolidation-done", consolidationDoneListener);
        consolidationDoneListener = null;
    }
    if (channelSelectHandler) {
        try {
            FluxDispatcher?.unsubscribe?.("CHANNEL_SELECT", channelSelectHandler);
        } catch { }
        channelSelectHandler = null;
    }
    cachedChannelMessagesMod = undefined;
    recentChannels.length = 0;
    lastChannelSelectTs = 0;
}
