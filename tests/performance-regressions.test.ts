/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";

import { indexRecords, upsertInPlace } from "../src/testcordplugins/messageLoggerTestcord/mirrorIndex";

const root = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), "utf8");

test("timestamp conversion is copy-on-write", () => {
    const module = { exports: {} as Record<string, unknown> };
    const sandbox = {
        module,
        exports: module.exports,
        console,
        require(id: string) {
            if (id === "@utils/cacheLimits") return { CACHED_MESSAGES_MAX: 100 };
            if (id === "@webpack") {
                return {
                    findLazy: () => function () { },
                    findByCodeLazy: () => (_channel: string, _message: string, embed: unknown) => ({ ...embed as object, sanitized: true })
                };
            }
            if (id === "@webpack/common") return { moment: (value: unknown) => value, UserStore: { getUser: () => undefined } };
            if (id === "./types") return {};
            if (id === "./utils") return { withValidEmbedTimestamps: (value: unknown) => value };
            throw new Error(`Unexpected require: ${id}`);
        }
    };
    const compiled = esbuild.transformSync(source("src/testcordplugins/messageLoggerTestcord/render.ts"), {
        loader: "ts", format: "cjs", target: "es2022"
    }).code;
    vm.runInNewContext(compiled, sandbox);
    const mapTimestamp = module.exports.mapTimestamp as (value: any) => any;
    const original = {
        id: "1",
        channel_id: "c",
        timestamp: "2026-01-01T00:00:00.000Z",
        editedTimestamp: "2026-01-02T00:00:00.000Z",
        embeds: [{ title: "test" }]
    };
    const mapped = mapTimestamp(original);
    assert.notEqual(mapped, original);
    assert.notEqual(mapped.embeds, original.embeds);
    assert.equal(mapped.embeds[0].sanitized, true);
    assert.equal(original.embeds[0].sanitized, undefined);
    assert.equal(original.timestamp, "2026-01-01T00:00:00.000Z");
    assert.equal(original.editedTimestamp, "2026-01-02T00:00:00.000Z");
    assert.equal(Object.prototype.toString.call(mapped.timestamp), "[object Date]");
    assert.equal(Object.prototype.toString.call(mapped.editedTimestamp), "[object Date]");
});

test("raid retries respect server delays without dropping channels", async () => {
    const file = source("src/testcordplugins/testcordosinttoolkit/index.tsx");
    const start = file.indexOf("async function raidLoop");
    const end = file.indexOf("async function resumeRaid", start);
    assert.ok(start >= 0 && end > start);
    const compiled = esbuild.transformSync(file.slice(start, end), { loader: "ts", format: "cjs", target: "es2022" }).code;
    const attempts: string[] = [];
    const waits: number[] = [];
    const deleted: string[] = [];
    const harness = {
        raiding: true,
        settings: { store: { persistentRaid: false } },
        DataStore: {
            set: async () => { throw new Error("persistent state must stay off"); },
            del: async (key: string) => { deleted.push(key); }
        },
        sendRaidContent: async (channelId: string) => {
            attempts.push(channelId);
            if (attempts.length <= 2) throw { status: 403 };
            if (attempts.length === 3) throw { status: 429, body: { retry_after: 2 } };
            if (attempts.length === 4) throw { status: 429, body: { retry_after: 4 } };
            harness.raiding = false;
        },
        logger: { error() { } },
        sleep: async (ms: number) => { waits.push(ms); },
        RAID_STATE_KEY: "raid-test"
    };
    vm.runInNewContext(`${compiled}\nraidLoop(["dead"], "x");`, harness);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts.length, 5);
    assert.ok(attempts.every(channel => channel === "dead"));
    assert.deepEqual(waits, [1000, 1000, 2000, 4000]);
    assert.equal(harness.raiding, false);
    assert.deepEqual(deleted, []);
    assert.ok(file.includes('FluxDispatcher.subscribe("CONNECTION_OPEN", resumeRaid)'));
    assert.ok(file.includes('FluxDispatcher.unsubscribe("CONNECTION_OPEN", resumeRaid)'));
    assert.ok(file.includes("void resumeRaid();"));
    const persistent = file.match(/persistentRaid:\s*\{[\s\S]*?default:\s*(true|false)/);
    assert.equal(persistent?.[1], "true");
});

