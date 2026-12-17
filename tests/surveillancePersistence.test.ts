/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

import type * as Store from "../src/testcordplugins/Surveillance/store";

const source = transformSync(readFileSync(new URL("../src/testcordplugins/Surveillance/store.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" }).code;
const fresh = () => ({ events: [], targets: [] as string[], serverTargets: [] as string[], policies: {}, history: {} });

function fixture() {
    const saved = new Map<string, unknown>();
    let release: (() => void) | undefined;
    let blocked: Promise<void> = Promise.resolve();
    const reads: string[] = [];
    const module = { exports: {} };
    runInNewContext(source, {
        module,
        exports: module.exports,
        require(id: string) {
            if (id === "@api/DataStore") return {
                async get(key: string) {
                    reads.push(key);
                    return structuredClone(saved.get(key));
                },
                async set(key: string, value: ReturnType<typeof fresh>) {
                    await blocked;
                    saved.set(key, structuredClone(value));
                }
            };
            if (id === "@utils/Logger") return { Logger: class { error() {} } };
            throw new Error(`Unexpected fixture import: ${id}`);
        },
        structuredClone,
        setTimeout: () => 1,
        clearTimeout() {}
    });
    return {
        store: module.exports as typeof Store,
        saved,
        reads,
        blockWrites() { blocked = new Promise<void>(resolve => { release = resolve; }); },
        releaseWrites() { release?.(); }
    };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test("opening the dashboard during same-account rebind cannot restore stale targets over a pending save", async () => {
    const f = fixture();
    f.saved.set("Surveillance_account:100", { ...fresh(), targets: ["200"], serverTargets: ["300"] });
    await f.store.bindAccount("100");
    f.blockWrites();
    f.store.saveWatchTargets(["200", "201"]);
    const pendingSave = f.store.flushEvents();
    const rebind = f.store.bindAccount("100");
    const dashboardLoad = f.store.loadEvents();
    await settle();
    f.releaseWrites();
    await Promise.all([pendingSave, rebind, dashboardLoad]);
    assert.deepEqual([...f.store.getWatchTargets()], ["200", "201"]);
    assert.deepEqual([...f.store.getWatchServers()], ["300"]);
    f.store.saveWatchTargets([...f.store.getWatchTargets(), "202"]);
    await f.store.flushEvents();
    const reopened = fixture();
    const restored = f.saved.get("Surveillance_account:100");
    if (!restored) throw new Error("The account fixture was not saved.");
    reopened.saved.set("Surveillance_account:100", structuredClone(restored));
    await reopened.store.bindAccount("100");
    assert.deepEqual([...reopened.store.getWatchTargets()], ["200", "201", "202"]);
});

test("a pending save cannot leak targets or histories into the next account", async () => {
    const f = fixture();
    const existing = { ...fresh(), targets: ["210"], serverTargets: ["310"], policies: { "210": { notify: true } }, history: { "210": { profiles: { user: { username: "fixture" } }, identity: [], durations: { online: 42 } } } };
    f.saved.set("Surveillance_account:101", structuredClone(existing));
    await f.store.bindAccount("100");
    f.store.saveWatchTargets(["200"], ["300"]);
    f.blockWrites();
    const switchAccount = f.store.bindAccount("101");
    const dashboardLoad = f.store.loadEvents();
    assert.equal(f.store.isReady(), false);
    await settle();
    f.releaseWrites();
    await Promise.all([switchAccount, dashboardLoad]);
    assert.deepEqual([...f.store.getWatchTargets()], ["210"]);
    assert.deepEqual([...f.store.getWatchServers()], ["310"]);
    assert.equal(f.store.getUserPolicy("210").notify, true);
    assert.equal(f.store.getUserHistory("210")?.durations.online, 42);
    assert.deepEqual(f.saved.get("Surveillance_account:101"), existing);
    assert.deepEqual(f.saved.get("Surveillance_account:100"), { ...fresh(), targets: ["200"], serverTargets: ["300"] });
});

test("superseded loads cannot revive a signed-out account or import unowned legacy data", async () => {
    const f = fixture();
    f.saved.set("Surveillance_account:100", { ...fresh(), targets: ["200"] });
    await f.store.bindAccount("100");
    f.blockWrites();
    const switchAccount = f.store.bindAccount("101");
    const dashboardLoad = f.store.loadEvents();
    const logout = f.store.bindAccount();
    f.releaseWrites();
    await Promise.all([switchAccount, dashboardLoad, logout]);
    assert.equal(f.store.isReady(), false);
    assert.equal(f.store.getAccountId(), undefined);
    assert.deepEqual([...f.store.getWatchTargets()], []);
    assert.equal(f.reads.includes("Surveillance_account:101"), false);
    assert.equal(f.reads.some(key => !key.startsWith("Surveillance_account:")), false);
    assert.equal(f.saved.has("Surveillance_account:101"), false);
});

test("invalid account data stays untouched and is never replaced by empty targets", async () => {
    const f = fixture();
    const invalid = { ...fresh(), targets: "not an array" };
    f.saved.set("Surveillance_account:100", invalid);
    await assert.rejects(f.store.bindAccount("100"), /Stored data has not been overwritten/);
    f.store.saveWatchTargets(["200"]);
    await f.store.flushEvents();
    assert.equal(f.store.isReady(), false);
    assert.deepEqual(f.saved.get("Surveillance_account:100"), invalid);
});
