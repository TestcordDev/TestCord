/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

const root = new URL("../src/testcordplugins/PanelLayout/modules/builtin/", import.meta.url);
const connection = readFileSync(new URL("connectionPing.ts", root), "utf8");
const compiled = transformSync(connection, { loader: "ts", format: "cjs" }).code;
const module = { exports: {} as Record<string, (...args: unknown[]) => unknown> };
vm.runInNewContext(compiled, { module, exports: module.exports });

test("ping placement mutations ignore unrelated children and preserve target replacement", () => {
    const check = module.exports.shouldSyncConnectionPingPlacements;
    const node = (relevant: boolean) => ({ nodeType: 1, matches: () => relevant, querySelector: () => null });
    assert.equal(check([{ addedNodes: [node(false)], removedNodes: [] }]), false);
    assert.equal(check([{ addedNodes: [node(true)], removedNodes: [] }]), true);
    assert.equal(check([{ addedNodes: [], removedNodes: [node(true)] }]), true);
    assert.equal(check([{ addedNodes: [{ nodeType: 3 }], removedNodes: [] }]), false);
});

test("system monitor scopes observations, handles root replacement and restarts cleanly", () => {
    const source = readFileSync(new URL("systemMonitor.tsx", root), "utf8");
    const start = source.indexOf("const placementManager =");
    const end = source.indexOf("export const systemMonitorModule", start);
    const timers = new Map<number, () => void>();
    const frames = new Map<number, () => void>();
    const observations: unknown[] = [];
    let rootNode: object | null = {};
    let next = 0;
    let syncs = 0;
    const manager = { setPanelsRoot() {}, sync() { syncs++; }, destroy() {} };
    const box = {
        document: { querySelector: () => rootNode },
        CONNECTION_PING_PANELS_SELECTOR: "panels",
        createConnectionPingPlacements: () => manager,
        shouldSyncConnectionPingPlacements: module.exports.shouldSyncConnectionPingPlacements,
        MutationObserver: class { observe(target: unknown) { observations.push(target); } disconnect() {} },
        window: { setInterval(fn: () => void) { timers.set(++next, fn); return next; }, clearInterval(id: number) { timers.delete(id); } },
        requestAnimationFrame(fn: () => void) { frames.set(++next, fn); return next; },
        cancelAnimationFrame(id: number) { frames.delete(id); },
        getGatewayPing: () => 20,
        RTCConnectionStore: { isConnected: () => false },
        sysMonitorSettings: { store: { showNearbyConnectionStatus: true, showUnderConnectionIcon: true } },
    };
    const api = vm.runInNewContext(transformSync(source.slice(start, end) + ";({startConnectionPingPlacements,stopConnectionPingPlacements,scheduleConnectionPingSync})", { loader: "tsx" }).code, box);
    api.startConnectionPingPlacements();
    api.startConnectionPingPlacements();
    assert.equal(timers.size, 1);
    assert.equal(observations.length, 1);
    const before = syncs;
    api.scheduleConnectionPingSync([{ addedNodes: [{ nodeType: 1, matches: () => false, querySelector: () => null }], removedNodes: [] }]);
    assert.equal(frames.size, 0);
    assert.equal(syncs, before);
    rootNode = {};
    [...timers.values()][0]();
    assert.equal(observations.at(-1), rootNode);
    api.stopConnectionPingPlacements();
    assert.equal(timers.size, 0);
    assert.equal(frames.size, 0);
    api.startConnectionPingPlacements();
    assert.equal(observations.length, 3, "restart must reattach to the same mounted panels root");
    api.stopConnectionPingPlacements();
});
