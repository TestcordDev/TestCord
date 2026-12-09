/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IconsDef } from "@equicordplugins/iconViewer/types";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Icon } from "@vencord/discord-types";
import { wreq } from "@webpack";
import { SYM_ORIGINAL_MODULE_FACTORIES } from "@webpack/patcher";

interface IconEntry {
    id: string;
    chunks: number[];
}

const ICON_ENTRY_RE = /"\.\/(\w+)(?:\.web)?\.tsx":\["?(\d+)"?,\[([^\]]*)\]/g;

let iconEntries: Record<string, IconEntry> | null = null;
const loadedIconCache = new Map<string, Icon>();
const pendingIconLoads = new Map<string, Promise<Icon | undefined>>();

let scanKeys: string[] | null = null;
let scanIndex = 0;
let idleScanHandle: number | ReturnType<typeof setTimeout> | null = null;
let idleScanUsesRic = false;

function getRawModuleFactories(): Record<string, unknown> | undefined {
    const m = wreq?.m as Record<PropertyKey, unknown> | undefined;
    if (!m) return undefined;
    return (m[SYM_ORIGINAL_MODULE_FACTORIES] ?? m) as Record<string, unknown>;
}

function tryParseIconFactory(factory: unknown): Record<string, IconEntry> | null {
    if (typeof factory !== "function") return null;

    const src = factory.toString();
    if (!src.includes("AngleBracketsIcon.web.tsx")) return null;

    const entries: Record<string, IconEntry> = {};
    for (const match of src.matchAll(ICON_ENTRY_RE)) {
        const [, name, modId, rawChunks] = match;
        const chunks = rawChunks
            ? rawChunks.split(",").map(s => Number(s.trim())).filter(n => !Number.isNaN(n))
            : [];
        entries[name] = { id: modId, chunks };
    }

    return Object.keys(entries).length > 0 ? entries : null;
}

function clearIdleScan() {
    if (idleScanHandle === null) return;
    if (idleScanUsesRic && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleScanHandle as number);
    } else {
        clearTimeout(idleScanHandle as ReturnType<typeof setTimeout>);
    }
    idleScanHandle = null;
}

function ensureIconEntries(): Record<string, IconEntry> {
    if (iconEntries) return iconEntries;
    const modules = getRawModuleFactories();
    if (!modules) return {};

    clearIdleScan();
    const keys = scanKeys ?? Object.keys(modules);
    for (let i = scanIndex; i < keys.length; i++) {
        const parsed = tryParseIconFactory(modules[keys[i]]);
        if (parsed) {
            iconEntries = parsed;
            scanKeys = null;
            scanIndex = 0;
            return iconEntries;
        }
    }

    scanKeys = null;
    scanIndex = 0;
    return {};
}

function scheduleIdleIconScan() {
    if (iconEntries || idleScanHandle !== null) return;

    const step = (deadline?: IdleDeadline) => {
        idleScanHandle = null;
        if (iconEntries) {
            scanKeys = null;
            scanIndex = 0;
            return;
        }

        const modules = getRawModuleFactories();
        if (!modules) return;

        if (!scanKeys) {
            scanKeys = Object.keys(modules);
            scanIndex = 0;
        }

        const sliceStart = performance.now();
        // Keep each idle slice <= 4ms so it fits inside a 90-144Hz frame budget
        // instead of blocking the main thread for 114-135ms in one pass.
        while (scanIndex < scanKeys.length) {
            const parsed = tryParseIconFactory(modules[scanKeys[scanIndex++]]);
            if (parsed) {
                iconEntries = parsed;
                scanKeys = null;
                scanIndex = 0;
                return;
            }
            if ((scanIndex & 63) === 0) {
                if (deadline && deadline.timeRemaining() <= 2) break;
                if (performance.now() - sliceStart >= 4) break;
            }
        }

        if (scanIndex < scanKeys.length) {
            scheduleIdleIconScan();
        } else {
            scanKeys = null;
            scanIndex = 0;
        }
    };

    if (typeof requestIdleCallback === "function") {
        idleScanUsesRic = true;
        idleScanHandle = requestIdleCallback(step);
    } else {
        idleScanUsesRic = false;
        idleScanHandle = setTimeout(() => step(), 16);
    }
}

function getLoadedIcon(name: string): Icon | undefined {
    const cached = loadedIconCache.get(name);
    if (cached) return cached;

    const entry = ensureIconEntries()[name];
    if (!entry || !wreq?.m?.[entry.id]) return undefined;

    try {
        const icon = wreq(entry.id as any)?.[name];
        if (typeof icon === "function") {
            loadedIconCache.set(name, icon);
            return icon;
        }
    } catch { }

    return undefined;
}

export function getAllIconNames(): string[] {
    return Object.keys(ensureIconEntries()).filter(name => name.endsWith("Icon"));
}

export function loadIcon(name: string): Promise<Icon | undefined> {
    const loaded = getLoadedIcon(name);
    if (loaded) return Promise.resolve(loaded);

    const pending = pendingIconLoads.get(name);
    if (pending) return pending;

    const entry = ensureIconEntries()[name];
    if (!entry) return Promise.resolve(undefined);

    const promise = (async () => {
        try {
            if (entry.chunks.length > 0 && typeof wreq?.e === "function") {
                await Promise.all(entry.chunks.map(chunkId => wreq.e(chunkId as any)));
            }
            return getLoadedIcon(name);
        } catch {
            return undefined;
        } finally {
            pendingIconLoads.delete(name);
        }
    })();

    pendingIconLoads.set(name, promise);
    return promise;
}

export const iconsModule: IconsDef = new Proxy({} as IconsDef, {
    get(_, prop) {
        if (typeof prop !== "string") return undefined;
        return getLoadedIcon(prop);
    },
    has(_, prop) {
        if (typeof prop !== "string") return false;
        const entry = ensureIconEntries()[prop];
        return Boolean(entry && wreq?.m?.[entry.id]);
    },
    ownKeys() {
        const entries = ensureIconEntries();
        return Object.keys(entries).filter(k => Boolean(wreq?.m?.[entries[k].id]));
    },
    getOwnPropertyDescriptor(_, prop) {
        if (typeof prop !== "string") return undefined;
        const value = getLoadedIcon(prop);
        if (value === undefined) return undefined;
        return {
            enumerable: true,
            configurable: true,
            value
        };
    }
});

export default definePlugin({
    id: "ConcatenatedModules",
    name: "ConcatenatedModules",
    description: "Extract modules that have been concatenated by the bundler",
    authors: [Devs.thororen],
    required: true,

    start() {
        // Building the icon map stringifies webpack factories (15k+), which
        // measured 114-135ms when run synchronously in a single pass. Scan in
        // <=4ms idle slices instead; any early lookup resumes and finishes
        // synchronously via ensureIconEntries().
        scheduleIdleIconScan();
    },

    stop() {
        clearIdleScan();
        scanKeys = null;
        scanIndex = 0;
    },
});
