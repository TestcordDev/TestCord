/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

function source(path: string) {
    return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const native = source("src/testcordplugins/uwulock/native.ts");
const waitCode = native.slice(native.indexOf("async function waitAbortable("), native.indexOf("/** Downloads attachments"));
const waitAbortable: (ms: number, signal: AbortSignal) => Promise<void> = runInNewContext(
    `${transformSync(waitCode, { loader: "ts" }).code}\nwaitAbortable;`,
    { setTimeout, clearTimeout }
);

test("uwulock retry waits release abort listeners after success and cancellation", async () => {
    const controller = new AbortController();
    for (let i = 0; i < 5; i++) {
        await waitAbortable(1, controller.signal);
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    }
    const pending = waitAbortable(60_000, controller.signal);
    assert.equal(getEventListeners(controller.signal, "abort").length, 1);
    controller.abort();
    await assert.rejects(pending, /aborted/);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("micquality stop removes connection listeners and restores transport method", () => {
    const mic = source("src/testcordplugins/micquality/index.tsx");
    const state = mic.slice(mic.indexOf("let mediaEngine:"), mic.indexOf("export default definePlugin("));
    const stop = mic.slice(mic.lastIndexOf("    stop() {"), mic.lastIndexOf("});"));
    const code = `${state}\nconst plugin = {${stop}}; ({ onConnection, stop: () => plugin.stop() });`;
    const runtime: { onConnection: (connection: object) => void; stop: () => void; } = runInNewContext(
        transformSync(code, { loader: "ts" }).code,
        { logger: { info() {}, error() {} }, patchTransportOptions() {} }
    );
    const emitter = new EventEmitter();
    const original = () => undefined;
    const connection = { context: "default", mediaEngineConnectionId: "one", conn: { setTransportOptions: original }, emitter };
    for (let i = 0; i < 3; i++) {
        runtime.onConnection(connection);
        assert.equal(emitter.listenerCount("connected"), 1);
        assert.equal(emitter.listenerCount("destroy"), 1);
        assert.notEqual(connection.conn.setTransportOptions, original);
        runtime.stop();
        assert.equal(emitter.listenerCount("connected"), 0);
        assert.equal(emitter.listenerCount("destroy"), 0);
        assert.equal(connection.conn.setTransportOptions, original);
    }
    runtime.onConnection(connection);
    emitter.emit("destroy");
    assert.equal(emitter.listenerCount("connected"), 0);
    assert.equal(emitter.listenerCount("destroy"), 0);
    assert.equal(connection.conn.setTransportOptions, original);
    runtime.stop();
});

test("AutoReplyContent retains only channels with an outstanding latest reply", async () => {
    const auto = source("src/testcordplugins/AutoReplyContent/index.tsx");
    const maps = auto.slice(auto.indexOf("const lastMessageIds:"), auto.indexOf("const PATTERN_STYLE"));
    const helpers = auto.slice(auto.indexOf("function matchesTrigger("), auto.indexOf("function RulesHelp("));
    const handler = auto.slice(auto.indexOf("        MESSAGE_CREATE({"), auto.lastIndexOf("    },\n});"));
    const timers: (() => Promise<void>)[] = [];
    const sent: string[] = [];
    const store = {
        targetUserId: "", channelId: "", channelWhitelist: "", delayMs: 500,
        perUserCooldownMs: 0, perChannelCooldownMs: 0, maxRepliesPerMinute: 20,
        triggerOnSelfMessages: false, triggerOnBotMessages: false
    };
    const runtime: { emit: (event: object) => void; latest: Map<string, string>; } = runInNewContext(
        transformSync(`${maps}\n${helpers}\nconst handlers = {${handler}}; ({ emit: handlers.MESSAGE_CREATE, latest: lastMessageIds });`, { loader: "ts" }).code,
        {
            isPluginRunning: true, settings: { store }, rules: [{ trigger: "hello*", reply: "hi" }],
            PROCESSED_MESSAGE_TTL_MS: 300_000, MAX_PROCESSED_MESSAGE_IDS: 10_000, MAX_DISCORD_MESSAGE_LENGTH: 2000,
            UserStore: { getCurrentUser: () => ({ id: "self" }) }, logger: { error() {} },
            setTimeout: (callback: () => Promise<void>) => { timers.push(callback); return callback; },
            sendMessage: async (channel: string) => { sent.push(channel); }
        }
    );
    let id = 0;
    const emit = (content: string, channel_id: string) => runtime.emit({ message: { id: String(++id), content, channel_id, author: { id: "other" } } });
    for (let i = 0; i < 100; i++) emit("not a trigger", `channel-${i}`);
    assert.equal(runtime.latest.size, 0);
    emit("hello", "cancelled");
    emit("not a trigger", "cancelled");
    await timers.shift()?.();
    assert.deepEqual(sent, []);
    assert.equal(runtime.latest.size, 0);
    emit("hello", "latest");
    emit("hello again", "latest");
    await timers.shift()?.();
    assert.equal(runtime.latest.size, 1);
    await timers.shift()?.();
    assert.deepEqual(sent, ["latest"]);
    assert.equal(runtime.latest.size, 0);
    emit("hello", "filtered");
    store.targetUserId = "someone else";
    await timers.shift()?.();
    assert.deepEqual(sent, ["latest"]);
    assert.equal(runtime.latest.size, 0);
});

test("CrashHandlerEnhanced avoids debug-only memory sampling when logging is off", () => {
    const crash = source("src/testcordplugins/crashHandlerEnhanched/index.ts");
    const monitor = crash.slice(crash.indexOf("function startPerformanceMonitoring()"), crash.indexOf("function isDiscordHookError("));
    const store = { monitorPerformance: true, performanceCheckInterval: 30, logToConsole: false };
    let tick: (() => void) | undefined;
    let samples = 0, safetyChecks = 0, logs = 0, clears = 0;
    const runtime: { start: () => void; stop: () => void; } = runInNewContext(
        transformSync(`let performanceMonitorInterval = null;\n${monitor}\n({ start: startPerformanceMonitoring, stop: stopPerformanceMonitoring });`, { loader: "ts" }).code,
        {
            settings: { store },
            setInterval: (callback: () => void) => { tick = callback; return 1; },
            clearInterval: () => { clears++; },
            checkMemoryUsage: () => { safetyChecks++; },
            getMemoryUsage: () => { samples++; return { usedMB: 1, limitMB: 2 }; },
            CrashHandlerLogger: { info() {}, debug() { logs++; } }
        }
    );
    runtime.start();
    tick?.();
    assert.equal(safetyChecks, 1);
    assert.equal(samples, 0);
    store.logToConsole = true;
    tick?.();
    assert.equal(safetyChecks, 2);
    assert.equal(samples, 1);
    assert.equal(logs, 1);
    runtime.stop();
    assert.equal(clears, 1);
});
