/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";

import { transformSync } from "esbuild";

const require = createRequire(import.meta.url);
const fixtureSource = `#!${process.execPath}
const fs = require("node:fs"), net = require("node:net"), path = require("node:path");
const root = process.env.TC_IDLE_FIXTURE, mode = process.env.TC_IDLE_MODE;
const socketPath = process.env.WAYAFKNEXT_SOCKET_PATH;
const trace = value => fs.appendFileSync(path.join(root, "trace"), JSON.stringify(value) + "\\n");
let client, watch, elapsed = 0, status = false, notifs = false;
function send(value) { if (client && !client.destroyed) client.write(typeof value === "string" ? value : JSON.stringify(value) + "\\n"); }
const monitor = net.createServer(socket => {
    client = socket;
    let buffer = "";
    socket.on("data", data => {
        buffer += data;
        let i;
        while ((i = buffer.indexOf("\\n")) !== -1) {
            const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
            const cmd = JSON.parse(line); trace({ command: cmd });
            if (cmd.StartWatch) {
                watch = cmd.StartWatch;
                if (mode === "stall") continue;
                if (mode === "malformed") { send("not JSON\\n"); continue; }
                if (mode === "pre") send({ WatchEvent: { StatusIdle: true } });
                setTimeout(() => send({ WatchStarted: mode === "wrong" ? { status_mins: 99, notifs_mins: 99 } : watch }), mode === "pre" ? 150 : 10);
            }
            if ("Quit" in cmd) process.exit(0);
        }
    });
    socket.on("error", () => {});
});
monitor.listen(socketPath, () => trace({ pid: process.pid, socketPath, directory: path.dirname(socketPath) }));
fs.rmSync(path.join(root, "control"), { force: true });
net.createServer(socket => {
    let data = "";
    socket.on("data", chunk => {
        data += chunk;
        if (!data.includes("\\n")) return;
        const cmd = JSON.parse(data);
        if (cmd.send !== undefined) send(cmd.send);
        if (cmd.advance !== undefined && watch) {
            elapsed += cmd.advance;
            if (!status && elapsed >= watch.status_mins) { status = true; send({ WatchEvent: { StatusIdle: true } }); }
            if (!notifs && elapsed >= watch.notifs_mins) { notifs = true; send({ WatchEvent: { NotifsIdle: true } }); }
        }
        if (cmd.resume) { elapsed = 0; status = notifs = false; send({ WatchEvent: { StatusIdle: false } }); send({ WatchEvent: { NotifsIdle: false } }); }
        if (cmd.disconnect) client.destroy();
        socket.end("ok\\n");
        if (cmd.die) setTimeout(() => process.exit(3), 10);
    });
}).listen(path.join(root, "control"));
process.on("SIGTERM", () => { trace({ terminated: true }); process.exit(0); });
`;

async function until(check, message = "condition", timeout = 3500) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        if (check()) return;
        await delay(20);
    }
    assert.fail(`Timed out waiting for ${message}`);
}

function loadSource(file, imports, extra = {}) {
    const module = { exports: {} };
    const { code } = transformSync(readFileSync(new URL(file, import.meta.url), "utf8"), { loader: "ts", format: "cjs", target: "es2022" });
    vm.runInNewContext(code, {
        module, exports: module.exports, Buffer, setTimeout, clearTimeout, queueMicrotask,
        require: name => name in imports ? imports[name] : require(name), ...extra
    }, { filename: file });
    return module.exports;
}

