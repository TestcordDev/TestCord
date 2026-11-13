/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { RestAPI } from "@webpack/common";

import { canSetStatusIn, rawChannel } from "./stores";
import { clip, errInfo, norm } from "./util";

const L = new Logger("VoiceStatus");

export interface SetResult { ok: boolean; reason?: "perm" | "error" | "cancelled"; message: string; }

/* ---------- status cache (updated by Flux events) ---------- */
const cache = new Map<string, string | null>();
export const cacheStatus = (id: string, s: string | null | undefined) => void cache.set(id, s || null);

export function getStatus(channelId: string): string | null {
    if (cache.has(channelId)) return cache.get(channelId) ?? null;
    const c = rawChannel(channelId);
    return c?.status ?? c?.voiceChannelStatus ?? null;
}
export const canSetStatus = canSetStatusIn;

/* ---------- echo tracking: ignore events triggered by our own writes ---------- */
const own = new Map<string, { text: string; ts: number; }[]>();
function markOwn(id: string, text: string) {
    const list = (own.get(id) ?? []).filter(x => Date.now() - x.ts < 30000);
    list.push({ text: norm(text), ts: Date.now() });
    own.set(id, list);
}
export function consumeEcho(id: string, text: string | null): boolean {
    const list = own.get(id);
    if (!list?.length) return false;
    const i = list.findIndex(x => x.text === norm(text) && Date.now() - x.ts < 30000);
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
}

/* ---------- write queue: sequential with silent retries on rate limit ---------- */
const gen = new Map<string, number>();
let chain: Promise<unknown> = Promise.resolve();
let lastWrite = 0;
let apiEpoch = 0;
let apiActive = true;
let sleepAbort: AbortController | null = null;
const MIN_GAP = 1100;

async function waitAbortable(ms: number, epoch: number): Promise<boolean> {
    if (!apiActive || epoch !== apiEpoch) return false;
    if (ms <= 0) return true;
    const ctrl = new AbortController();
    sleepAbort = ctrl;
    try {
        await new Promise<void>(resolve => {
            const t = setTimeout(resolve, ms);
            ctrl.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
        });
    } finally {
        if (sleepAbort === ctrl) sleepAbort = null;
    }
    return apiActive && epoch === apiEpoch;
}

export function activateWrites() {
    apiActive = true;
    apiEpoch++;
}

export function cancelWrites() {
    apiActive = false;
    apiEpoch++;
    gen.clear();
    own.clear();
    cache.clear();
    sleepAbort?.abort();
    sleepAbort = null;
}

export function setStatus(channelId: string, text: string | null): Promise<SetResult> {
    if (!apiActive) return Promise.resolve({ ok: false, reason: "cancelled", message: "plugin stopped" });
    const value = text === null ? null : clip(norm(text));
    const mine = (gen.get(channelId) ?? 0) + 1;
    const epoch = apiEpoch;
    gen.set(channelId, mine);
    const p = chain.then(() => write(channelId, value === "" ? null : value, mine, epoch));
    chain = p.catch(() => undefined);
    return p;
}

async function put(channelId: string, status: string | null) {
    markOwn(channelId, status ?? "");
    await RestAPI.put({ url: `/channels/${channelId}/voice-status`, body: { status } });
}

async function write(channelId: string, value: string | null, mine: number, epoch: number): Promise<SetResult> {
    for (let attempt = 0; attempt < 40; attempt++) {
        if (!apiActive || epoch !== apiEpoch || gen.get(channelId) !== mine) {
            return { ok: false, reason: "cancelled", message: "superseded by a newer write" };
        }
        const wait = lastWrite + MIN_GAP - Date.now();
        if (wait > 0 && !(await waitAbortable(wait, epoch))) {
            return { ok: false, reason: "cancelled", message: "plugin stopped" };
        }
        if (!apiActive || epoch !== apiEpoch || gen.get(channelId) !== mine) {
            return { ok: false, reason: "cancelled", message: "superseded by a newer write" };
        }
        try {
            await put(channelId, value);
            lastWrite = Date.now();
            if (apiActive && epoch === apiEpoch) cache.set(channelId, value);
            return { ok: true, message: "" };
        } catch (e) {
            lastWrite = Date.now();
            own.get(channelId)?.pop();
            if (!apiActive || epoch !== apiEpoch || gen.get(channelId) !== mine) {
                return { ok: false, reason: "cancelled", message: "plugin stopped" };
            }
            const info = errInfo(e);
            if (info.status === 429) {
                const retryWait = Math.max(10000, Math.ceil((info.retryAfter ?? 0) * 1000) + 500);
                if (!(await waitAbortable(retryWait, epoch))) {
                    return { ok: false, reason: "cancelled", message: "plugin stopped" };
                }
                continue;
            }
            if (info.status === 403) return { ok: false, reason: "perm", message: "missing Set Voice Channel Status permission" };
            if (info.status === 400 && value === null) {
                try { await put(channelId, ""); if (apiActive && epoch === apiEpoch) cache.set(channelId, null); return { ok: true, message: "" }; }
                catch (e2) { return { ok: false, reason: "error", message: errInfo(e2).message }; }
            }
            L.warn("voice-status failed", info);
            return { ok: false, reason: "error", message: info.message };
        }
    }
    return { ok: false, reason: "error", message: "too many retries due to rate limit" };
}
