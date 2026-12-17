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

function zipHarness() {
    const requests: Array<{ resolve(value: unknown): void; reject(error: Error): void; }> = [];
    const module = { exports: {} };
    const imports: Record<string, unknown> = {
        "@utils/web": { saveFile() {} },
        "@utils/cacheLimits": { ZIP_CACHE_MAX: 2 },
        fflate: { unzipSync: () => ({ "sample.txt": new Uint8Array([65]) }) }
    };
    vm.runInNewContext(transformSync(readFileSync(new URL("../src/equicordplugins/zipPreview/utils.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports,
        require: (id: string) => { assert.ok(id in imports, `Unexpected import ${id}`); return imports[id]; },
        VencordNative: undefined, URL, Error, Uint8Array,
        fetch: () => new Promise((resolve, reject) => requests.push({ resolve, reject }))
    });
    return {
        api: module.exports as {
            getCachedZip(url: string): { status: string; promise?: Promise<unknown>; };
            clearZipPreviewCache(): void;
        },
        requests
    };
}

const zipResponse = () => ({ ok: true, headers: { get: () => "1" }, arrayBuffer: async () => new ArrayBuffer(1) });

test("clearing ZIP previews cannot be undone by a late successful load", async () => {
    const { api, requests } = zipHarness();
    const old = api.getCachedZip("https://example.test/archive.zip");
    api.clearZipPreviewCache();
    requests[0].resolve(zipResponse());
    await old.promise;
    assert.equal(api.getCachedZip("https://example.test/archive.zip").status, "pending");
    assert.equal(requests.length, 2);
});

test("an old ZIP failure cannot replace a newer pending request", async () => {
    const { api, requests } = zipHarness();
    const old = api.getCachedZip("https://example.test/archive.zip");
    api.clearZipPreviewCache();
    const current = api.getCachedZip("https://example.test/archive.zip");
    requests[0].reject(new Error("Old failure"));
    await assert.rejects(old.promise, /Old failure/);
    assert.equal(api.getCachedZip("https://example.test/archive.zip"), current);
    requests[1].resolve(zipResponse());
    await current.promise;
    assert.equal(api.getCachedZip("https://example.test/archive.zip").status, "resolved");
});

test("an evicted ZIP load does not evict a current cached preview when it finishes", async () => {
    const { api, requests } = zipHarness();
    const old = api.getCachedZip("https://example.test/one.zip");
    const second = api.getCachedZip("https://example.test/two.zip");
    const third = api.getCachedZip("https://example.test/three.zip");
    requests[0].resolve(zipResponse());
    await old.promise;
    assert.equal(api.getCachedZip("https://example.test/two.zip"), second);
    assert.equal(api.getCachedZip("https://example.test/three.zip"), third);
});

function loadPlugin(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
    const module = { exports: {} };
    vm.runInNewContext(transformSync(readFileSync(new URL(path, import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports, console: { info() {}, error() {} },
        require: (id: string) => { assert.ok(id in imports, `Unexpected import ${id}`); return imports[id]; },
        ...globals
    });
    return module.exports as Record<string, unknown>;
}

function customJsHarness() {
    const store = { autoRun: true, script: "await globalThis.wait; return () => globalThis.state.disposed++;" };
    let finish: () => void = () => {};
    const globals = { wait: new Promise<void>(resolve => { finish = resolve; }), disposed: 0 };
    const api = loadPlugin("../src/testcordplugins/CustomJS/index.tsx", {
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@components/Button": {},
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} },
        "@webpack/common": { React: {} }
    }, { ...globals, state: globals }).default as { start(): void; stop(): void; };
    return { api, finish, globals, store };
}

const drain = () => new Promise<void>(resolve => setImmediate(resolve));

test("CustomJS disposes cleanup returned after the plugin was stopped", async () => {
    const { api, finish, globals } = customJsHarness();
    api.start();
    await drain();
    api.stop();
    finish();
    await drain();
    assert.equal(globals.disposed, 1);
    api.stop();
    await drain();
    assert.equal(globals.disposed, 1);
});

test("stopping CustomJS before its first await prevents script execution", async () => {
    const { api, finish, globals } = customJsHarness();
    api.start();
    api.stop();
    finish();
    await drain();
    assert.equal(globals.disposed, 0);
});

test("CustomJS does not lose the replacement script cleanup", async () => {
    const { api, finish, globals, store } = customJsHarness();
    api.start();
    await drain();
    store.script = "return () => globalThis.state.disposed += 10;";
    api.start();
    await drain();
    finish();
    await drain();
    assert.equal(globals.disposed, 1);
    api.stop();
    await drain();
    assert.equal(globals.disposed, 11);
});

test("emoji filtering matches both original passes for every toggle combination", async () => {
    const store = { defaultEmojis: false, serverEmojis: false };
    const allowed = [{ name: "allowed" }, { name: "other" }];
    const api = loadPlugin("../src/equicordplugins/whitelistedEmojis/index.tsx", {
        "./style.css": {},
        "@api/ContextMenu": { addContextMenuPatch() {} },
        "@api/index": { DataStore: { get: async () => allowed } },
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@components/Button": {},
        "@utils/constants": { Devs: {} },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} },
        "@utils/web": {},
        "@webpack/common": {}
    }).default as { start(): Promise<void>; filterEmojis(emojis: unknown[]): unknown[]; };
    await api.start();
    const emojis = [{ name: "allowed" }, { name: "hidden" }, { name: "alias", uniqueName: "allowed" }, { name: "allowed", uniqueName: "hidden" }];
    for (const defaultEmojis of [false, true]) for (const serverEmojis of [false, true]) {
        Object.assign(store, { defaultEmojis, serverEmojis });
        let expected = emojis;
        if (defaultEmojis) expected = expected.filter(e => !("uniqueName" in e) || allowed.some(a => a.name === e.uniqueName));
        if (serverEmojis) expected = expected.filter(e => "uniqueName" in e || allowed.some(a => a.name === e.name));
        assert.deepEqual(Array.from(api.filterEmojis(emojis)), expected);
        if (!defaultEmojis && !serverEmojis) assert.equal(api.filterEmojis(emojis), emojis);
    }
});