test("logger mirrors use indexed upserts without rescanning rows", () => {
    const file = source("src/testcordplugins/messageLoggerTestcord/engine.ts");
    const start = file.indexOf("function upsertChannelMirror");
    const end = file.indexOf("function queueRecord", start);
    assert.ok(start >= 0 && end > start);
    const snippet = file.slice(start, end);
    assert.ok(!snippet.includes("findIndex"));
    const compiled = esbuild.transformSync(snippet, { loader: "ts", format: "cjs", target: "es2022" }).code;
    const sandbox = { indexRecords, upsertInPlace, mirrorIndexes: new WeakMap(), result: undefined as unknown };
    vm.runInNewContext(`${compiled}\nresult = upsertChannelMirror;`, sandbox);
    const upsert = sandbox.result as (map: Map<string, any[]>, record: any) => void;
    const rows = [{ message_id: "a", channel_id: "c", content: "old" }];
    const map = new Map([["c", rows]]);
    upsert(map, { message_id: "a", channel_id: "c", content: "new" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, "new");
    upsert(map, { message_id: "b", channel_id: "c", content: "added" });
    assert.equal(rows.length, 2);
    assert.equal(rows[1].message_id, "b");
});

test("profiler listener accounting does not strongly retain event targets", () => {
    const file = source("src/api/PluginProfiler.ts");
    assert.ok(!file.includes("activeListeners: Set<"));
    assert.ok(!file.includes("metrics.activeListeners"));
    assert.ok(file.includes("listenerCountByPlugin.get(pluginName) ?? 0"));
});

function loadProfiler() {
    let now = 0;
    const module = { exports: {} as typeof import("../src/api/PluginProfiler") };
    const { code } = esbuild.transformSync(source("src/api/PluginProfiler.ts"), { loader: "ts", format: "cjs" });
    vm.runInNewContext(code, {
        module,
        performance: { now: () => now },
        setTimeout: () => 1,
        clearTimeout() { },
        require(id: string) {
            if (id === "@utils/Logger") return { Logger: class { warn() { } } };
            if (id === "./RuntimeInterposition") return { RuntimeInterposition: { getActiveHooks: () => [] } };
            throw new Error(`Unexpected require: ${id}`);
        }
    });
    return { ...module.exports, advance: (ms: number) => { now += ms; } };
}

test("impact uses callback and spike rates rather than accumulating with session length", () => {
    const { calculateImpactScore } = loadProfiler();
    const oneMinute = calculateImpactScore(240, 1, 40, 60_000);
    assert.equal(calculateImpactScore(2_400, 10, 40, 600_000), oneMinute);
    assert.equal(calculateImpactScore(240, 1, 40, 1_000), oneMinute);
    assert.ok(calculateImpactScore(480, 1, 40, 60_000) > oneMinute);
    assert.ok(calculateImpactScore(240, 3, 40, 60_000) > oneMinute);
    assert.ok(calculateImpactScore(240, 1, 120, 60_000) > oneMinute);
    assert.equal(calculateImpactScore(30_000, 500, 2_000, 60_000), 100);
});

test("idle resources remain visible without increasing lag impact", () => {
    const { PluginProfiler } = loadProfiler();
    for (let i = 0; i < 9; i++) PluginProfiler.registerInterval("IdlePlugin", i);
    const profile = PluginProfiler.getProfile("IdlePlugin", "session");
    assert.equal(profile.activeResources, 9);
    assert.equal(profile.impactScore, 0);
});

test("whole session retains startup stalls and uses elapsed time since reset", () => {
    const { PluginProfiler, calculateImpactScore, advance } = loadProfiler();
    PluginProfiler.profileExecution("TestPlugin", "start", () => advance(120));
    advance(600_000 - 120);

    assert.equal(PluginProfiler.getProfile("TestPlugin").impactScore, 0);
    const session = PluginProfiler.getProfile("TestPlugin", "session");
    assert.equal(session.totalCpuTimeMs, 120);
    assert.equal(session.sessionAgeSeconds, 600);
    assert.equal(session.impactScore, calculateImpactScore(120, 1, 120, 600_000));
    assert.ok(session.impactScore > 15);

    PluginProfiler.resetMetrics();
    PluginProfiler.profileExecution("TestPlugin", "interval", () => advance(60));
    assert.equal(
        PluginProfiler.getProfile("TestPlugin", "session").impactScore,
        PluginProfiler.getProfile("TestPlugin").impactScore
    );
});

test("plugin stop failures still run managed cleanup", () => {
    const file = source("src/api/PluginManager.ts");
    const start = file.indexOf("export const stopPlugin");
    const end = file.indexOf("/**\n * Migrate legacy", start);
    assert.ok(start >= 0 && end > start);
    const snippet = file.slice(start, end).replace("export const stopPlugin", "const stopPlugin");
    const compiled = esbuild.transformSync(snippet, { loader: "ts", format: "cjs", target: "es2022" }).code;
    const calls: string[] = [];
    const sandbox = {
        traceFunction: (_name: string, fn: unknown) => fn,
        logger: { info() { }, warn() { }, error() { }, debug() { } },
        PluginProfiler: { profileExecution: (_name: string, _category: string, fn: () => unknown) => fn() },
        PluginHealth: { recordRuntimeError() { } },
        FluxDispatcher: {},
        unsubscribePluginFluxEvents: () => { calls.push("flux"); },
        removePatchesByPlugin: () => { calls.push("patches"); },
        unregisterCommand: (name: string) => { calls.push(`command:${name}`); },
        PluginMeta: { Broken: { folderName: "src/testcordplugins/Broken" } },
        disablePluginAutoStyles: (folder: string) => { calls.push(`autoStyles:${folder}`); },
        removeMessagePreSendListener: () => { calls.push("preSend"); },
        result: undefined as unknown
    };
    vm.runInNewContext(`${compiled}\nresult = stopPlugin;`, sandbox);
    const stopPlugin = sandbox.result as (plugin: any) => boolean;
    const plugin = {
        name: "Broken",
        started: true,
        stop() { throw new Error("stop failed"); },
        commands: [{ name: "broken" }],
        onBeforeMessageSend() { }
    };
    assert.equal(stopPlugin(plugin), false);
    assert.equal(plugin.started, false);
    assert.deepEqual(calls, ["patches", "command:broken", "flux", "autoStyles:src/testcordplugins/Broken", "preSend"]);
});
