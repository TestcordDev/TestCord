/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { waitFor } from "../src/plugins/imageZoom/utils/waitFor.ts";

function mockTimers(t: any) {
    const original = {
        setInterval: globalThis.setInterval,
        clearInterval: globalThis.clearInterval,
        requestAnimationFrame: globalThis.requestAnimationFrame
    };
    const callbacks = new Map<number, () => void>();
    let nextId = 0;
    let rafCalls = 0;

    globalThis.setInterval = ((callback: () => void) => {
        const id = ++nextId;
        callbacks.set(id, callback);
        return id;
    }) as any;
    globalThis.clearInterval = ((id: number) => {
        callbacks.delete(id);
    }) as any;
    globalThis.requestAnimationFrame = (() => {
        rafCalls++;
        return ++nextId;
    }) as any;

    t.after(() => {
        globalThis.setInterval = original.setInterval;
        globalThis.clearInterval = original.clearInterval;
        globalThis.requestAnimationFrame = original.requestAnimationFrame;
    });

    return {
        get pending() { return callbacks.size; },
        get rafCalls() { return rafCalls; },
        fire(id: number) { callbacks.get(id)?.(); }
    };
}

test("an already-ready wait calls back synchronously without polling or rAF", t => {
    const timers = mockTimers(t);
    let calls = 0;

    const cancel = waitFor(() => true, () => calls++);
    cancel();

    assert.equal(calls, 1);
    assert.equal(timers.pending, 0);
    assert.equal(timers.rafCalls, 0);
});

test("a pending wait polls off the animation frame queue and stops once ready", t => {
    const timers = mockTimers(t);
    let ready = false;
    let calls = 0;

    waitFor(() => ready, () => calls++);

    assert.equal(calls, 0);
    assert.equal(timers.pending, 1);
    assert.equal(timers.rafCalls, 0);

    ready = true;
    timers.fire(1);
    assert.equal(calls, 1);
    assert.equal(timers.pending, 0);

    timers.fire(1);
    assert.equal(calls, 1);
});

test("cancelling a pending wait prevents the callback and further polling", t => {
    const timers = mockTimers(t);
    let calls = 0;

    const cancel = waitFor(() => false, () => calls++);
    cancel();

    assert.equal(timers.pending, 0);
    assert.equal(timers.rafCalls, 0);
    timers.fire(1);
    assert.equal(calls, 0);
});
