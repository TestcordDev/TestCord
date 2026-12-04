/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("esbuild");

const root = path.resolve(__dirname, "../../..");
function load(file, mocks, globals = {}) {
    const loaded = { exports: {} };
    const code = transformSync(readFileSync(path.join(root, file), "utf8"), { loader: "ts", format: "cjs", target: "es2022" }).code;
    vm.runInNewContext(code, {
        module: loaded, exports: loaded.exports, console,
        require(name) { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; },
        ...globals
    }, { filename: file });
    return loaded.exports;
}

function fixture() {
    const timers = [];
    const lazy = load("src/utils/lazy.ts", {}, { setTimeout: fn => timers.push(fn) });
    let available = false;
    let lookups = 0;
    class Store {
        constructor(dispatcher) { this.dispatcher = dispatcher; this.listeners = new Set(); }
        addChangeListener(fn) { this.listeners.add(fn); }
        removeChangeListener(fn) { this.listeners.delete(fn); }
        emitChange() { this.listeners.forEach(fn => fn()); }
    }
    const real = { connectStores() {}, Store, Emitter: {} };
    const decoy = { connectStores() {} };
    const webpack = {
        findByProps(...props) {
            lookups++;
            return [decoy, ...(available ? [real] : [])].find(value => props.every(key => value[key] !== undefined)) ?? null;
        },
        findByPropsLazy(...props) { return lazy.proxyLazy(() => webpack.findByProps(...props)); },
        findByCodeLazy: () => () => {},
        proxyLazyWebpack: lazy.proxyLazy
    };
    const common = load("src/webpack/common/stores.ts", { "@utils/lazy": lazy, "@webpack": webpack, "./internal": { waitForStore() {} } });
    function flushTimers() { while (timers.length) timers.shift()(); }
    flushTimers();
    return { common, real, lazy, webpack, flushTimers, ready() { available = true; }, lookups: () => lookups };
}

test("Flux must resolve the Store namespace, not a connectStores-only decoy", () => {
    const h = fixture(); h.ready();
    assert.equal(h.common.Flux.Store, h.real.Store);
    assert.equal(h.common.Flux.Emitter, h.real.Emitter);
});

test("more than five early misses cannot permanently poison Flux.Store", () => {
    const h = fixture();
    for (let i = 0; i < 8; i++) assert.equal(h.common.Flux.Store, undefined);
    h.ready();
    assert.equal(h.common.Flux.Store, h.real.Store);
    const calls = h.lookups();
    assert.equal(h.common.Flux.Store, h.real.Store);
    assert.equal(h.lookups(), calls, "a successful resolution stays cached");
});

test("actual StrawberryStore recovers after early Flux access and keeps playback controls", () => {
    const h = fixture();
    for (let i = 0; i < 8; i++) void h.common.Flux.Store;
    h.ready();
    const sockets = [];
    class Socket {
        static OPEN = 1;
        constructor(url) { this.url = url; this.readyState = 1; this.events = new Map(); this.sent = []; sockets.push(this); }
        addEventListener(name, fn) { this.events.set(name, fn); }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.closed = true; }
    }
    const settings = { store: { showStrawberryControls: false, showStrawberryLyrics: false, strawberryConnectionMode: "websocket" } };
    const dispatcher = {};
    const { StrawberryStore, stopStrawberryStore } = load("src/testcordplugins/PanelLayout/modules/musicControls/strawberry/StrawberryStore.ts", {
        "@utils/lazy": h.lazy,
        "@utils/Logger": { Logger: class { error() {} } },
        "@webpack": h.webpack,
        "@webpack/common": { Flux: h.common.Flux, FluxDispatcher: dispatcher },
        "../settings": { settings }
    }, { VencordNative: { pluginHelpers: {} }, WebSocket: Socket, setTimeout: fn => 1, clearTimeout() {}, setInterval: () => assert.fail("WebSocket mode must not start native polling"), clearInterval() {} });
    h.flushTimers();
    assert.equal(StrawberryStore.track, null, "the reported lazy class-extension path must initialize");
    assert.equal(StrawberryStore.dispatcher, dispatcher);
    assert.equal(sockets.length, 0, "disabled surfaces stay disconnected");
    settings.store.showStrawberryControls = true;
    StrawberryStore.connect(); StrawberryStore.connect();
    assert.equal(sockets.length, 1);
    const socket = sockets[0]; socket.events.get("open")();
    let changes = 0;
    StrawberryStore.addChangeListener(() => changes++);
    socket.events.get("message")({ data: JSON.stringify({ type: "update", fields: { track: { id: "song", title: "Fixture", artist: "Artist" }, playing: true, volume: 50 } }) });
    assert.equal(StrawberryStore.track.name, "Fixture");
    assert.equal(StrawberryStore.isPlaying, true);
    assert.equal(changes, 1);
    StrawberryStore.setPlaying(false);
    assert.equal(socket.sent.at(-1).action, "pause");
    stopStrawberryStore(); assert.equal(socket.closed, true);
});
