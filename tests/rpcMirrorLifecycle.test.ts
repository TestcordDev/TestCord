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

type Activity = { name: string; type: number; application_id?: string; };
type Entries = Record<string, { activity: Activity | null; owner?: string; updatedAt?: number; }>;
type Push = { key: string; activityJson: string | null; owner: string | null; };
type Event = { type: string; socketId: string; activity: Activity | null; };

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const alpha: Activity = { application_id: "1", name: "Alpha", type: 0 };
const beta: Activity = { application_id: "2", name: "Beta", type: 0 };

function loadMirror() {
    const maps: Map<unknown, unknown>[] = [];
    class TrackedMap extends Map {
        constructor() { super(); maps.push(this); }
    }
    const state = {
        own: [] as Activity[],
        now: 1_000_000,
        pulls: 0,
        push: (_push: Push): Promise<void> => Promise.resolve(),
        pull: (): Promise<{ entries: Entries; }> => Promise.resolve({ entries: {} })
    };
    const settings = { shareMyActivity: true, mirrorActivities: true, onlyMusic: false, ignoredApps: "", pollInterval: 5 };
    const pushes: Push[] = [];
    const events: Event[] = [];
    const logs: unknown[][] = [];
    const timers = new Map<number, () => void>();
    class Channel {
        onmessage = (_event: { data: unknown; }) => {};
        closed = false;
        postMessage(_data: unknown) {}
        close() { this.closed = true; }
    }
    const channels: Channel[] = [];
    let nextTimer = 0;
    const module = { exports: {} as { default: { start(): void; stop(): void; toolboxActions: Record<string, () => void>; }; } };
    const source = readFileSync(new URL("../src/testcordplugins/rpcMirror/index.tsx", import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports, Map: TrackedMap,
        Date: class extends Date { static now() { return state.now; } },
        VencordNative: { pluginHelpers: { RpcMirror: {
            pushMirrorActivity(key: string, activityJson: string | null, owner: string | null) {
                const push = { key, activityJson, owner };
                pushes.push(push);
                return state.push(push);
            },
            pullMirrorActivities() { state.pulls++; return state.pull(); }
        } } },
        BroadcastChannel: class extends Channel { constructor() { super(); channels.push(this); } },
        setInterval(callback: () => void) { timers.set(++nextTimer, callback); return nextTimer; },
        clearInterval(id: number) { timers.delete(id); },
        require(id: string) {
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@utils/constants") return { TestcordDevs: {} };
            if (id === "@utils/Logger") return { Logger: class { debug(...args: unknown[]) { logs.push(args); } } };
            if (id === "@vencord/discord-types/enums") return { ActivityType: { CUSTOM_STATUS: 4, LISTENING: 2 } };
            if (id === "@api/Settings") return { definePluginSettings: () => ({ store: settings }) };
            if (id === "@webpack/common") return {
                UserStore: { getCurrentUser: () => ({ id: "me" }) },
                PresenceStore: { getActivities: () => state.own },
                FluxDispatcher: { dispatch: (event: Event) => events.push(event) },
                lodash: { cloneDeep: (activity: Activity) => structuredClone(activity) }
            };
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    const plugin = module.exports.default;
    return { plugin, state, pushes, events, logs, timers, channels, maps: maps.slice(0, 6), sync: () => plugin.toolboxActions["RpcMirror: sync now"]() };
}

test("stop cancels a pending publication's remaining activities without suppressing unpublish", async () => {
    const h = loadMirror();
    const pending = deferred<void>();
    h.state.own = [alpha, beta];
    h.state.push = push => push.activityJson === null ? Promise.resolve() : pending.promise;
    h.plugin.start();
    assert.equal(h.pushes.length, 1);
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
    assert.equal(h.channels[0].closed, true);
    assert.equal(h.pushes[1].activityJson, null, "stop must explicitly unpublish the pending activity");
    pending.resolve();
    await settle();
    assert.equal(h.pushes.length, 2, "a stopped publication must not publish remaining activities");
    assert.equal(h.state.pulls, 0, "a stopped tick must not start a pull after publishing");
    assert.equal(h.maps.reduce((sum, map) => sum + map.size, 0), 0, "a stopped continuation must not refill activity caches");
});

test("a pending pull cannot recreate mirrored activity or caches after stop", async () => {
    const h = loadMirror();
    const pending = deferred<{ entries: Entries; }>();
    h.state.pull = () => pending.promise;
    h.plugin.start();
    await settle();
    assert.equal(h.state.pulls, 1);
    h.plugin.stop();
    pending.resolve({ entries: { remote: { activity: alpha, owner: "other" } } });
    await settle();
    assert.equal(h.events.length, 0, "late native results must not dispatch LOCAL_ACTIVITY_UPDATE");
    assert.equal(h.maps.reduce((sum, map) => sum + map.size, 0), 0, "late native results must not recreate remote records");
});

test("an old pull cannot apply activity after a stop and restart", async () => {
    const h = loadMirror();
    const oldPull = deferred<{ entries: Entries; }>();
    h.state.pull = () => oldPull.promise;
    h.plugin.start();
    await settle();
    h.plugin.stop();
    h.state.pull = () => Promise.resolve({ entries: { current: { activity: beta, owner: "other" } } });
    h.plugin.start();
    await settle();
    assert.deepEqual(h.events.map(event => event.activity?.name), ["Beta"]);
    oldPull.resolve({ entries: { obsolete: { activity: alpha, owner: "other" } } });
    await settle();
    assert.deepEqual(h.events.map(event => event.activity?.name), ["Beta"], "running=true must not revive the previous generation");
    h.plugin.stop();
});

test("interval and manual ticks share one in-flight publication and pull", async () => {
    const h = loadMirror();
    const publish = deferred<void>();
    const pull = deferred<{ entries: Entries; }>();
    h.state.own = [alpha];
    h.state.push = () => publish.promise;
    h.state.pull = () => pull.promise;
    h.plugin.start();
    h.sync();
    for (const timer of h.timers.values()) timer();
    assert.equal(h.pushes.length, 1);
    await settle();
    assert.equal(h.state.pulls, 0, "no tick may pull while another tick is publishing");
    publish.resolve();
    await settle();
    assert.equal(h.state.pulls, 1);
    h.sync();
    for (const timer of h.timers.values()) timer();
    await settle();
    assert.equal(h.state.pulls, 1, "the gate must cover the pending pull too");
    pull.resolve({ entries: {} });
    await settle();
    h.sync();
    await settle();
    assert.equal(h.state.pulls, 2, "a completed tick must release the gate");
    h.plugin.stop();
});

test("an old tick finishing cannot release a restarted session's in-flight gate", async () => {
    const h = loadMirror();
    const oldPull = deferred<{ entries: Entries; }>();
    const currentPull = deferred<{ entries: Entries; }>();
    h.state.pull = () => oldPull.promise;
    h.plugin.start();
    await settle();
    h.plugin.stop();
    h.state.pull = () => currentPull.promise;
    h.plugin.start();
    await settle();
    assert.equal(h.state.pulls, 2, "a pending old tick must not block restart");
    oldPull.resolve({ entries: {} });
    await settle();
    h.sync();
    await settle();
    assert.equal(h.state.pulls, 2, "the old tick's finally must not unlock the current tick");
    currentPull.resolve({ entries: {} });
    await settle();
    h.sync();
    await settle();
    assert.equal(h.state.pulls, 3);
    h.plugin.stop();
});

test("a failed tick releases the gate for the next sync", async () => {
    const h = loadMirror();
    Object.defineProperty(h.state, "own", { configurable: true, get() { throw new Error("presence unavailable"); } });
    h.plugin.start();
    await settle();
    assert.equal(h.logs[0][0], "Sync tick failed");
    Object.defineProperty(h.state, "own", { configurable: true, value: [] });
    h.sync();
    await settle();
    assert.equal(h.state.pulls, 1);
    h.plugin.stop();
});

test("publication caching and stop's multi-key unpublish remain intact", async () => {
    const h = loadMirror();
    h.state.own = [alpha, beta];
    h.plugin.start();
    await settle();
    assert.equal(h.pushes.length, 2);
    h.sync();
    await settle();
    assert.equal(h.pushes.length, 2, "unchanged activities must retain their publication cache");
    h.plugin.stop();
    await settle();
    assert.deepEqual(h.pushes.slice(2).map(push => [push.key, push.activityJson, push.owner]), [["1:alpha:0", null, null], ["2:beta:0", null, null]]);
    assert.equal(h.maps.reduce((sum, map) => sum + map.size, 0), 0);
});

test("stop during stale-entry cleanup cancels the remaining pulled entries", async () => {
    const h = loadMirror();
    const pending = deferred<void>();
    h.state.push = () => pending.promise;
    h.state.pull = () => Promise.resolve({ entries: {
        expired: { activity: alpha, owner: "other", updatedAt: 0 },
        remote: { activity: beta, owner: "other" }
    } });
    h.plugin.start();
    await settle();
    assert.deepEqual(h.pushes.map(push => [push.key, push.activityJson]), [["expired", null]]);
    h.plugin.stop();
    pending.resolve();
    await settle();
    assert.equal(h.events.length, 0, "stale cleanup's await must not resume applying pulled activities after stop");
    assert.equal(h.maps.reduce((sum, map) => sum + map.size, 0), 0);
});
