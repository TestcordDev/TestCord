/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

const source = (path: string) => process.env.TESTCORD_CORE_BASELINE
    ? execFileSync("git", ["show", `${process.env.TESTCORD_CORE_BASELINE}:src/${path}`], { cwd: new URL("../", import.meta.url), encoding: "utf8" })
    : readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

function loadProfiler() {
    const module = { exports: {} as typeof import("../src/api/PluginProfiler") };
    vm.runInNewContext(transformSync(source("api/PluginProfiler.ts"), { loader: "ts", format: "cjs" }).code, {
        module, WeakRef, performance, setTimeout, clearTimeout,
        require(id: string) {
            if (id === "@utils/Logger") return { Logger: class { warn() { } } };
            if (id === "./RuntimeInterposition") return { RuntimeInterposition: { getActiveHooks: () => [] } };
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    return module.exports;
}

test("plugin stop removes the exact instrumented callbacks registered on first start", () => {
    const file = source("api/PluginManager.ts");
    const start = file.indexOf("export const startPlugin");
    const end = file.indexOf("/**\n * Migrate legacy", start);
    assert.ok(start >= 0 && end > start);
    const { code } = transformSync(file.slice(start, end), { loader: "ts", format: "cjs" });
    const module = { exports: {} as typeof import("../src/api/PluginManager") };
    const registered = new Set<unknown>();
    const noop = () => { };
    const styles = new Map([["fixture.css", { enabled: false }]]);
    const sandbox: Record<string, unknown> = {
        module,
        performance,
        traceFunction: (_name: string, fn: unknown) => fn,
        logger: { info: noop, warn: noop, error: noop, debug: noop },
        PluginProfiler: loadProfiler().PluginProfiler,
        pluginStartTimings: new Map(),
        enabledPluginsSubscribedFlux: false,
        PluginMeta: {},
        FluxDispatcher: {},
        unsubscribePluginFluxEvents: noop,
        removePatchesByPlugin: noop,
        enablePluginAutoStyles: noop,
        disablePluginAutoStyles: noop,
        enableStyle(name: string) {
            const style = styles.get(name);
            assert.ok(style, "managed style remains registered across stop/start");
            style.enabled = true;
        },
        disableStyle(name: string) {
            const style = styles.get(name);
            assert.ok(style);
            style.enabled = false;
        },
        removeStyle: (name: string) => styles.delete(name)
    };
    for (const suffix of ["MessagePreSendListener", "MessagePreEditListener", "MessageClickListener"]) {
        sandbox[`add${suffix}`] = (fn: unknown) => registered.add(fn);
        sandbox[`remove${suffix}`] = (fn: unknown) => registered.delete(fn);
    }
    let accessory: unknown;
    sandbox.addMessageAccessory = (_name: string, fn: unknown) => { accessory = fn; };
    sandbox.removeMessageAccessory = () => { accessory = undefined; };
    vm.runInNewContext(code, sandbox);
    const plugin = {
        name: "Fixture",
        onBeforeMessageSend() { },
        onBeforeMessageEdit() { },
        onMessageClick() { },
        managedStyle: "fixture.css",
        renderMessageAccessory() { }
    };
    for (let i = 0; i < 3; i++) {
        assert.equal(module.exports.startPlugin(plugin), true);
        assert.equal(styles.get("fixture.css")?.enabled, true);
        const subscribed = [...registered].filter(fn => fn !== plugin.renderMessageAccessory);
        assert.equal(subscribed.length, 3);
        assert.equal(module.exports.stopPlugin(plugin), true);
        assert.equal(registered.size, 0, "no stopped callback may remain in MessageEvents");
        assert.equal(styles.get("fixture.css")?.enabled, false);
    }
});

test("removing a context-menu patch releases the combined callback snapshot immediately", () => {
    const module = { exports: {} as typeof import("../src/api/ContextMenu") & {
        getPatches(navId: string): Set<unknown>;
        cachedPatches(): Set<unknown> | null;
    } };
    const code = transformSync(source("api/ContextMenu.ts"), { loader: "ts", format: "cjs" }).code;
    vm.runInNewContext(`${code}\nmodule.exports.getPatches = getPatchesForNavId;\nmodule.exports.cachedPatches = () => combinedMessagePatchesCache;`, {
        module,
        require(id: string) {
            if (id === "@utils/Logger") return { Logger: class { } };
            if (id === "@webpack/common") return {};
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    const patch = () => { };
    const otherPatch = () => { };
    module.exports.addContextMenuPatch("message", patch);
    module.exports.addContextMenuPatch("message-actions", otherPatch);
    assert.equal(module.exports.getPatches("message").size, 2);
    module.exports.removeContextMenuPatch("message", patch);
    assert.equal(module.exports.cachedPatches(), null, "removed callbacks must not survive until another menu opens");
    assert.equal(module.exports.getPatches("message").has(patch), false);
    assert.equal(module.exports.getPatches("message").has(otherPatch), true);
});

test("diagnostic snippets and resolved lazies release temporary callback closures", () => {
    const { code } = transformSync(source("api/PluginProfiler.ts"), { loader: "ts", format: "cjs" });
    const lazyCode = transformSync(source("utils/lazy.ts"), { loader: "ts", format: "cjs" }).code;
    const probe = spawnSync(process.execPath, ["--expose-gc", "--input-type=commonjs", "-e", `
        const assert = require("node:assert/strict");
        const vm = require("node:vm");
        const module = { exports: {} };
        vm.runInNewContext(${JSON.stringify(code)}, {
            module, WeakRef, performance, setTimeout, clearTimeout,
            require(id) {
                if (id === "@utils/Logger") return { Logger: class { warn() {} } };
                if (id === "./RuntimeInterposition") return { RuntimeInterposition: { getActiveHooks: () => [] } };
                throw new Error(id);
            }
        });
        const { rememberSourceSnippet, PluginProfiler } = module.exports;
        let live = () => 42;
        rememberSourceSnippet("Live", "callback", "live", live);
        assert.equal(PluginProfiler.getSourceSnippets("Live")[0].fn, live);
        const lazyModule = { exports: {} };
        vm.runInNewContext(${JSON.stringify(lazyCode)}, { module: lazyModule, exports: lazyModule.exports, console });
        const retainedLazies = [];
        const refs = [(() => {
            const buffer = new Uint8Array(20_000_000);
            const callback = () => buffer;
            rememberSourceSnippet("Collected", "callback", "temporary", callback);
            return [new WeakRef(callback), new WeakRef(buffer)];
        })(), ...["makeLazy", "proxyLazy"].map(kind => (() => {
            const buffer = new Uint8Array(20_000_000);
            const callback = () => { buffer[0]; return { ready: true }; };
            const lazy = kind === "makeLazy"
                ? lazyModule.exports.makeLazy(callback)
                : lazyModule.exports.proxyLazy(callback, 5, true);
            retainedLazies.push(lazy);
            if (kind === "makeLazy") lazy();
            else lazy.ready;
            return [new WeakRef(callback), new WeakRef(buffer)];
        })())].flat();
        (async () => {
            for (let i = 0; i < 10; i++) {
                await new Promise(setImmediate);
                global.gc();
            }
            assert.ok(refs.every(ref => ref.deref() === undefined), "snippet retained callback or buffer");
            assert.equal(PluginProfiler.getSourceSnippets("Collected").length, 0);
            assert.equal(PluginProfiler.getSourceSnippets("Live")[0].fn, live);
        })().catch(error => { console.error(error); process.exitCode = 1; });
    `], { encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr || probe.stdout);
});