let nextId = 100;
function fixture(mode = "normal", overrides = {}) {
    let expireHeartbeat;
    const root = mkdtempSync(join(tmpdir(), "idle-check-"));
    const executable = join(root, "monitor");
    writeFileSync(executable, fixtureSource, { mode: 0o700 });
    const digest = createHash("sha256").update(fixtureSource).digest("hex");
    const lifecycle = new EventEmitter();
    const native = loadSource("native.ts", {}, { setTimeout(callback, ms) {
        if (ms === 15000) expireHeartbeat = callback;
        return setTimeout(callback, ms);
    }, process: {
        platform: "linux", arch: process.arch, getuid: () => process.getuid(),
        env: { ...process.env, XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "fixture", TC_IDLE_FIXTURE: root, TC_IDLE_MODE: mode },
        once: lifecycle.once.bind(lifecycle)
    } });
    const sender = Object.assign(new EventEmitter(), { id: nextId++ });
    const event = { sender };
    const state = { idle: false, afk: false };
    const actions = [];
    const notices = { noticesQueue: [], currentNotice: undefined,
        popNotice() { this.currentNotice = undefined; },
        showNotice(notice) { notices.noticesQueue.push(notice); }
    };
    let configured;
    const bridge = {
        startMonitor: async request => native.startMonitor(event, request),
        pollMonitor: async token => native.pollMonitor(event, token),
        stopMonitor: async token => native.stopMonitor(event, token)
    };
    const plugin = loadSource("index.ts", {
        "@api/Notices": notices,
        "@api/Settings": { definePluginSettings(def) {
            configured = { def, store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) };
            return configured;
        } },
        "@utils/constants": { Devs: { newwares: { name: "fixture", id: 0n } } },
        "@utils/types": { __esModule: true, default: value => value, OptionType: { SLIDER: 1, BOOLEAN: 2, STRING: 3 }, makeRange: (min, max, step) => Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step) },
        "@webpack/common": {
            FluxDispatcher: { dispatch(action) { actions.push(action); if (action.type === "IDLE") state.idle = action.idle; if (action.type === "AFK") state.afk = action.afk; } },
            IdleStore: { isIdle: () => state.idle, isAFK: () => state.afk },
            SelfPresenceStore: { getStatus: () => "online" }, useStateFromStores: (_stores, read) => read()
        }
    }, { IS_WEB: false, VencordNative: { pluginHelpers: { CustomIdle: bridge } } }).default;
    Object.assign(configured.store, { enableDetection: true, monitorPath: executable, monitorSha256: digest, remainInIdle: false, idleTimeout: 5, pushNotificationsTimeout: 2 }, overrides);
    function trace() {
        return existsSync(join(root, "trace")) ? readFileSync(join(root, "trace"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
    }
    async function command(value) {
        await until(() => existsSync(join(root, "control")), "fixture control socket");
        await new Promise((resolve, reject) => {
            const socket = createConnection(join(root, "control"));
            socket.once("connect", () => socket.write(JSON.stringify(value) + "\n"));
            socket.once("data", () => { socket.destroy(); resolve(); });
            socket.once("error", reject);
        });
    }
    function dead(pid) { try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; } }
    async function close() {
        plugin.stop();
        sender.emit("destroyed");
        await delay(550);
        for (const entry of trace().filter(entry => entry.pid)) {
            assert.ok(dead(entry.pid), "fixture child was reaped");
            assert.ok(!existsSync(entry.directory), "private socket directory was removed");
        }
        assert.equal(sender.listenerCount("destroyed"), 0);
        assert.equal(sender.listenerCount("render-process-gone"), 0);
        assert.equal(sender.listenerCount("did-start-navigation"), 0);
        rmSync(root, { recursive: true, force: true });
    }
    return { root, executable, digest, native, bridge, sender, event, state, actions, notices, plugin, settings: configured, command, trace, dead, close, expireHeartbeat: () => expireHeartbeat() };
}

const request = f => ({ executable: f.executable, sha256: f.digest, statusTimeout: 5, pushTimeout: 2 });