test("progress host removes its pending DOM ready callback on cleanup", () => {
    const listeners = new Map<string, () => void>();
    let injections = 0;
    const api = loadPlugin("../src/testcordplugins/bigFileUpload/renderer/components/ProgressHost.tsx", {
        "@webpack/common": {},
        "../../logging": { pluginLogger: { debug() {} } },
        "../progress": { startProgressPolling() {}, stopProgressPolling() {} },
        "./UploadProgressBar": {}
    }, {
        document: {
            readyState: "loading",
            addEventListener: (event: string, fn: () => void) => listeners.set(event, fn),
            removeEventListener: (event: string, fn: () => void) => { if (listeners.get(event) === fn) listeners.delete(event); },
            querySelector: () => { injections++; return null; }
        },
        window: { removeEventListener() {} },
        setInterval: () => 1, clearInterval() {}
    }) as { initProgressBar(): void; cleanupProgressBar(): void; };
    api.initProgressBar();
    assert.equal(listeners.size, 1);
    api.cleanupProgressBar();
    for (const listener of listeners.values()) listener();
    assert.equal(listeners.size, 0);
    assert.equal(injections, 0);
});

test("stopped progress polling ignores a late native reply after restarting", async () => {
    let poll: () => Promise<void> = async () => {};
    let resolve: (value: unknown) => void = () => {};
    const api = loadPlugin("../src/testcordplugins/bigFileUpload/renderer/progress.ts", {
        "../logging": { pluginLogger: { debug() {} } }
    }, {
        VencordNative: { pluginHelpers: { BigFileUpload: { getLatestProgress: () => new Promise(done => { resolve = done; }) } } },
        window: {},
        setInterval: (fn: () => Promise<void>) => { poll = fn; return 1; }, clearInterval() {}
    }) as { startProgressPolling(): void; stopProgressPolling(): void; activeUploads: Map<string, unknown>; };
    api.startProgressPolling();
    const pending = poll();
    api.stopProgressPolling();
    api.startProgressPolling();
    resolve({ uploadId: "stale", percent: 1, loaded: 1 });
    await pending;
    assert.equal(api.activeUploads.size, 0);
});
