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

function loadSource(path: string, sandbox: object) {
    const code = transformSync(readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")
        .replace(/^import .*;?\r?\n/gm, "")
        .replace(/^export /gm, ""), { loader: "ts" }).code;
    return vm.createContext({ ...sandbox, code });
}

test("gallery pagination releases parent abort listeners after each page", async () => {
    const listeners = new Set<() => void>();
    let aborted = false;
    let pageSignal: AbortSignal | undefined;
    let fail = false;
    const signal = {
        get aborted() { return aborted; },
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener)
    };
    const context = loadSource("testcordplugins/channelGallery/utils/pagination.ts", {
        AbortController, setTimeout, clearTimeout,
        console: { warn() {} },
        Constants: { Endpoints: { MESSAGES: (id: string) => `/channels/${id}/messages` } },
        RestAPI: { get: async ({ signal }: { signal: AbortSignal; }) => {
            pageSignal = signal;
            assert.equal(signal.aborted, aborted);
            if (fail) throw Error("request failed");
            return { body: [{ id: "1" }] };
        } }
    });
    vm.runInContext(context.code, context);
    const fetchPage = vm.runInContext("fetchMessagesPage", context);
    for (let i = 0; i < 25; i++) {
        await fetchPage({ channelId: "1", before: null, limit: 100, signal });
        assert.equal(listeners.size, 0, "settled requests must not retain their controllers");
    }
    fail = true;
    await fetchPage({ channelId: "1", before: null, limit: 100, signal });
    assert.equal(listeners.size, 0);
    aborted = true;
    await fetchPage({ channelId: "1", before: null, limit: 100, signal });
    assert.equal(pageSignal?.aborted, true);
    assert.equal(listeners.size, 0);
});

test("capture enforcement resolves the source index only once per poll", async () => {
    const calls: string[][] = [];
    let sourceIndex: number | null = 8;
    const context = loadSource("equicordplugins/vcPanelSettings/native.ts", {
        promisify: () => async (_file: string, args: string[]) => {
            calls.push(args);
            if (args[3] === "sources") return { stdout: JSON.stringify(sourceIndex === null ? [] : [{ index: sourceIndex, name: "mic" }]) };
            if (args[3] === "source-outputs") return { stdout: JSON.stringify([{ index: 2, source: 4, properties: { "application.name": "WEBRTC VoiceEngine" } }]) };
            return { stdout: "" };
        },
        execFile() {}, console: { log() {} }, clearInterval
    });
    vm.runInContext(context.code, context);
    vm.runInContext('pinnedSourceName = "mic"; pinnedSourceIndex = 4', context);
    await vm.runInContext("enforcePinnedSource()", context);
    assert.equal(calls.filter(args => args[3] === "sources").length, 1);
    assert.equal(calls.filter(args => args[0] === "move-source-output").length, 1);
    calls.length = 0;
    sourceIndex = null;
    await vm.runInContext("enforcePinnedSource()", context);
    assert.equal(calls.filter(args => args[3] === "sources").length, 1);
    assert.equal(vm.runInContext("pinnedSourceName", context), null);
});

test("HotkeyNav cancels its initial channel hint render when stopped", () => {
    const source = readFileSync(new URL("../src/testcordplugins/HotkeyNav/index.tsx", import.meta.url), "utf8");
    const functions = source.slice(source.indexOf("function startChannelObserver()"), source.indexOf("// ─── settings"));
    const timers = new Map<number, () => void>();
    let nextId = 0;
    let renders = 0;
    const context = vm.createContext({
        setTimeout: (fn: () => void) => { timers.set(++nextId, fn); return nextId; },
        clearTimeout: (id: number) => timers.delete(id),
        updateChannelHints: () => renders++,
        exitCategoryState() {},
        document: { querySelector: () => ({}), querySelectorAll: () => [] },
        MutationObserver: class { observe() {} disconnect() {} }
    });
    vm.runInContext(`let channelObserver = null, channelUpdateTimer = null; ${functions}`, context);
    vm.runInContext("startChannelObserver(); stopChannelObserver()", context);
    for (const render of timers.values()) render();
    assert.equal(renders, 0);
    assert.equal(timers.size, 0);
});

test("GIF lookup stops at the matching collection without flattening the library", () => {
    const context = loadSource("equicordplugins/gifCollections/utils/collectionManager.ts", {});
    vm.runInContext(context.code, context);
    vm.runInContext(`
        globalThis.gif = { id: "first" };
        cache_collections = [{ gifs: [gif] }, { get gifs() { throw Error("unneeded library traversal"); } }];
    `, context);
    assert.equal(vm.runInContext('getGifById("first") === gif', context), true);
    vm.runInContext('cache_collections = [{ gifs: [] }, { gifs: [{ id: "last" }] }]', context);
    assert.equal(vm.runInContext('getGifById("last").id', context), "last");
    assert.equal(vm.runInContext('getGifById("missing")', context), undefined);
});
