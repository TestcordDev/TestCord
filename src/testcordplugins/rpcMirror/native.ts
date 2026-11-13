/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { DATA_DIR } from "@main/utils/constants";
import { randomBytes } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import { mkdir, readFile, rename, unlink, writeFile } from "fs/promises";
import { join } from "path";

interface MirrorEntry {
    activity: unknown;
    updatedAt: number;
    owner: string;
}

type MirrorState = Record<string, MirrorEntry>;

const MIRROR_FILE = join(DATA_DIR, "rpc-mirror.json");
const KEY_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const OWNER_RE = /^[A-Za-z0-9]{1,16}$/;
const MAX_ACTIVITY_BYTES = 16 * 1024;
const MAX_ENTRIES = 32;

let memoryCache: MirrorState = {};
let ioQueue: Promise<void> = Promise.resolve();

function isPluginEnabled(): boolean {
    return RendererSettings.store.plugins?.RpcMirror?.enabled === true;
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = ioQueue.then(task, task);
    ioQueue = next.then(() => undefined, () => undefined);
    return next;
}

function isEntry(value: unknown): value is MirrorEntry {
    return typeof value === "object" &&
        value !== null &&
        "activity" in value &&
        "updatedAt" in value &&
        typeof (value as MirrorEntry).updatedAt === "number" &&
        (!("owner" in value) || typeof (value as MirrorEntry).owner === "string");
}

function isKey(value: unknown): value is string {
    return typeof value === "string" && KEY_RE.test(value);
}

function isOwner(value: unknown): value is string {
    return typeof value === "string" && OWNER_RE.test(value);
}

async function readState(): Promise<MirrorState> {
    try {
        const raw = await readFile(MIRROR_FILE, "utf-8");
        if (!raw) return { ...memoryCache };
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null) return { ...memoryCache };

        const clean: MirrorState = {};
        for (const [key, value] of Object.entries(parsed)) {
            if (!isKey(key) || !isEntry(value)) continue;
            clean[key] = { activity: value.activity ?? null, updatedAt: value.updatedAt, owner: isOwner(value.owner) ? value.owner : "unknown" };
            if (Object.keys(clean).length >= MAX_ENTRIES) break;
        }
        memoryCache = clean;
        return { ...clean };
    } catch {
        return { ...memoryCache };
    }
}

async function writeState(state: MirrorState): Promise<void> {
    memoryCache = { ...state };
    const tmpFile = `${MIRROR_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
        await writeFile(tmpFile, JSON.stringify(state), { encoding: "utf-8", mode: 0o600 });
        await rename(tmpFile, MIRROR_FILE);
    } catch {
        await unlink(tmpFile).catch(() => undefined);
    }
}

export async function pushMirrorActivity(_event: IpcMainInvokeEvent, rawKey: unknown, rawActivityJson: unknown, rawOwner: unknown): Promise<{ ok: boolean; }> {
    if (!isKey(rawKey)) return { ok: false };
    const enabled = isPluginEnabled();
    if (!enabled && rawActivityJson !== null) {
        return { ok: false };
    }
    if (rawActivityJson !== null && !(typeof rawActivityJson === "string" && rawActivityJson.length <= MAX_ACTIVITY_BYTES)) {
        return { ok: false };
    }
    const owner = isOwner(rawOwner) ? rawOwner : "unknown";

    let activity: unknown = null;
    if (typeof rawActivityJson === "string" && rawActivityJson.length > 0) {
        try {
            activity = JSON.parse(rawActivityJson);
        } catch {
            return { ok: false };
        }
        if (typeof activity !== "object" || activity === null || Array.isArray(activity)) return { ok: false };
    }

    return enqueue(async () => {
        const state = await readState();
        if (activity === null) {
            if (!(rawKey in state)) return { ok: true };
            delete state[rawKey];
        } else {
            if (!(rawKey in state) && Object.keys(state).length >= MAX_ENTRIES) return { ok: false };
            state[rawKey] = { activity, updatedAt: Date.now(), owner };
        }
        await writeState(state);
        return { ok: true };
    });
}

export async function pullMirrorActivities(_event: IpcMainInvokeEvent): Promise<{ entries: MirrorState; }> {
    if (!isPluginEnabled()) return { entries: {} };
    return enqueue(async () => ({ entries: await readState() }));
}