test("off defaults preserve local idle and absent/unverified executables cannot take over", async () => {
    const f = fixture("normal", { enableDetection: false, remainInIdle: true, idleTimeout: 10 });
    try {
        assert.equal(f.settings.def.enableDetection.default, false);
        assert.equal(f.settings.def.idleTimeout.default, 10);
        assert.equal(f.settings.def.remainInIdle.default, true);
        f.plugin.start();
        await delay(30);
        assert.equal(f.plugin.getIdleTimeout(), 600000);
        assert.equal(f.plugin.useSystemIdle(), false);
        assert.equal(f.trace().length, 0);
        f.state.idle = true;
        f.plugin.handleOnline();
        assert.equal(f.state.idle, true);
        f.notices.noticesQueue[0].callback();
        assert.equal(f.state.idle, false);
        for (const invalid of [null, { ...request(f), executable: "echo hello" }, { ...request(f), pushTimeout: -1 }, { ...request(f), statusTimeout: NaN }, { ...request(f), sha256: "123" }])
            assert.match(f.native.startMonitor(f.event, invalid).error, /Invalid/);
        assert.match(f.native.startMonitor(f.event, { ...request(f), sha256: "0".repeat(64) }).error, /SHA256/);
        chmodSync(f.executable, 0o777);
        assert.match(f.native.startMonitor(f.event, request(f)).error, /regular executable/);
        chmodSync(f.executable, 0o700);
        f.settings.store.monitorPath = join(f.root, "absent");
        f.settings.store.enableDetection = true;
        await f.settings.def.enableDetection.onChange();
        assert.equal(f.plugin.useSystemIdle(), false);
        assert.equal(f.plugin.getIdleTimeout(), 600000);
        assert.ok(f.notices.noticesQueue.some(notice => notice.message.includes("could not be verified")));
        assert.equal(f.trace().length, 0);
    } finally { await f.close(); }
});

test("StartWatch handshake gates takeover and separate timeout crossings drive presence and push", async () => {
    const f = fixture("pre");
    try {
        f.plugin.start();
        await until(() => f.trace().some(entry => entry.command), "StartWatch");
        assert.equal(f.plugin.useSystemIdle(), false);
        assert.equal(f.state.idle, false, "pre-ack StatusIdle is ignored");
        await until(() => f.plugin.useSystemIdle(), "verified watch");
        assert.equal(f.state.idle, false);
        assert.equal(f.plugin.getIdleTimeout(), Infinity);
        const watch = f.trace().find(entry => entry.command).command.StartWatch;
        assert.deepEqual(watch, { status_mins: 5, notifs_mins: 2 });
        f.plugin.handleOnline();
        assert.equal(f.notices.noticesQueue.length, 0, "Discord activity does not override a live system source");
        await f.command({ advance: 2 });
        await until(() => f.state.afk, "push timeout");
        assert.equal(f.state.idle, false);
        await f.command({ advance: 3 });
        await until(() => f.state.idle, "presence timeout");
        await f.command({ resume: true });
        await until(() => !f.state.idle && !f.state.afk, "resume");
        f.plugin.stop();
        assert.equal(f.plugin.useSystemIdle(), false);
        assert.equal(f.plugin.getIdleTimeout(), 300000);
        await until(() => f.trace().some(entry => entry.command && "Quit" in entry.command), "graceful Quit");
        assert.ok(f.trace().some(entry => entry.command && "StopWatch" in entry.command));
    } finally { await f.close(); }
});

test("remainInIdle, notice Exit and manual Online suppress duplicate idle until the next activity cycle", async () => {
    const f = fixture("normal", { remainInIdle: true });
    try {
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "watch");
        await f.command({ advance: 5 });
        await until(() => f.state.idle, "idle");
        await f.command({ resume: true });
        await until(() => f.notices.noticesQueue.length === 1, "remain-idle notice");
        assert.equal(f.state.idle, true);
        f.notices.noticesQueue[0].callback();
        assert.equal(f.state.idle, false);
        assert.equal(f.notices.noticesQueue.length, 0);
        await f.command({ advance: 5 });
        await until(() => f.state.idle, "next idle cycle");
        f.plugin.handleStatusSelection("online");
        assert.equal(f.state.idle, false);
        await f.command({ send: { WatchEvent: { StatusIdle: true } } });
        await delay(300);
        assert.equal(f.state.idle, false, "duplicate true does not undo manual exit");
        await f.command({ resume: true });
        await delay(300);
        await f.command({ advance: 5 });
        await until(() => f.state.idle, "idle after resume");
        f.plugin.handleStatusSelection("dnd");
        f.state.idle = false;
        await f.command({ send: { WatchEvent: { StatusIdle: true } } });
        await delay(300);
        assert.equal(f.state.idle, false, "manual status change is respected");
    } finally { await f.close(); }
});

