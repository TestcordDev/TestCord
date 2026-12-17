/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Runs in the Electron main process (Node): bypasses CORS and downloads/re-uploads attachments.
import { readCappedText, safeFetch } from "@main/utils/safeFetch";
import { randomUUID } from "crypto";
import { IpcMainInvokeEvent } from "electron";

interface StagedFile { filename: string; data: Uint8Array<ArrayBuffer> }
const staged = new Map<string, { files: StagedFile[]; bytes: number; t: number }>();
const requests = new Map<string, AbortController>();

const MAX_TOTAL = 24 * 1024 * 1024;
const MAX_CACHE_BYTES = 48 * 1024 * 1024;
const CDN_RE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\//;

function cachedBytes() {
    let sum = 0;
    for (const v of staged.values()) sum += v.bytes;
    return sum;
}

function gc(extraNeeded = 0) {
    const now = Date.now();
    for (const [k, v] of staged) if (now - v.t > 2 * 60_000) staged.delete(k);
    if (cachedBytes() + extraNeeded <= MAX_CACHE_BYTES) return;
    const oldest = [...staged.entries()].sort((a, b) => a[1].t - b[1].t);
    for (const [k] of oldest) {
        staged.delete(k);
        if (cachedBytes() + extraNeeded <= MAX_CACHE_BYTES) break;
    }
}

async function withRequest<T>(event: IpcMainInvokeEvent, requestId: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (typeof requestId !== "string" || requestId.length > 64 || requests.size >= 32) throw new Error("bad request");
    const key = `${event.sender.id}:${requestId}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    requests.set(key, ctrl);
    try {
        return await fn(ctrl.signal);
    } finally {
        clearTimeout(timer);
        requests.delete(key);
        ctrl.abort();
    }
}

export function cancelRequest(event: IpcMainInvokeEvent, requestId: string) {
    if (typeof requestId === "string") requests.get(`${event.sender.id}:${requestId}`)?.abort();
}

async function readStagedBytes(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error("file too large");
    }
    const reader = res.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => { void reader.cancel(signal.reason).catch(() => undefined); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        for (;;) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) throw new Error("file too large");
            chunks.push(value);
        }
        signal.throwIfAborted();
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
        return out;
    } finally {
        signal.removeEventListener("abort", onAbort);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

async function waitAbortable(ms: number, signal: AbortSignal) {
    if (ms <= 0) return;
    await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(new Error("aborted"));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

/** Downloads attachments ahead of time before the original message is deleted. */
export async function stageFiles(
    event: IpcMainInvokeEvent,
    files: { url: string; filename: string }[],
    requestId = randomUUID()
) {
    if (!Array.isArray(files) || files.length > 10) return { token: "", count: 0, skipped: Array.isArray(files) ? files.length : 0 };
    gc();
    try {
        return await withRequest(event, requestId, async signal => {
            const out: StagedFile[] = [];
            let total = 0;
            for (const f of files) {
                signal.throwIfAborted();
                try {
                    if (!f || typeof f.url !== "string" || typeof f.filename !== "string" || f.filename.length > 256) continue;
                    if (!CDN_RE.test(f.url)) continue;
                    const r = await safeFetch(f.url, { signal, allowedHosts: ["discordapp.com", "discordapp.net"] });
                    if (!r.ok) continue;
                    const data = await readStagedBytes(r, MAX_TOTAL - total, signal);
                    total += data.length;
                    if (total > MAX_TOTAL) break;
                    out.push({ filename: f.filename, data });
                } catch {
                    if (signal.aborted) throw new Error("aborted");
                }
            }
            gc(total);
            if (cachedBytes() + total > MAX_CACHE_BYTES) {
                return { token: "", count: 0, skipped: files.length };
            }
            const token = randomUUID();
            staged.set(token, { files: out, bytes: total, t: Date.now() });
            return { token, count: out.length, skipped: files.length - out.length };
        });
    } catch {
        return { token: "", count: 0, skipped: files.length };
    }
}

export function dropStaged(_: IpcMainInvokeEvent, token: string) {
    if (typeof token === "string") staged.delete(token);
}

export async function deleteWebhookMessage(_: IpcMainInvokeEvent, a: {
    id: string;
    token: string;
    messageId: string;
    threadId?: string;
}) {
    if (!a || !/^\d+$/.test(a.id) || !/^[\w-]+$/.test(a.token) || !/^\d+$/.test(a.messageId)) {
        return { ok: false, status: 0 };
    }
    if (a.threadId && !/^\d+$/.test(a.threadId)) return { ok: false, status: 0 };
    const url = `https://discord.com/api/v10/webhooks/${a.id}/${a.token}/messages/${a.messageId}${a.threadId ? `?thread_id=${a.threadId}` : ""}`;
    try {
        const res = await safeFetch(url, { method: "DELETE", allowedHosts: ["discord.com"] });
        return { ok: res.ok || res.status === 404, status: res.status };
    } catch {
        return { ok: false, status: 0 };
    }
}

export async function executeWebhook(event: IpcMainInvokeEvent, a: {
    id: string;
    token: string;
    threadId?: string;
    payload: Record<string, unknown>;
    stagedToken?: string;
    requestId?: string;
}) {
    if (!a || !/^\d+$/.test(a.id) || !/^[\w-]+$/.test(a.token)) return { ok: false, status: 0, error: "bad webhook" };
    if (a.threadId && !/^\d+$/.test(a.threadId)) return { ok: false, status: 0, error: "bad thread" };

    const url = `https://discord.com/api/v10/webhooks/${a.id}/${a.token}?wait=true${a.threadId ? `&thread_id=${a.threadId}` : ""}`;
    const st = a.stagedToken ? staged.get(a.stagedToken) : undefined;
    if (a.stagedToken && !st) return { ok: false, status: 0, error: "staged files expired" };

    try {
        return await withRequest(event, a.requestId ?? randomUUID(), async signal => {
            for (let attempt = 0; attempt < 5; attempt++) {
                signal.throwIfAborted();
                let body: BodyInit;
                const headers: Record<string, string> = {};
                if (st && st.files.length) {
                    const fd = new FormData();
                    fd.append("payload_json", JSON.stringify({
                        ...a.payload,
                        attachments: st.files.map((f, i) => ({ id: i, filename: f.filename }))
                    }));
                    st.files.forEach((f, i) => fd.append(`files[${i}]`, new Blob([new Uint8Array(f.data)]), f.filename));
                    body = fd;
                } else {
                    body = JSON.stringify(a.payload);
                    headers["Content-Type"] = "application/json";
                }

                const res = await safeFetch(url, { method: "POST", headers, body, signal, allowedHosts: ["discord.com"] });
                if (res.status === 429) {
                    const text = await readCappedText(res, 64 * 1024).catch(() => "{}");
                    let j: { retry_after?: number; } = {};
                    try { j = JSON.parse(text); } catch { /* ignore */ }
                    await waitAbortable(Math.max(1000, (j.retry_after ?? 1) * 1000 + 50), signal);
                    continue;
                }
                const text = await readCappedText(res, 256 * 1024);
                let data: any;
                try { data = JSON.parse(text); } catch { /* non-JSON response */ }
                if (res.ok && a.stagedToken) staged.delete(a.stagedToken);
                return { ok: res.ok, status: res.status, code: data?.code as number | undefined, id: data?.id as string | undefined };
            }
            return { ok: false, status: 429, error: "rate limited" };
        });
    } catch {
        return { ok: false, status: 0, error: "webhook request failed" };
    }
}
