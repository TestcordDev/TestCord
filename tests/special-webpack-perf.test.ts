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

function loadWebpack() {
    const source = readFileSync(new URL("../src/webpack/webpack.ts", import.meta.url), "utf8");
    const module = { exports: {} as typeof import("../src/webpack/webpack") };
    const noop = () => { };
    class Logger {
        debug = noop;
        error = noop;
        warn = noop;
    }
    const sandbox = {
        module,
        IS_DEV: false,
        IS_REPORTER: false,
        IS_DISCORD_DESKTOP: false,
        IS_ANTI_CRASH_TEST: false,
        window: {},
        document: { documentElement: {} },
        setTimeout: () => 1,
        clearTimeout: noop,
        require(id: string) {
            switch (id) {
                case "@debug/Tracer": return { traceFunction: (_name: string, fn: unknown) => fn };
                case "@utils/Logger": return { Logger };
                case "@utils/patches": return { canonicalizeMatch: (value: unknown) => value };
                case "@utils/text": return { escapeRegExp: (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") };
                case "@utils/lazy": return {};
                case "@utils/lazyReact": return {};
                default: throw new Error(`Unexpected dependency: ${id}`);
            }
        }
    };
    vm.runInNewContext(transformSync(source, { loader: "ts", format: "cjs" }).code, sandbox);
    return module.exports;
}

type Webpack = ReturnType<typeof loadWebpack>;

function loadPatchWebpack({ dev = false, reporter = false } = {}) {
    const source = readFileSync(new URL("../src/webpack/patchWebpack.ts", import.meta.url), "utf8");
    const patchesSource = readFileSync(new URL("../src/utils/patches.ts", import.meta.url), "utf8");
    const wrap = patchesSource.slice(patchesSource.indexOf("export function wrapFactorySource"), patchesSource.indexOf("export function canonicalizeMatch"));
    const helper = { exports: {} as { wrapFactorySource(source: string): string; } };
    vm.runInNewContext(transformSync(wrap, { loader: "ts", format: "cjs" }).code, { module: helper });
    const webpack = loadWebpack();
    const module = { exports: {} as typeof import("../src/webpack/patchWebpack") & {
        patchFactory(id: string, factory: (mod: { exports: unknown; }) => void): (mod: { exports: unknown; }) => void;
        runFactoryWithWrap(factory: (mod: { exports: unknown; }) => void, id: string, self: unknown, args: unknown[]): unknown;
    } };
    let traceWrappers = 0;
    let traceCalls = 0;
    const noop = () => { };
    const logErrors: unknown[][] = [];
    class Logger {
        debug = noop;
        info = noop;
        warn = noop;
        error = (...args: unknown[]) => logErrors.push(args);
    }
    const sandbox = {
        module,
        IS_DEV: dev,
        IS_REPORTER: reporter,
        IS_COMPANION_TEST: false,
        window: { GLOBAL_ENV: { BUILD_NUMBER: -1 } },
        setTimeout: () => 1,
        clearTimeout: noop,
        require(id: string) {
            switch (id) {
                case "./webpack": return webpack;
                case "@api/PatchVersioning": return { PatchVersioning: { checkAndStore: noop } };
                case "@api/PluginHealth": return { PluginHealth: { recordPatchFailure: noop, clearPatchFailures: noop } };
                case "@api/Settings": return { Settings: { eagerPatches: false } };
                case "@debug/reporterData": return { reporterData: {} };
                case "@debug/Tracer": return {
                    traceFunctionWithResults(_name: string, fn: (...args: unknown[]) => unknown) {
                        traceWrappers++;
                        return (...args: unknown[]) => {
                            traceCalls++;
                            return [fn(...args), 3];
                        };
                    }
                };
                case "@utils/lazy": return { makeLazy: (fn: () => unknown) => fn };
                case "@utils/localStorage": return { localStorage: {} };
                case "@utils/Logger": return { Logger };
                case "@utils/misc": return {};
                case "@utils/patches": return helper.exports;
                case "@utils/startup": return { runAfterFirstRender: noop };
                default: throw new Error(`Unexpected dependency: ${id}`);
            }
        }
    };
    vm.runInNewContext(transformSync(source + "\nexport { patchFactory, runFactoryWithWrap };", { loader: "ts", format: "cjs" }).code, sandbox);
    return { patcher: module.exports, webpack, logErrors, traces: () => ({ wrappers: traceWrappers, calls: traceCalls }) };
}

function initialize(webpack: Webpack) {
    Reflect.apply(webpack._initWebpack, undefined, [Object.assign(() => undefined, { c: {} })]);
}

test("byProps preserves short-circuit, inherited, primitive and empty-filter behavior", () => {
    const { filters } = loadWebpack();
    const first = filters.byProps("a", "b");
    assert.equal(first({ a: 0, b: null }), true);
    assert.equal(first(Object.create({ a: false, b: "" })), true);
    assert.equal(first({ a: undefined, get b() { throw new Error("must short-circuit"); } }), false);
    assert.equal(filters.byProps("length")("hello"), true);
    assert.equal(filters.byProps()(null), true);
    assert.throws(() => filters.byProps("a")(null), { name: "TypeError" });
    assert.equal(Reflect.get(first, "$$vencordFilter"), "byProps");
    assert.deepEqual(Array.from(Reflect.get(first, "$$vencordProps")), ["a", "b"]);
});

test("waitFor finds existing nested exports synchronously and consumes deferred filters once", () => {
    const webpack = loadWebpack();
    const existing = { a: true, b: true };
    const require = Object.assign(() => { }, { c: { "7": { exports: { existing }, loaded: true } } });
    Reflect.apply(webpack._initWebpack, undefined, [require]);
    const calls: unknown[][] = [];
    webpack.waitFor(["a", "b"], (value, id) => calls.push([value, id]));
    assert.deepEqual(calls, [[existing, "7"]]);
    assert.equal(webpack.waitForSubscriptions.size, 0);
    const filter = webpack.filters.byProps("missing");
    const callback = () => { };
    webpack.waitFor(filter, callback);
    assert.equal(webpack.waitForSubscriptions.get(filter), callback);
});

for (const mode of [{ dev: false, reporter: false }, { dev: true, reporter: false }, { dev: false, reporter: true }]) {
    test(`patch replacements preserve order, groups, globals, functions and tracing ${JSON.stringify(mode)}`, () => {
        const { patcher, traces } = loadPatchWebpack(mode);
        patcher.patches.push(
            { plugin: "First", find: "anchor", all: true, replacement: [{ match: /value:1/g, replace: "value:2" }] },
            { plugin: "Rollback", find: "anchor", group: true, replacement: [{ match: /value:2/, replace: "value:9" }, { match: /absent/, replace: "nope" }] },
            { plugin: "Last", find: "anchor", replacement: [{ match: /value:2/, replace: () => "value:3" }] }
        );
        const factory = function (mod: { exports: unknown; }) { mod.exports = { anchor: true, value:1 }; };
        const patched = patcher.patchFactory("1", factory);
        const mod = { exports: undefined as unknown };
        patched(mod);
        assert.equal((mod.exports as { value: number; }).value, 3);
        assert.equal(patcher.patches.length, 1, "non-all patches are consumed, even when their group rolls back");
        const activeTraces = mode.dev || mode.reporter;
        assert.deepEqual(traces(), { wrappers: activeTraces ? 3 : 0, calls: activeTraces ? 4 : 0 });
        assert.equal(patcher.patchTimings.length, mode.reporter ? 4 : 0);
        if (mode.reporter) assert.ok(patcher.patchTimings.every(entry => entry[3] === 3));
    });
}

test("prefilter preserves prefix and overlapping candidates in original patch order", () => {
    const { patcher } = loadPatchWebpack();
    for (const [plugin, find] of [["long", "abcde"], ["prefix", "abc"], ["overlap", "cde"]]) {
        patcher.patches.push({ plugin, find, all: true, replacement: [{ match: /value:(\d+)/, replace: (_match: string, value: string) => `value:${Number(value) + 1}` }] });
    }
    const factory = function (mod: { exports: unknown; }) { mod.exports = { anchor: "abcde abcde abcde abcde", value:0 }; };
    const mod = { exports: undefined as unknown };
    patcher.patchFactory("2", factory)(mod);
    assert.equal((mod.exports as { value: number; }).value, 3);
});

test("release replacement errors still roll back atomic groups", () => {
    const { patcher, logErrors } = loadPatchWebpack();
    patcher.patches.push({
        plugin: "ThrowingGroup", find: "anchor", group: true,
        replacement: [
            { match: /value:1/, replace: "value:2" },
            { match: /value:2/, replace: () => { throw new Error("replacement failed"); } }
        ]
    });
    const factory = function (mod: { exports: unknown; }) { mod.exports = { anchor: true, value:1 }; };
    assert.equal(patcher.patchFactory("throw", factory), factory);
    assert.equal(logErrors.length, 1);
    assert.equal(patcher.patches.length, 0);
});

test("waitForStore shares one name bucket and drains callbacks only once", () => {
    const { patcher, webpack } = loadPatchWebpack();
    initialize(webpack);
    const seen: unknown[] = [];
    webpack.waitForStoreByName("FixtureStore", store => seen.push(store));
    webpack.waitForStoreByName("FixtureStore", store => seen.push(store));
    assert.equal(webpack.waitForStoreSubscriptions.size, 1);
    const store = { getName: () => "FixtureStore" };
    const factory = (mod: { exports: unknown; }) => { mod.exports = { store }; };
    const mod = { exports: undefined as unknown };
    patcher.runFactoryWithWrap(factory, "store", undefined, [mod, {}, undefined]);
    assert.deepEqual(seen, [store, store]);
    assert.equal(webpack.waitForStoreSubscriptions.size, 0);
    patcher.runFactoryWithWrap(factory, "store2", undefined, [mod, {}, undefined]);
    assert.equal(seen.length, 2);
});

test("module listeners and waiters preserve unsubscribe, getter isolation and one-shot delivery", () => {
    const { patcher, webpack } = loadPatchWebpack();
    initialize(webpack);
    const observed: unknown[] = [];
    const unsubscribe = webpack.addModuleListener(value => observed.push(value));
    unsubscribe();
    const pending: unknown[] = [];
    webpack.waitFor(["value", "nested"], value => pending.push(value));
    const nested = { value: 1, nested: true };
    const exports = { nested, get uninitialized() { throw new Error("circular import"); } };
    const factory = (mod: { exports: unknown; }) => { mod.exports = exports; };
    const mod = { exports: undefined as unknown };
    patcher.runFactoryWithWrap(factory, "3", undefined, [mod, {}, undefined]);
    assert.deepEqual(observed, []);
    assert.deepEqual(pending, [nested]);
    assert.equal(webpack.waitForSubscriptions.size, 0);
    patcher.runFactoryWithWrap(factory, "4", undefined, [mod, {}, undefined]);
    assert.equal(pending.length, 1);
});