test("always-push overrides resume and reconnect, disabled status does not disable independent push", async () => {
    const f = fixture("normal", { idleTimeout: 0, pushNotificationsTimeout: 2, alwaysSendPushNotifications: true });
    try {
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle() && f.state.afk, "always-push");
        await f.command({ advance: 60 });
        await delay(300);
        assert.equal(f.state.idle, false, "zero keeps auto-idle disabled");
        await f.command({ resume: true });
        await delay(300);
        assert.equal(f.state.afk, true);
        f.state.afk = false;
        f.plugin.flux.CONNECTION_OPEN();
        await delay(10);
        assert.equal(f.state.afk, true);
        f.settings.store.alwaysSendPushNotifications = false;
        await f.settings.def.alwaysSendPushNotifications.onChange();
        await until(() => f.plugin.useSystemIdle(), "reconfigured watch");
        assert.equal(f.state.afk, false);
        await f.command({ advance: 2 });
        await until(() => f.state.afk, "independent push with status disabled");
        assert.equal(f.state.idle, false);
        f.plugin.stop();
        assert.equal(f.state.afk, false, "previous AFK restored on stop");
    } finally { await f.close(); }
});

test("both zero disables timed push and idle; fractional existing timeouts round up for u64 monitor protocol", async () => {
    const f = fixture("normal", { idleTimeout: 0, pushNotificationsTimeout: 0 });
    try {
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "watch");
        await f.command({ advance: 60 });
        await delay(300);
        assert.equal(f.state.idle, false);
        assert.equal(f.state.afk, false);
        f.settings.store.idleTimeout = 5.5;
        await f.settings.def.idleTimeout.onChange();
        await until(() => f.plugin.useSystemIdle(), "fractional watch");
        const starts = f.trace().filter(entry => entry.command?.StartWatch);
        assert.deepEqual(starts.at(-1).command.StartWatch, { status_mins: 6, notifs_mins: 6 });
    } finally { await f.close(); }
});

test("death, socket failure and invalid protocol restore fallback and reap only the owned child", async () => {
    for (const control of [{ die: true }, { disconnect: true }, { send: { WatchStopped: null } }, { send: { WatchEvent: { StatusIdle: "true" } } }, { send: "x".repeat(4097) }]) {
        const f = fixture();
        try {
            f.plugin.start();
            await until(() => f.plugin.useSystemIdle(), "watch");
            await f.command({ advance: 5 });
            await until(() => f.state.idle && f.state.afk, "idle and AFK");
            await f.command(control);
            await until(() => !f.plugin.useSystemIdle(), "fallback");
            assert.equal(f.state.idle, false);
            assert.equal(f.state.afk, false);
            assert.equal(f.plugin.getIdleTimeout(), 300000);
            assert.ok(f.notices.noticesQueue.some(notice => notice.message.includes("Normal Discord idle detection")));
        } finally { await f.close(); }
    }
});

test("wrong, malformed or stalled handshakes never hijack idle", async () => {
    for (const mode of ["wrong", "malformed", "stall"]) {
        const f = fixture(mode, { alwaysSendPushNotifications: true });
        try {
            f.plugin.start();
            await until(() => f.notices.noticesQueue.some(notice => notice.message.includes("Normal Discord idle detection")), mode, 6500);
            assert.equal(f.plugin.useSystemIdle(), false);
            assert.equal(f.state.idle, false);
            assert.equal(f.state.afk, false);
        } finally { await f.close(); }
    }
});

