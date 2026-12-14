/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const FIRST_RENDER_PERFORMANCE_MARK = "app_first_render_after_ready_payload";

/**
 * Returns true only after Discord's `firstRenderAfterReadyPayload` has actually
 * executed inside `trackTTI()`'s `requestIdleCallback`.
 *
 * Note: `window.__TTI_COMPLETED` is set synchronously *before* `requestIdleCallback`
 * fires, so gating startup deferrals on `__TTI_COMPLETED` alone causes deferred work
 * to run right before `First Render after Ready Payload` and starve the idle callback.
 */
export function isStartupFirstRenderComplete(): boolean {
    if (typeof document === "undefined") return true;
    try {
        if (typeof performance !== "undefined" && typeof performance.getEntriesByName === "function") {
            if (performance.getEntriesByName(FIRST_RENDER_PERFORMANCE_MARK).length > 0) {
                return true;
            }
        }
    } catch { }
    return false;
}

export interface RunAfterFirstRenderOptions {
    /** Extra yield (ms) after the first-render mark is observed (default: 250). */
    delayMs?: number;
    /** Poll interval while waiting for the first-render mark (default: 150). */
    pollMs?: number;
    /** Maximum total wait (ms) before running anyway (default: 12000). */
    fallbackMs?: number;
    /** Maximum wait (ms) after `window.__TTI_COMPLETED` flips true if Discord renames the mark (default: 5000). */
    postTtiFlagFallbackMs?: number;
}

/**
 * Schedules `fn` to run after Discord records `app_first_render_after_ready_payload`
 * (or after a bounded fallback timeout). Returns a cancel function.
 */
export function runAfterFirstRender(fn: () => void, options: RunAfterFirstRenderOptions = {}): () => void {
    const delayMs = options.delayMs ?? 250;
    const pollMs = options.pollMs ?? 150;
    const fallbackMs = options.fallbackMs ?? 12_000;
    const postTtiFlagFallbackMs = options.postTtiFlagFallbackMs ?? 5000;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const invoke = () => {
        timer = undefined;
        if (!cancelled) fn();
    };

    if (isStartupFirstRenderComplete()) {
        if (delayMs <= 0) {
            invoke();
        } else {
            timer = setTimeout(invoke, delayMs);
        }
        return () => {
            cancelled = true;
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
        };
    }

    const startedAt = Date.now();
    let ttiFlagSeenAt = 0;

    const poll = () => {
        timer = undefined;
        if (cancelled) return;

        if (isStartupFirstRenderComplete()) {
            if (delayMs <= 0) invoke();
            else timer = setTimeout(invoke, delayMs);
            return;
        }

        const now = Date.now();
        if ((globalThis as { __TTI_COMPLETED?: boolean; }).__TTI_COMPLETED) {
            if (ttiFlagSeenAt === 0) ttiFlagSeenAt = now;
            if (now - ttiFlagSeenAt >= postTtiFlagFallbackMs) {
                invoke();
                return;
            }
        }

        if (now - startedAt >= fallbackMs) {
            invoke();
            return;
        }

        timer = setTimeout(poll, pollMs);
    };

    timer = setTimeout(poll, Math.max(pollMs, 250));

    return () => {
        cancelled = true;
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    };
}
