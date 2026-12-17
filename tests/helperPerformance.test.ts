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

const source = readFileSync(new URL("../src/utils/memoryHygiene.ts", import.meta.url), "utf8")
    .replace(/^import .*;\r?\n/gm, "");
const code = transformSync(source, { loader: "ts", format: "cjs" }).code;

const START_MS = 100_000;

interface HygieneApi {
    startMemoryHygiene: (callbacks: { getLastUserInputTs: () => number; isUserInteracting: () => boolean; }) => void;
    stopMemoryHygiene: () => void;
}

interface Harness {
    advance: (ms: number) => void;
    selectChannel: (id: string) => void;
    purgeCalls: () => number;
    fnSourceClears: () => number;
    resourceCacheClears: () => number;
    subscribed: () => number;
    unsubscribed: () => number;
    windowListeners: () => number;
    api: HygieneApi;
}

function setup(): Harness {
    let clock = START_MS;
    let selectedChannel = "c1";
    let purgeCalls = 0;
    let fnSourceClears = 0;
    let resourceCacheClears = 0;
    let subscribed = 0;
    let unsubscribed = 0;

    let nextId = 1;
    const timers = new Map<number, { fn: () => void; at: number; interval?: number; }>();
    const windowListeners = new Map<string, Set<(event: unknown) => void>>();

    const fakeSetTimeout = (fn: () => void, ms = 0) => {
        const id = nextId++;
        timers.set(id, { fn, at: clock + ms });
        return id;
    };
    const fakeClearTimeout = (id: number) => { timers.delete(id); };
    const fakeSetInterval = (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { fn, at: clock + ms, interval: ms });
        return id;
    };
    const fakeClearInterval = (id: number) => { timers.delete(id); };

    const advance = (ms: number) => {
        const target = clock + ms;
        for (; ;) {
            let nextIdDue: number | undefined;
            let nextAt = Infinity;
            for (const [id, timer] of timers) {
                if (timer.at <= target && timer.at < nextAt) {
                    nextAt = timer.at;
                    nextIdDue = id;
                }
            }
            if (nextIdDue === undefined) break;
            const timer = timers.get(nextIdDue);
            if (!timer) throw Error("Missing scheduled timer");
            clock = timer.at;
            if (timer.interval !== undefined) timer.at = clock + timer.interval;
            else timers.delete(nextIdDue);
            timer.fn();
        }
        clock = target;
    };

    const handlers = new Set<(event: unknown) => void>();
    const sandbox = {
        clearFnSourceCache: () => { fnSourceClears++; },
        find: () => ({
            forEach: (_cb: unknown) => { },
            clearCache: () => { },
            getOrCreate: () => { },
            commit: () => { }
        }),
        FluxDispatcher: {
            subscribe: (_event: string, handler: (event: unknown) => void) => {
                subscribed++;
                handlers.add(handler);
            },
            unsubscribe: (_event: string, handler: (event: unknown) => void) => {
                unsubscribed++;
                handlers.delete(handler);
            }
        },
        SelectedChannelStore: { getChannelId: () => selectedChannel },
        window: {
            addEventListener: (type: string, fn: (event: unknown) => void) => {
                let set = windowListeners.get(type);
                if (!set) windowListeners.set(type, set = new Set());
                set.add(fn);
            },
            removeEventListener: (type: string, fn: (event: unknown) => void) => {
                windowListeners.get(type)?.delete(fn);
            },
            dispatchEvent: () => true
        },
        document: { hidden: false },
        performance: { now: () => clock },
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout,
        setInterval: fakeSetInterval,
        clearInterval: fakeClearInterval,
        CustomEvent: class { constructor(public type: string, public init?: unknown) { } },
        VencordNative: { native: { clearResourceCache: () => { resourceCacheClears++; } } },
        IS_WEB: false,
        IS_EXTENSION: false,
        IS_USERSCRIPT: false,
        DiscordNative: {
            processUtils: {
                purgeMemory: () => { purgeCalls++; },
                getHeapStats: () => ({ usedHeapSize: 1_000, totalPhysicalSize: 1_024 }),
                getPartitionAllocatorStats: () => ({ pa_malloc_kb: 0, pa_blink_buffer_kb: 0 }),
                getBlinkMemoryInfo: () => ({ allocated: 0, total: 0 })
            }
        }
    };
    Object.assign(sandbox.window, { DiscordNative: sandbox.DiscordNative });
    const module: { exports: Partial<HygieneApi>; } = { exports: {} };
    Object.assign(sandbox, { module, exports: module.exports });
    const context = vm.createContext(sandbox);
    vm.runInContext(code, context);

    const { startMemoryHygiene, stopMemoryHygiene } = module.exports;
    assert.equal(typeof startMemoryHygiene, "function");
    assert.equal(typeof stopMemoryHygiene, "function");
    if (!startMemoryHygiene || !stopMemoryHygiene) throw Error("Missing hygiene exports");

    return {
        advance,
        selectChannel: id => {
            selectedChannel = id;
            for (const handler of [...handlers]) handler({ type: "CHANNEL_SELECT" });
        },
        purgeCalls: () => purgeCalls,
        fnSourceClears: () => fnSourceClears,
        resourceCacheClears: () => resourceCacheClears,
        subscribed: () => subscribed,
        unsubscribed: () => unsubscribed,
        windowListeners: () => windowListeners.get("vc-css-consolidation-done")?.size ?? 0,
        api: {
            startMemoryHygiene: cb => startMemoryHygiene(cb),
            stopMemoryHygiene
        }
    };
}

