/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Tracks the source-code hash of each successfully patched webpack module
 * so we can warn the user when Discord updates the underlying code — even
 * if the patch still works.
 *
 * The hash is a cheap djb2 of the original (pre-patch) factory source.
 * It's not cryptographic — we only need to detect "did the code change".
 *
 * Storage is in DataStore under `PatchVersioning_v1` as:
 *   Record<string, { hash: number; buildNumber: number; at: number }>
 * keyed by `${plugin}:${find}`.
 *
 * On boot we load the map into memory. When `patchFactory` successfully
 * applies a patch, it calls `PatchVersioning.checkAndStore()` with the
 * plugin name, find string, original source, and build number. If the
 * stored hash differs from the current one, we record a `codeChanged`
 * entry in PluginHealth.
 */

import * as DataStore from "@api/DataStore";
import { PluginHealth } from "@api/PluginHealth";
import { isStartupFirstRenderComplete } from "@utils/startup";

const DB_KEY = "PatchVersioning_v1";

interface StoredEntry {
    hash: number;
    buildNumber: number;
    at: number;
}

let stored: Record<string, StoredEntry> = {};
let loaded = false;
let loadPromise: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let drainTimer: ReturnType<typeof setTimeout> | null = null;
let latestBuildNumber = 0;
let prunedStaleBuilds = false;
const pendingUpdates: Record<string, StoredEntry> = {};

interface PendingCheck {
    plugin: string;
    find: string;
    originalSource: string;
    buildNumber: number;
    moduleId?: string;
}

const pendingChecks: PendingCheck[] = [];
const DRAIN_SLICE_BUDGET_MS = 4;

/** Synchronous djb2 hash — fast, good enough for change detection. */
function djb2(str: string): number {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) + hash) + str.charCodeAt(i);
        hash &= 0xffffffff;
    }
    return hash >>> 0;
}

/**
 * `checkAndStore` is called once per *applied patch*, and every patch on a module is handed
 * the same `originalFactoryCode` string. Hashing walked that whole string each time, so a
 * module patched by N plugins was walked N times during boot. Remembering the last string
 * turns that into one walk per module; string `===` is a pointer compare for the repeated
 * same-reference case.
 */
let lastHashedSource: string | undefined;
let lastHashedValue = 0;

function hashSource(source: string): number {
    if (source === lastHashedSource) return lastHashedValue;
    const hash = djb2(source);
    lastHashedSource = source;
    lastHashedValue = hash;
    return hash;
}

function load(): Promise<void> {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        try {
            const data = await DataStore.get<Record<string, StoredEntry>>(DB_KEY);
            if (data && typeof data === "object") {
                stored = data;
            }
        } catch (err) {
            console.warn("[PatchVersioning] Failed to load:", err);
        } finally {
            loaded = true;
            if (pendingChecks.length > 0) {
                scheduleDrain();
            }
        }
    })();
    return loadPromise;
}

function processCheck(entry: PendingCheck) {
    const { plugin, find, originalSource, buildNumber, moduleId } = entry;
    if (buildNumber > latestBuildNumber) latestBuildNumber = buildNumber;
    const key = moduleId ? `${plugin}:${find}:${moduleId}` : `${plugin}:${find}`;
    const currentHash = hashSource(originalSource);

    if (loaded) {
        const prev = stored[key];
        if (prev && prev.hash === currentHash && prev.buildNumber === buildNumber) {
            return;
        }
        if (prev && prev.hash !== currentHash) {
            // The Discord code underlying this patch changed between
            // sessions. Record a health entry — this is an early
            // warning even if the patch still works.
            PluginHealth.recordPatchFailure(plugin, {
                kind: "codeChanged",
                find,
                moduleId: undefined,
                error: `Source hash changed from ${prev.hash} to ${currentHash} (build ${prev.buildNumber} → ${buildNumber})`
            });
        }
    }

    pendingUpdates[key] = { hash: currentHash, buildNumber, at: Date.now() };
    scheduleFlush();
}

function pruneStaleStoredEntries(): boolean {
    if (latestBuildNumber <= 0) return false;
    let removed = false;
    for (const key of Object.keys(stored)) {
        const entry = stored[key];
        if (!entry || (entry.buildNumber > 0 && entry.buildNumber !== latestBuildNumber)) {
            delete stored[key];
            removed = true;
        }
    }
    return removed;
}

function drainPendingChecks() {
    drainTimer = null;

    if (pendingChecks.length === 0) {
        lastHashedSource = undefined;
        return;
    }

    const start = performance.now();
    let idx = 0;
    while (idx < pendingChecks.length) {
        processCheck(pendingChecks[idx++]);
        if (idx < pendingChecks.length && performance.now() - start >= DRAIN_SLICE_BUDGET_MS) {
            break;
        }
    }

    if (idx > 0) {
        pendingChecks.splice(0, idx);
    }

    if (pendingChecks.length > 0) {
        drainTimer = setTimeout(drainPendingChecks, 16);
    } else {
        lastHashedSource = undefined;
        if (!prunedStaleBuilds && loaded && latestBuildNumber > 0) {
            prunedStaleBuilds = true;
            if (pruneStaleStoredEntries()) scheduleFlush();
        }
    }
}

let drainWaitStartedAt = 0;

function scheduleDrain() {
    if (drainTimer != null) return;
    if (drainWaitStartedAt === 0) drainWaitStartedAt = performance.now();

    const firstRenderDone = isStartupFirstRenderComplete();
    const timedOut = performance.now() - drainWaitStartedAt >= 10_000;

    if (!firstRenderDone && !timedOut) {
        drainTimer = setTimeout(() => {
            drainTimer = null;
            scheduleDrain();
        }, 250);
        return;
    }

    drainTimer = setTimeout(drainPendingChecks, 200);
}

function scheduleFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(async () => {
        flushTimer = null;
        try {
            // Merge pending updates into stored and prune superseded builds
            Object.assign(stored, pendingUpdates);
            pruneStaleStoredEntries();
            await DataStore.set(DB_KEY, stored);
            // Clear pending since they're now in `stored`
            for (const key of Object.keys(pendingUpdates)) {
                delete pendingUpdates[key];
            }
        } catch (err) {
            console.warn("[PatchVersioning] Failed to flush:", err);
        }
    }, 10_000);
}

export const PatchVersioning = {
    /** Load stored hashes from disk. Called early during boot. */
    async init() {
        await load();
    },

    /**
     * Check whether the original factory source for a patch has changed
     * since the last session. If it has, record a `codeChanged` entry in
     * PluginHealth. Then store the new hash.
     *
     * Called from `patchFactory` after a patch is successfully applied.
     * Queued and hashed lazily in small slices so boot module patching stays fast.
     */
    checkAndStore(plugin: string, find: string, originalSource: string, buildNumber: number, moduleId?: string) {
        pendingChecks.push({ plugin, find, originalSource, buildNumber, moduleId });
        if (!loadPromise) {
            void load();
        } else if (loaded) {
            scheduleDrain();
        }
    },

    /** Clear all stored hashes. */
    async clear() {
        stored = {};
        pendingChecks.length = 0;
        lastHashedSource = undefined;
        if (drainTimer != null) {
            clearTimeout(drainTimer);
            drainTimer = null;
        }
        for (const key of Object.keys(pendingUpdates)) {
            delete pendingUpdates[key];
        }
        try {
            await DataStore.set(DB_KEY, {});
        } catch (err) {
            console.warn("[PatchVersioning] Failed to clear:", err);
        }
    }
};
