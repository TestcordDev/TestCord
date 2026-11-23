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

interface IconEntry {
    id: string;
    chunks: number[];
}

const ICON_ENTRY_RE = /"\.\/(\w+)(?:\.web)?\.tsx":\["?(\d+)"?,\[([^\]]*)\]/g;

let iconEntries: Record<string, IconEntry> | null = null;
const loadedIconCache = new Map<string, Icon>();
const pendingIconLoads = new Map<string, Promise<Icon | undefined>>();

function ensureIconEntries(): Record<string, IconEntry> {
    if (iconEntries) return iconEntries;
    if (!wreq?.m) return {};

    for (const id in wreq.m) {
        const factory = wreq.m[id];
        if (typeof factory !== "function") continue;

        const src = factory.toString();
        if (!src.includes("AngleBracketsIcon.web.tsx")) continue;

        const entries: Record<string, IconEntry> = {};
        for (const match of src.matchAll(ICON_ENTRY_RE)) {
            const [, name, modId, rawChunks] = match;
            const chunks = rawChunks
                ? rawChunks.split(",").map(s => Number(s.trim())).filter(n => !Number.isNaN(n))
                : [];
            entries[name] = { id: modId, chunks };
        }

        if (Object.keys(entries).length > 0) {
            iconEntries = entries;
            return iconEntries;
        }
    }

    return {};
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
        // Building the icon map stringifies every webpack factory (15k+), which
        // measured 114-135ms on the boot path. Icons are only consumed by folder
        // icons, forwards, IconViewer and the marketplace tab, so scan once the
        // client is idle: every later lookup hits the cache in ensureIconEntries.
        const load = () => void ensureIconEntries();

        if (typeof requestIdleCallback === "function") requestIdleCallback(load, { timeout: 3000 });
        else setTimeout(load, 1000);
    },
});
