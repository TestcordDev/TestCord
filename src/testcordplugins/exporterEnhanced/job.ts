/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showToast } from "@webpack/common";

import { type EngineHooks, type ExportRequest, runExport } from "./engine";
import { deliver, prepareTarget } from "./save";
import { settings } from "./settings";
import type { ExportResult, JobItem, JobStatus } from "./types";
import { AbortExportError, formatSize } from "./utils";

/**
 * The running export lives here, not in the modal: closing the window (or re-opening it)
 * never kills or orphans a job, and a fresh modal simply re-attaches to it.
 */
export interface JobSnapshot {
    status: JobStatus;
    items: JobItem[];
    result: ExportResult | null;
    error: string | null;
    stopping: boolean;
    startedAt: number;
}

const state: JobSnapshot = { status: "idle", items: [], result: null, error: null, stopping: false, startedAt: 0 };
const listeners = new Set<() => void>();
let controller: AbortController | null = null;
let payload: EngineHooks["payload"] | null = null;
const stop = { requested: false };
let version = 0;
let notifyQueued = false;

function notify() {
    version++;
    if (notifyQueued) return;
    notifyQueued = true;
    setTimeout(() => { notifyQueued = false; listeners.forEach(l => l()); }, 100);
}

export const getJob = (): JobSnapshot => state;
export const getJobVersion = () => version;
export function subscribeJob(fn: () => void) { listeners.add(fn); return () => void listeners.delete(fn); }
export const hasPayload = () => payload !== null;
export const isJobRunning = () => state.status === "running";

export function resetJob() {
    if (state.status === "running") return;
    Object.assign(state, { status: "idle", items: [], result: null, error: null, stopping: false });
    payload = null;
    notify();
}

export function cancelJob() {
    if (state.status !== "running") return;
    controller?.abort();
}

/** Stop fetching, keep (and save) everything collected so far. */
export function stopJob() {
    if (state.status !== "running") return;
    stop.requested = true;
    state.stopping = true;
    notify();
}

export function startJob(req: ExportRequest) {
    if (state.status === "running") return;

    controller = new AbortController();
    stop.requested = false;
    payload = null;

    const items: JobItem[] = [];
    const mk = (id: string, label: string): JobItem => ({ id, label, state: "queued", count: 0, pct: null, note: "", startedAt: 0, rate: 0 });
    if (req.tab !== "members") for (const c of req.channels) items.push(mk(c.id, c.name));
    if (req.tab !== "messages") items.push(mk("members", `Members of ${req.guildName}`));

    Object.assign(state, { status: "running", items, result: null, error: null, stopping: false, startedAt: Date.now() });
    notify();

    const notifyUser = (msg: string, type: "success" | "failure" | "message") => {
        if (settings.store.notifyOnFinish) showToast(msg, type);
    };

    const hooks: EngineHooks = { signal: controller.signal, stop, items, touch: notify };

    runExport(req, hooks)
        .then(result => {
            payload = hooks.payload ?? null;
            state.status = "done";
            state.result = result;
            notifyUser(`Export saved to ${result.savedTo} (${formatSize(result.bytes)})`, "success");
        })
        .catch(e => {
            payload = hooks.payload ?? null;
            if (e instanceof AbortExportError || controller?.signal.aborted) {
                state.status = "cancelled";
                notifyUser("Export cancelled.", "message");
            } else {
                state.status = "error";
                state.error = e?.message ?? String(e);
                console.error("[ExporterEnhanced]", e);
                notifyUser(`Export failed: ${state.error}`, "failure");
            }
        })
        .finally(() => { controller = null; state.stopping = false; notify(); });
}

/**
 * Write the finished export somewhere else (or retry a failed write) without fetching again.
 * Must be called from a click: it shows a picker.
 */
export async function saveCopy(): Promise<string | null> {
    if (!payload || state.status === "running") return "Nothing to save.";
    const { entries, shape, stem } = payload;

    const suggestedName = shape === "single" ? entries[0].name : shape === "zip" ? `${stem}.zip` : stem;
    const ext = suggestedName.split(".").pop() ?? "";
    const prepared = await prepareTarget({
        destination: "ask", shape, suggestedName,
        mime: ext === "zip" ? "application/zip" : "application/octet-stream",
    });
    if ("cancelled" in prepared) return null;
    if ("error" in prepared) return prepared.error;

    try {
        const outcome = await deliver(prepared.target, entries, shape, stem);
        const bytes = entries.reduce((n, e) => n + e.data.byteLength, 0);
        state.result = state.result
            ? { ...state.result, savedTo: outcome.where, savedPath: outcome.path, method: outcome.method, filename: outcome.filename, note: outcome.note ?? null }
            : { filename: outcome.filename, files: entries.length, messages: 0, members: 0, mediaFiles: 0, mediaFailed: 0, bytes, errors: [], partial: false, savedTo: outcome.where, savedPath: outcome.path, method: outcome.method, note: outcome.note ?? null };
        state.error = null;
        if (state.status === "error") state.status = "done";
        notify();
        showToast(`Saved to ${outcome.where}`, "success");
        return null;
    } catch (e: any) {
        return e?.message ?? String(e);
    }
}
