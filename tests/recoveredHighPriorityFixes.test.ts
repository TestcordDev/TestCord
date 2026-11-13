/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";

const root = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), "utf8");
const compile = (code: string) => ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
}).outputText;

function declaration(path: string, name: string): string {
    const text = source(path);
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let result = "";
    function visit(node: ts.Node) {
        if (ts.isFunctionDeclaration(node) && node.name?.text === name) result = node.getText(file);
        ts.forEachChild(node, visit);
    }
    visit(file);
    assert.ok(result, `${name} not found in ${path}`);
    return result.replace(/^export\s+/, "");
}

function method(path: string, name: string): string {
    const text = source(path);
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let result = "";
    function visit(node: ts.Node) {
        if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) result = node.getText(file);
        ts.forEachChild(node, visit);
    }
    visit(file);
    assert.ok(result, `${name} not found in ${path}`);
    return result;
}

test("logger retains failed writes and chained flushes honor backoff", async () => {
    const code = [
        declaration("src/testcordplugins/messageLoggerTestcord/engine.ts", "scheduleFlush"),
        declaration("src/testcordplugins/messageLoggerTestcord/engine.ts", "flushQueuedLogs")
    ].join("\n");
    let now = 0;
    let calls = 0;
    let timer = 0;
    const pendingWrites = new Map([["m1", { message_id: "m1" }]]);
    const pendingDeletes = new Set<string>();
    const flushRetryCounts = new Map<string, number>();
    const Harness = new Function("Date", "applyBatch", "setTimeout", "clearTimeout", "pendingWrites", "pendingDeletes", "flushRetryCounts", `${compile(code)}
        const settings = { store: { batchDelayMs: 1 } };
        const log = { error() {} };
        const FLUSH_RETRY_BASE_MS = 1000;
        let flushTimer;
        let flushCooldownUntil = 0;
        let flushChain = Promise.resolve();
        const flushGeneration = 0;
        const active = true;
        return { flushQueuedLogs, get cooldown() { return flushCooldownUntil; } };
    `);
    const harness = Harness(
        { now: () => now },
        async () => { calls++; throw new Error("idb unavailable"); },
        () => ++timer,
        () => {},
        pendingWrites,
        pendingDeletes,
        flushRetryCounts
    );
    const flush = () => harness.flushQueuedLogs();

    await flush();
    assert.equal(calls, 1);
    assert.equal(pendingWrites.size, 1);
    for (let i = 0; i < 4; i++) await flush();
    assert.equal(calls, 1, "chained calls must not bypass the retry delay");

    for (let attempt = 2; attempt <= 5; attempt++) {
        now = harness.cooldown;
        await flush();
        assert.equal(calls, attempt);
        assert.equal(pendingWrites.size, 1, "persistent failures must not drop the record");
    }
});

test("reentrant causal flush emits queued creates before updates", () => {
    const path = "src/testcordplugins/orchestratorAPI/index.tsx";
    const code = ["dispatchCoalesced", "flushChannelCoalesce", "flushAllCoalesce", "flushCausalDependencies", "maybeCoalesce", "fluxFan"]
        .map(name => declaration(path, name)).join("\n");
    const fluxSubscribers = new Map<string, Set<(event: any) => void>>();
    const pendingCoalesce = new Map();
    const settings = { store: { messageCoalesce: true } };
    const logger = { error() {} };
    const make = new Function("fluxSubscribers", "pendingCoalesce", "settings", "logger", `${compile(code)}
        let coalescingAllowed = true;
        const COALESCE_MS = 50;
        return { fluxFan, pendingCoalesce };
    `);
    const { fluxFan } = make(fluxSubscribers, pendingCoalesce, settings, logger);
    const seen: string[] = [];
    const create = fluxFan("MESSAGE_CREATE");
    const update = fluxFan("MESSAGE_UPDATE");
    fluxSubscribers.set("MESSAGE_CREATE", new Set([(event: any) => {
        seen.push(`create:${event.id}`);
        if (event.id === 1) {
            create({ channelId: "c", id: 2 });
            update({ channelId: "c", id: 2 });
        }
    }]));
    fluxSubscribers.set("MESSAGE_UPDATE", new Set([(event: any) => seen.push(`update:${event.id}`)]));

    create({ channelId: "c", id: 1 });
    assert.deepEqual(seen, ["create:1", "create:2", "update:2"]);
    assert.equal(pendingCoalesce.size, 0);
});

test("science slices credit only complete accepted games and native status zero falls back", async () => {
    const body = method("src/testcordplugins/BadgeSpoofer/engine.ts", "postScienceBatch");
    const Harness = new Function("MAX_EVENTS_PER_BATCH", "VencordNative", "logger", "fetch", `${compile(`class Harness { ${body} }`)}
        const SCIENCE_FALLBACK_URL = "/api/v9/science?source=badge_spoofer";
        return new Harness();
    `);
    const gameEvents = (id: string) => Array.from({ length: 200 }, (_, i) => ({
        type: i === 199 ? "running_game_heartbeat" : "event",
        properties: { game_id: id, final_heartbeat: i === 199 }
    }));
    const events = [...gameEvents("1"), ...gameEvents("2"), ...gameEvents("3")];
    const sizes: number[] = [];
    const native = {
        privacy: {
            postScienceEvents: async (payload: any) => {
                sizes.push(payload.events.length);
                return { status: sizes.length === 1 ? 204 : 429 };
            }
        }
    };
    const harness = Harness(400, native, { warn() {}, error() {} }, async () => { throw new Error("unexpected fallback"); });
    Object.assign(harness, {
        abortController: null,
        cancelRequested: false,
        getAuthToken: () => undefined,
        getSuperPropertiesHeader: () => undefined
    });
    const accepted: string[] = [];
    const status = await harness.postScienceBatch(events, "", async (slice: any[]) => {
        for (const event of slice) if (event.properties.final_heartbeat) accepted.push(event.properties.game_id);
    });
    assert.equal(status, 429);
    assert.deepEqual(sizes, [400, 200]);
    assert.deepEqual(accepted, ["1", "2"]);

    let fellBack = false;
    const fallbackHarness = Harness(
        400,
        { privacy: { postScienceEvents: async () => ({ status: 0 }) } },
        { warn() {}, error() {} },
        async () => { fellBack = true; return { status: 204 }; }
    );
    Object.assign(fallbackHarness, {
        abortController: null,
        cancelRequested: false,
        getAuthToken: () => undefined,
        getSuperPropertiesHeader: () => undefined
    });
    assert.equal(await fallbackHarness.postScienceBatch(gameEvents("4"), "", async () => {}), 204);
    assert.equal(fellBack, true);
});

test("shop route patch accepts jsx, jsxs, and nested props", () => {
    const line = source("src/testcordplugins/TestcordAI/index.tsx").split("\n")
        .find(line => line.includes("match: /\\[(\\i)\\.(\\i)\\.COLLECTIBLES_SHOP"));
    assert.ok(line);
    const literal = line.trim().replace(/^match: /, "").replace(/,$/, "")
        .replaceAll("\\i", "[A-Za-z_$][\\w$]*");
    const pattern = Function(`return ${literal}`)() as RegExp;
    assert.ok(pattern.test("[a.b.COLLECTIBLES_SHOP]:()=>(0,c.jsx)(d,{})"));
    assert.ok(pattern.test("[a.b.COLLECTIBLES_SHOP]:()=>(0,c.jsxs)(d,{options:{enabled:true}})"));
});
