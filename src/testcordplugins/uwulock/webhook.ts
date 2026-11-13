/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get as dsGet, set as dsSet } from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { PluginNative } from "@utils/types";
import { RestAPI } from "@webpack/common";

const logger = new Logger("uwulock", "#ffa6c9");
// Access VencordNative lazily at call time rather than module load time
const getNative = () => (VencordNative.pluginHelpers as any)?.uwulock as PluginNative<typeof import("./native")> | undefined;

const WEBHOOK_NAME = "uwulock";
const STORE_KEY = "uwulock:webhooks";

interface Hook { id: string; token: string }
let cache: Record<string, Hook> | null = null;
const inflight = new Map<string, Promise<Hook>>();

async function loadCache() {
    cache ??= (await dsGet<Record<string, Hook>>(STORE_KEY)) ?? {};
    return cache;
}

async function createOrFind(channelId: string, forceNew: boolean): Promise<Hook> {
    let hook: any;
    if (!forceNew) {
        try {
            const r = await RestAPI.get({ url: `/channels/${channelId}/webhooks` });
            hook = (r.body as any[]).find(h => h.name === WEBHOOK_NAME && h.token);
        } catch (e) { logger.warn("list webhooks failed", e); }
    }
    if (!hook) {
        const r = await RestAPI.post({ url: `/channels/${channelId}/webhooks`, body: { name: WEBHOOK_NAME } });
        hook = r.body;
    }
    const c = await loadCache();
    c[channelId] = { id: hook.id, token: hook.token };
    await dsSet(STORE_KEY, c);
    return c[channelId];
}

export async function getWebhook(channelId: string, forceNew = false): Promise<Hook> {
    const c = await loadCache();
    if (!forceNew && c[channelId]) return c[channelId];
    let p = inflight.get(channelId);
    if (!p) {
        p = createOrFind(channelId, forceNew).finally(() => inflight.delete(channelId));
        inflight.set(channelId, p);
    }
    return p;
}

export interface StageResult {
    token: string;
    count: number;
    skipped: number;
}

export async function stageFiles(files: { url: string; filename: string }[], signal?: AbortSignal): Promise<StageResult | null> {
    const Native = getNative();
    if (!Native || !files.length) return null;
    const requestId = crypto.randomUUID();
    const onAbort = () => { void Native.cancelRequest(requestId).catch(() => undefined); };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
        const res = await Native.stageFiles(files, requestId);
        if (signal?.aborted) {
            if (res.token) dropStaged(res.token);
            return null;
        }
        return res;
    } catch (e) {
        logger.warn("stageFiles failed", e);
        return null;
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }
}

export function dropStaged(token?: string) {
    if (token) getNative()?.dropStaged(token)?.catch?.(() => { });
}

export interface SendArgs {
    hookChannelId: string;
    threadId?: string;
    payload: Record<string, unknown>;
    stagedToken?: string;
    signal?: AbortSignal;
}

export interface SentWebhookMessage {
    hookId: string;
    hookToken: string;
    messageId: string;
    threadId?: string;
}

export async function rollbackWebhookMessages(sent: SentWebhookMessage[]) {
    const Native = getNative();
    for (const item of sent) {
        try {
            if (Native?.deleteWebhookMessage) {
                await Native.deleteWebhookMessage({ id: item.hookId, token: item.hookToken, messageId: item.messageId, threadId: item.threadId });
            } else {
                const url = `https://discord.com/api/v10/webhooks/${item.hookId}/${item.hookToken}/messages/${item.messageId}${item.threadId ? `?thread_id=${item.threadId}` : ""}`;
                await fetch(url, { method: "DELETE" });
            }
        } catch {
            // best-effort rollback
        }
    }
}

async function execute(hook: Hook, a: SendArgs) {
    const Native = getNative();
    if (Native) {
        const requestId = crypto.randomUUID();
        const onAbort = () => { void Native.cancelRequest(requestId).catch(() => undefined); };
        a.signal?.addEventListener("abort", onAbort, { once: true });
        try {
            return await Native.executeWebhook({ id: hook.id, token: hook.token, threadId: a.threadId, payload: a.payload, stagedToken: a.stagedToken, requestId });
        } finally {
            a.signal?.removeEventListener("abort", onAbort);
        }
    }
    if (a.stagedToken) {
        return { ok: false, status: 0, code: undefined, id: undefined, error: "native helper required for attachments" };
    }
    // Fallback path without native helper (subject to CORS and cannot upload files)
    logger.warn("native helper unavailable, sending webhook from renderer");
    const res = await fetch(`https://discord.com/api/v10/webhooks/${hook.id}/${hook.token}?wait=true${a.threadId ? `&thread_id=${a.threadId}` : ""}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a.payload), signal: a.signal
    });
    const data: any = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, code: data?.code as number | undefined, id: data?.id as string | undefined, error: undefined as string | undefined };
}

export async function sendViaWebhook(a: SendArgs): Promise<{ ok: boolean; status: number; id?: string; hookId?: string; hookToken?: string; error?: string }> {
    let hook = await getWebhook(a.hookChannelId);
    let res = await execute(hook, a);
    // Webhook was deleted, recreate it once
    if (!res.ok && !a.signal?.aborted && (res.status === 404 || res.code === 10015)) {
        const c = await loadCache();
        delete c[a.hookChannelId];
        hook = await getWebhook(a.hookChannelId, true);
        res = await execute(hook, a);
    }
    return { ...res, hookId: hook.id, hookToken: hook.token };
}
