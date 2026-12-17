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

const indexSource = readFileSync(new URL("../src/testcordplugins/Surveillance/index.tsx", import.meta.url), "utf8");
const restoreSource = indexSource.slice(
    indexSource.indexOf("async function restoreAccount"),
    indexSource.indexOf("export function importLegacyTargets")
);

interface HarnessOptions {
    accountTargets?: string[];
    accountServers?: string[];
    legacyTargets?: string;
    legacyServers?: string;
    legacyEvents?: boolean;
    bindGate?: Promise<void>;
}

interface HarnessExports {
    restoreAccount: (account?: string | null) => Promise<void>;
    calls: { updateTargets: string[]; updateServerTargets: string[]; seeded: string[]; };
    dataEvents: Array<{ id: string; timestamp: number; userId: string; }>;
    state: () => { targets: string[]; serverTargets: string[]; account: string | undefined; loaded: boolean; };
    legacySettings: () => { maxEvents: number; targets: string; serverTargets: string; };
}

function harness(options: HarnessOptions) {
    const prefix = `
        let active = true;
        let accountGeneration = 0;
        let targets: string[] = [];
        let serverTargets: string[] = [];
        const targetSet = new Set<string>();
        const serverTargetSet = new Set<string>();
        let account: string | undefined;
        let loaded = false;
        const dataEvents: Array<{ id: string; timestamp: number; userId: string; }> = [];
        const calls = { updateTargets: [] as string[], updateServerTargets: [] as string[], seeded: [] as string[] };
        const settings = { store: { maxEvents: 1000, targets: ${JSON.stringify(options.legacyTargets ?? "")}, serverTargets: ${JSON.stringify(options.legacyServers ?? "")} } };
        const savedTargets: string[] = ${JSON.stringify(options.accountTargets ?? [])};
        const savedServers: string[] = ${JSON.stringify(options.accountServers ?? [])};
        const UserStore = { getCurrentUser: () => ({ id: "acct" }) };
        const bindAccount = async (next?: string, _limit = 1000) => {
            ${options.bindGate ? "await __bindGate;" : ""}
            account = next;
            loaded = !!next;
            if (next) { targets = [...savedTargets]; serverTargets = [...savedServers]; }
            else { targets = []; serverTargets = []; }
        };
        const getAccountId = () => account;
        const isReady = () => loaded && !!account;
        const getWatchTargets = () => targets;
        const getWatchServers = () => serverTargets;
        const getEvents = () => dataEvents;
        const importLegacyEvents = async () => {
            if (${options.legacyEvents ? "true" : "false"}) dataEvents.push({ id: "legacy", timestamp: 1, userId: "111" });
        };
        const updateTargets = (value: string) => {
            targets = [...new Set(value.match(/\\d+/g) ?? [])];
            targetSet.clear();
            targets.forEach(id => targetSet.add(id));
            calls.updateTargets.push(value);
            return targets;
        };
        const updateServerTargets = (value: string) => {
            serverTargets = [...new Set(value.match(/\\d+/g) ?? [])];
            serverTargetSet.clear();
            serverTargets.forEach(id => serverTargetSet.add(id));
            calls.updateServerTargets.push(value);
            return serverTargets;
        };
        const setTargets = (nextTargets: string[]) => {
            if (!isReady() || getAccountId() !== UserStore.getCurrentUser()?.id) return;
            updateTargets([...new Set(nextTargets.filter(Boolean))].join(","));
        };
        const setServerTargets = (nextServerTargets: string[]) => {
            if (!isReady() || getAccountId() !== UserStore.getCurrentUser()?.id) return;
            updateServerTargets([...new Set(nextServerTargets.filter(Boolean))].join(","));
        };
        const clearSessionCaches = () => {};
        const seedPresence = () => {};
        const seedUserBaseline = (userId: string) => { calls.seeded.push(userId); };
        const result = { restoreAccount };
        Object.assign(result, {
            calls,
            dataEvents,
            state: () => ({ targets: [...targets], serverTargets: [...serverTargets], account, loaded }),
            legacySettings: () => settings.store
        });
        module.exports = result;
    `;
    const module = { exports: {} as HarnessExports };
    const code = transformSync(prefix + "\n" + restoreSource, {
        loader: "ts",
        format: "cjs",
        target: "es2022"
    }).code;
    vm.runInNewContext(code, {
        module,
        exports: module.exports,
        __bindGate: options.bindGate,
        console,
        setTimeout,
        clearTimeout
    });
    return module.exports;
}

const arr = <T,>(values: ArrayLike<T>): T[] => Array.from(values);

test("empty account restores legacy targets and old events without clearing settings", async () => {
    const h = harness({ legacyTargets: "111,222", legacyServers: "333", legacyEvents: true });
    await h.restoreAccount("acct");
    assert.deepEqual(arr(h.state().targets), ["111", "222"]);
    assert.deepEqual(arr(h.state().serverTargets), ["333"]);
    assert.deepEqual(Array.from(h.dataEvents, event => event.id), ["legacy"]);
    assert.deepEqual(arr(h.calls.seeded), ["111", "222"]);
    assert.deepEqual({ ...h.legacySettings() }, { maxEvents: 1000, targets: "111,222", serverTargets: "333" });
});

test("account-scoped targets win over legacy settings", async () => {
    const h = harness({
        accountTargets: ["999"], accountServers: ["888"], legacyTargets: "111", legacyServers: "333", legacyEvents: true
    });
    await h.restoreAccount("acct");
    assert.deepEqual(arr(h.state().targets), ["999"]);
    assert.deepEqual(arr(h.state().serverTargets), ["888"]);
    assert.deepEqual(Array.from(h.dataEvents, event => event.id), ["legacy"]);
    assert.deepEqual(arr(h.calls.updateTargets), ["999"]);
});

test("a superseded account restore cannot import legacy data", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ legacyTargets: "111", legacyEvents: true, bindGate: gate });
    const first = h.restoreAccount("acct");
    const second = h.restoreAccount(null);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(arr(h.state().targets), []);
    assert.deepEqual(arr(h.dataEvents), []);
});