function start(h: Harness) {
    h.api.startMemoryHygiene({
        getLastUserInputTs: () => 0,
        isUserInteracting: () => false
    });
}

// Post-boot hygiene pass schedules purgeMemory 150ms out. A channel switch in
// that window must defer the GC instead of letting it run mid-navigation.
test("memory hygiene defers purgeMemory across a channel switch", () => {
    const h = setup();
    start(h);

    h.advance(22_000 - 100);
    assert.equal(h.fnSourceClears(), 0);
    h.advance(200);
    assert.equal(h.fnSourceClears(), 1, "post-boot pass ran");
    assert.equal(h.purgeCalls(), 0, "purge waits for the 150ms stagger");

    h.selectChannel("c2");
    h.advance(100);
    assert.equal(h.purgeCalls(), 0, "purge must not fire 100ms after navigation");
    h.advance(3_000);
    assert.equal(h.purgeCalls(), 0, "purge still waiting out the 4s navigation quiet window");
    h.advance(2_500);
    assert.equal(h.purgeCalls(), 1, "purge runs once the navigation window is quiet");

    h.advance(60_000);
    h.api.stopMemoryHygiene();
});

test("memory hygiene owns its listeners and timers", () => {
    const h = setup();
    start(h);
    assert.equal(h.subscribed(), 1);
    assert.equal(h.windowListeners(), 1);

    h.api.stopMemoryHygiene();
    assert.equal(h.unsubscribed(), 1, "CHANNEL_SELECT handler is unsubscribed on stop");
    assert.equal(h.windowListeners(), 0, "consolidation listener is removed on stop");

    const clearsAtStop = h.fnSourceClears();
    const purgesAtStop = h.purgeCalls();
    h.advance(120_000);
    assert.equal(h.fnSourceClears(), clearsAtStop, "no hygiene pass after stop");
    assert.equal(h.purgeCalls(), purgesAtStop, "no purge scheduled after stop");

    h.api.stopMemoryHygiene();
});

test("memory hygiene cancels a deferred purge on stop", () => {
    const h = setup();
    start(h);
    h.advance(22_100);
    h.selectChannel("c2");
    h.advance(100);
    h.api.stopMemoryHygiene();
    h.advance(10_000);
    assert.equal(h.purgeCalls(), 0);
});

test("memory hygiene waits for navigation before its cache flush", () => {
    const h = setup();
    start(h);
    h.advance(21_900);
    h.selectChannel("c2");
    h.advance(200);
    assert.equal(h.fnSourceClears(), 0);
    assert.equal(h.resourceCacheClears(), 0);
    h.advance(5_000);
    assert.equal(h.resourceCacheClears(), 1);
    h.api.stopMemoryHygiene();
});

const helperSource = readFileSync(new URL("../src/testcordplugins/TestcordHelper/index.tsx", import.meta.url), "utf8");
const filterSource = helperSource.slice(helperSource.indexOf("let disposeHarmlessErrorFilters"), helperSource.indexOf("let origDispatch"));
const captureSource = helperSource.slice(helperSource.indexOf("function installConsoleCapture()"), helperSource.indexOf("function handleLiveFixRequest("));

