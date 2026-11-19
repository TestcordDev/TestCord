/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("./ExporterModal.tsx", import.meta.url), "utf8");
const runView = source.slice(source.indexOf("function RunView"), source.indexOf("/* ───────────── main modal"));
const tickerEffect = runView.match(/useEffect\(\(\) => \{([\s\S]*?)\n {4}\}, \[([^\]]*)\]\);/);

function mountTicker(body: string, status: string) {
    const timers = new Map<number, () => void>();
    const delays: number[] = [];
    const cleared: number[] = [];
    let ticks = 0;
    const cleanup = vm.runInNewContext(`(() => {\n${body}\n})()`, {
        job: { status },
        tick(update: (n: number) => number) { ticks++; update(0); },
        setInterval(callback: () => void, delay: number) {
            const id = timers.size + 1;
            timers.set(id, callback);
            delays.push(delay);
            return id;
        },
        clearInterval(id: number) { cleared.push(id); timers.delete(id); }
    }) as (() => void) | undefined;
    return { timers, delays, cleared, cleanup, ticks: () => ticks };
}

test("RunView ticker exists only while its job is running", () => {
    assert.ok(tickerEffect, "RunView ticker effect not found");
    for (const status of ["done", "error", "cancelled", "idle"]) {
        const view = mountTicker(tickerEffect[1], status);
        assert.equal(view.timers.size, 0, `${status} jobs must not schedule a ticker`);
    }
    assert.match(tickerEffect[2], /\bjob\.status\b/, "completion must rerun the effect and clear the active ticker");

    const active = mountTicker(tickerEffect[1], "running");
    assert.deepEqual(active.delays, [500]);
    active.timers.get(1)!();
    assert.equal(active.ticks(), 1);
    active.cleanup?.();
    assert.deepEqual(active.cleared, [1]);
    assert.equal(active.timers.size, 0);
});

test("job notifications still force immediate modal updates", () => {
    assert.ok(source.includes("useEffect(() => subscribeJob(() => force(n => n + 1)), []);"));
});
