/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { React } from "@webpack/common";

import { Data, Pin, Queue, QueueItem } from "./types";
import { rid } from "./util";

const L = new Logger("VoiceStatus");

function defaults(): Data {
    return { enabled: true, pins: [], queue: { items: [], active: false, loop: true, defaultSeconds: 60 } };
}

let uid = "";
let data: Data = defaults();
let version = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let bc: BroadcastChannel | null = null;
const listeners = new Set<() => void>();

function emit() { version++; listeners.forEach(f => { try { f(); } catch { /* ignore */ } }); }
export const subscribe = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); };
export const useStore = () => React.useSyncExternalStore(subscribe, () => version);
export const getData = () => data;

const KEY = () => `VoiceStatus:v2:${uid}`;

function normalize(saved: Partial<Data> | undefined): Data {
    const d = defaults();
    if (!saved) return d;
    return {
        enabled: saved.enabled ?? true,
        pins: Array.isArray(saved.pins) ? saved.pins.filter(p => p && (p.scope === "channel" || p.scope === "global")) : [],
        queue: { ...d.queue, ...(saved.queue ?? {}), items: Array.isArray(saved.queue?.items) ? saved.queue!.items : [] }
    };
}

export async function load(userId: string) {
    uid = userId;
    data = normalize(await DataStore.get<Partial<Data>>(KEY()));
    try {
        bc?.close();
        bc = new BroadcastChannel(`VoiceStatus:v2:${uid}`);
        bc.onmessage = async () => { data = normalize(await DataStore.get<Partial<Data>>(KEY())); emit(); };
    } catch { /* unsupported */ }
    emit();
}

export function save() {
    emit();
    clearTimeout(timer);
    timer = setTimeout(async () => {
        try { await DataStore.set(KEY(), data); bc?.postMessage("sync"); } catch (e) { L.error("save", e); }
    }, 350);
}

export async function flush() {
    clearTimeout(timer);
    try { if (uid) await DataStore.set(KEY(), data); } catch { /* ignore */ }
    try { bc?.close(); } catch { /* ignore */ }
    bc = null;
    listeners.clear();
}

export function setEnabled(v: boolean) { data.enabled = v; save(); }

/* ---------- pins ---------- */
export function upsertPin(p: Pick<Pin, "scope" | "targetId" | "targetName" | "text">): Pin {
    const old = data.pins.find(x => x.scope === p.scope && x.targetId === p.targetId);
    if (old) { Object.assign(old, p); save(); return old; }
    const pin: Pin = { id: rid(), created: Date.now(), hits: 0, lastHit: 0, ...p };
    data.pins = [...data.pins, pin];
    save();
    return pin;
}
export function removePin(id: string) { data.pins = data.pins.filter(x => x.id !== id); save(); }
export function bumpPin(id: string) {
    const p = data.pins.find(x => x.id === id);
    if (p) { p.hits++; p.lastHit = Date.now(); save(); }
}

/* ---------- queue ---------- */
export function patchQueue(p: Partial<Queue>) { data.queue = { ...data.queue, ...p }; save(); }
export function addQueueItem(text = ""): QueueItem {
    const it: QueueItem = { id: rid(), text, seconds: data.queue.defaultSeconds };
    patchQueue({ items: [...data.queue.items, it] });
    return it;
}
export function updateQueueItem(id: string, p: Partial<QueueItem>) {
    patchQueue({ items: data.queue.items.map(x => (x.id === id ? { ...x, ...p } : x)) });
}
export function removeQueueItem(id: string) { patchQueue({ items: data.queue.items.filter(x => x.id !== id) }); }
export function moveQueueItem(id: string, dir: -1 | 1) {
    const a = [...data.queue.items];
    const i = a.findIndex(x => x.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
    patchQueue({ items: a });
}