test("helper error filters and console capture restore exact originals on stop/start", () => {
    const listeners = new Map<string, Set<unknown>>();
    const processListeners = new Set<unknown>();
    const messages: unknown[][] = [];
    const original = (...args: unknown[]) => { messages.push(args); };
    const fakeConsole = { log: original, warn: original, error: original, info: original, debug: original };
    const sandbox = vm.createContext({
        console: fakeConsole,
        window: {
            addEventListener(type: string, fn: unknown) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)?.add(fn);
            },
            removeEventListener(type: string, fn: unknown) { listeners.get(type)?.delete(fn); }
        },
        process: {
            on(_event: string, fn: unknown) { processListeners.add(fn); },
            removeListener(_event: string, fn: unknown) { processListeners.delete(fn); }
        },
        describeConsoleArg: String
    });
    const prelude = "const CONSOLE_BUF_MAX = 500; const consoleBuf = []; let origConsole = {}; let consoleOverridesInstalled = false;";
    vm.runInContext(transformSync(prelude + filterSource + captureSource, { loader: "ts" }).code, sandbox);
    assert.equal(listeners.get("error")?.size, 1);
    assert.equal(processListeners.size, 1);
    const filter = fakeConsole.log;
    vm.runInContext("installHarmlessErrorFilters(); installConsoleCapture();", sandbox);
    assert.equal(listeners.get("error")?.size, 1, "reinstall does not duplicate listeners");
    fakeConsole.log("NoiseCancellerError");
    assert.equal(messages.length, 0, "harmless messages remain filtered during capture");
    fakeConsole.log("visible");
    assert.deepEqual(messages, [["visible"]]);
    vm.runInContext("uninstallConsoleCapture();", sandbox);
    assert.equal(fakeConsole.log, filter, "capture restores filter identity, not a bound copy");
    vm.runInContext("disposeHarmlessErrorFilters();", sandbox);
    assert.equal(fakeConsole.log, original);
    assert.equal(fakeConsole.error, original);
    assert.equal(fakeConsole.warn, original);
    assert.equal(listeners.get("error")?.size, 0);
    assert.equal(listeners.get("unhandledrejection")?.size, 0);
    assert.equal(processListeners.size, 0);
    vm.runInContext("installHarmlessErrorFilters(); disposeHarmlessErrorFilters();", sandbox);
    assert.equal(fakeConsole.log, original, "start/stop does not stack console wrappers");
});

const liveFixSetting = helperSource.slice(helperSource.indexOf("    liveFix: {"), helperSource.indexOf("    liveFixRequireToken:"));
test("LiveFix setting owns console capture when toggled at runtime", () => {
    let captures = 0;
    let stops = 0;
    const sandbox = vm.createContext({
        OptionType: { BOOLEAN: 1 },
        installConsoleCapture: () => { captures++; },
        uninstallConsoleCapture: () => { captures--; },
        startLiveFixServer() { },
        stopLiveFixServer: () => { stops++; },
        uninstallLoafRecorder() { }
    });
    vm.runInContext(`let liveFixDesired = false; const setting = {${liveFixSetting}}; setting.liveFix.onChange(true);`, sandbox);
    assert.equal(captures, 1);
    vm.runInContext("setting.liveFix.onChange(false);", sandbox);
    assert.equal(captures, 0, "console formatting stops with LiveFix");
    assert.equal(stops, 1);
});

const boostSource = readFileSync(new URL("../src/testcordplugins/PerformanceBoost/index.tsx", import.meta.url), "utf8");
const runtimeSource = boostSource.slice(boostSource.indexOf("const PASSIVE_EVENTS"), boostSource.indexOf("// ── Apply & Restore User Settings"));

for (const useIdleCallback of [true, false]) {
    test(`PerformanceBoost cancels pending GC on deactivation (${useIdleCallback ? "idle" : "timeout"})`, () => {
        const callbacks = new Map<number, () => void>();
        let gcCalls = 0;
        const sandbox = vm.createContext({
            window: { gc: () => { gcCalls++; } },
            findStore: () => undefined,
            logger: { info() { }, warn() { } },
            requestIdleCallback: useIdleCallback ? (fn: () => void) => { callbacks.set(1, fn); return 1; } : undefined,
            cancelIdleCallback: (id: number) => { callbacks.delete(id); },
            setTimeout: (fn: () => void) => { callbacks.set(1, fn); return 1; },
            clearTimeout: (id: number) => { callbacks.delete(id); }
        });
        vm.runInContext(transformSync(runtimeSource, { loader: "ts" }).code, sandbox);
        vm.runInContext("clearStoreCaches();", sandbox);
        assert.equal(callbacks.size, 1);
        vm.runInContext("removeRuntimeOpts();", sandbox);
        assert.equal(callbacks.size, 0, "deactivation owns and cancels the pending callback");
        assert.equal(gcCalls, 0);
        vm.runInContext("clearStoreCaches();", sandbox);
        for (const callback of callbacks.values()) callback();
        callbacks.clear();
        assert.equal(gcCalls, 1, "an active pass still performs the optional GC");
        vm.runInContext("removeRuntimeOpts();", sandbox);
    });
}