test("stale IPC replies after stop/reconfigure cannot activate or stop a replacement session", async () => {
    const f = fixture();
    try {
        const nativeStart = f.bridge.startMonitor;
        let release;
        f.bridge.startMonitor = async value => {
            const result = await nativeStart(value);
            await new Promise(resolve => { release = resolve; });
            return result;
        };
        f.plugin.start();
        await until(() => Boolean(release), "pending start reply");
        f.plugin.stop();
        assert.equal(f.plugin.useSystemIdle(), false);
        f.bridge.startMonitor = nativeStart;
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "replacement session");
        release();
        await delay(100);
        assert.equal(f.plugin.useSystemIdle(), true, "late start reply cannot stop its replacement");
        const oldPoll = f.bridge.pollMonitor;
        let finishPoll;
        f.bridge.pollMonitor = async token => {
            const snapshot = await oldPoll(token);
            return new Promise(resolve => { finishPoll = () => resolve({ ...snapshot, ready: true, events: [{ StatusIdle: true }] }); });
        };
        await until(() => Boolean(finishPoll), "delayed poll");
        f.plugin.stop();
        finishPoll();
        await delay(100);
        assert.equal(f.plugin.useSystemIdle(), false);
        assert.equal(f.state.idle, false);
    } finally { await f.close(); }
});

test("heartbeat expiry and stop preserve retained idle and manual AFK changes", async () => {
    const f = fixture("normal", { remainInIdle: true });
    try {
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "watch");
        await f.command({ advance: 5 });
        await until(() => f.state.idle && f.state.afk, "idle");
        f.state.afk = false;
        f.plugin.stop();
        assert.equal(f.state.idle, true, "remainInIdle survives stopping detection");
        assert.equal(f.state.afk, false, "manual AFK change is not overwritten");
        f.plugin.handleStatusSelection("online");
        assert.equal(f.state.idle, false);
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "new watch");
        f.expireHeartbeat();
        await until(() => !f.plugin.useSystemIdle(), "heartbeat fallback");
    } finally { await f.close(); }
});

test("native sessions bind tokens to owners and clean up navigation, crashes and window destruction", async () => {
    for (const lifecycleEvent of ["destroyed", "render-process-gone", "did-start-navigation"]) {
        const f = fixture();
        try {
            const snapshot = f.native.startMonitor(f.event, request(f));
            await until(() => f.native.pollMonitor(f.event, snapshot.session).ready, "native ready");
            const other = { sender: Object.assign(new EventEmitter(), { id: 9999 }) };
            f.native.stopMonitor(other, snapshot.session);
            assert.equal(f.native.pollMonitor(f.event, snapshot.session).ready, true);
            assert.match(f.native.pollMonitor(other, snapshot.session).error, /no longer/);
            if (lifecycleEvent === "did-start-navigation") {
                f.sender.emit(lifecycleEvent, {}, "fixture", true, true);
                assert.equal(f.native.pollMonitor(f.event, snapshot.session).ready, true, "in-page navigation keeps monitor");
                f.sender.emit(lifecycleEvent, {}, "fixture", false, true);
            } else f.sender.emit(lifecycleEvent);
            assert.match(f.native.pollMonitor(f.event, snapshot.session).error, /no longer/);
            await until(() => f.trace().filter(entry => entry.pid).every(entry => f.dead(entry.pid)), "owned monitor exit");
        } finally { await f.close(); }
    }
});

test("actual guarded dispatch replacements preserve Discord behavior until system watch is ready", async () => {
    const f = fixture("pre");
    try {
        const idle = f.plugin.patches[0].replacement.at(-1);
        const afk = f.plugin.patches[1].replacement;
        const normalize = expression => new RegExp(expression.source.replaceAll("\\i", "[A-Za-z_$][\\w$]*"), expression.flags);
        const source = 'a.b.dispatch({type:"IDLE",idle:!0,idleSince:t}),a.b.dispatch({type:"AFK",afk:!0}),a.b.dispatch({type:"AFK",afk:!1})';
        const patched = source.replace(normalize(idle.match), idle.replace).replace(normalize(afk.match), afk.replace).replaceAll("$self", "plugin");
        const dispatches = [];
        const run = () => vm.runInNewContext(patched, { plugin: f.plugin, t: 1, a: { b: { dispatch: value => dispatches.push(value) } } });
        run(); assert.equal(dispatches.length, 3);
        f.plugin.start();
        await until(() => f.plugin.useSystemIdle(), "watch");
        run(); assert.equal(dispatches.length, 3, "guard suppresses both AFK and IDLE only after ack");
        f.plugin.stop();
        run(); assert.equal(dispatches.length, 6);
    } finally { await f.close(); }
});
