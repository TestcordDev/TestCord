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

const engineSource = readFileSync(new URL("../src/testcordplugins/BadgeSpoofer/engine.ts", import.meta.url), "utf8");
const JOB_KEY = "badge_spoofer_job_v2";
const games = [1, 2, 3].map(id => ({ id: String(id), name: `Game ${id}`, exe: `${id}.exe` }));
const drain = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };

interface EngineHarnessOptions {
    submitEventsImmediately?: (events: any[]) => Promise<unknown>;
    postScienceEvents?: (payload: any) => Promise<{ status: number; }>;
    rendererFallback?: boolean;
}

function createEngineHarness(options: EngineHarnessOptions = {}) {
    const store = new Map<string, any>([["badge_spoofer_cached_games", games]]);
    const restPosts: any[] = [];
    const nativeBatches: any[] = [];
    const fetches: any[] = [];
    const intervals = new Map<number, { fn: () => void; ms: number; }>();
    const timeouts = new Map<number, { fn: () => void; ms: number; }>();
    let timerId = 0;
    let now = 1_800_000_000_000;
    const imports: Record<string, any> = {
        "@api/DataStore": {
            get: async (key: string) => structuredClone(store.get(key)),
            set: async (key: string, value: any) => { store.set(key, structuredClone(value)); },
            del: async (key: string) => { store.delete(key); }
        },
        "@utils/Logger": { Logger: class { info() {} warn() {} error() {} } },
        "@webpack": { findByPropsLazy: (prop: string) => {
            if (prop === "getSuperPropertiesBase64") return { getSuperPropertiesBase64: () => "fixture-props" };
            if (prop === "getAnalyticsToken") return { getAnalyticsToken: () => "fixture-analytics", getToken: () => "fixture-auth", getSessionId: () => "fixture-session" };
            if (prop === "submitEventsImmediately") return { submitEventsImmediately: options.submitEventsImmediately };
            return {};
        } },
        "@webpack/common": {
            ApplicationStreamingStore: { getCurrentUserActiveStream: () => null },
            SelectedChannelStore: { getVoiceChannelId: () => null },
            RTCConnectionStore: { getMediaSessionId: () => null },
            RestAPI: {
                get: async () => { throw new Error("Unexpected REST read"); },
                post: async (request: any) => {
                    assert.equal(request.url, "/activities");
                    restPosts.push(structuredClone(request));
                    return { status: 200, body: { token: `activity-${restPosts.length}` } };
                }
            }
        }
    };
    const module = { exports: {} as any };
    vm.runInNewContext(transformSync(engineSource, { loader: "ts", format: "cjs", target: "es2022" }).code, {
        module, exports: module.exports,
        require: (id: string) => { assert.ok(id in imports, `Unexpected import: ${id}`); return imports[id]; },
        crypto, AbortController, navigator: { language: "en-US" }, Date: { now: () => now },
        setInterval: (fn: () => void, ms: number) => { intervals.set(++timerId, { fn, ms }); return timerId; },
        clearInterval: (id: number) => intervals.delete(id),
        setTimeout: (fn: () => void, ms: number) => { timeouts.set(++timerId, { fn, ms }); return timerId; },
        clearTimeout: (id: number) => timeouts.delete(id),
        VencordNative: { privacy: options.rendererFallback ? {} : { postScienceEvents: async (payload: any) => {
            nativeBatches.push(structuredClone(payload));
            return options.postScienceEvents ? options.postScienceEvents(payload) : { status: 204 };
        } } },
        fetch: async (url: string, request: any) => { fetches.push({ url, ...request }); return { status: 204 }; }
    });
    return {
        engine: module.exports.badgeSpooferEngine, store, restPosts, nativeBatches, fetches, intervals, timeouts,
        advance: (ms: number) => { now += ms; }
    };
}

test("BadgeSpoofer uses the real-time native transport even when NoTrack allows badge analytics", async () => {
    let analyticsCalls = 0;
    const h = createEngineHarness({ submitEventsImmediately: async () => { analyticsCalls++; return { status: 204 }; } });
    await h.engine.init();
    await h.engine.startSpoofing({ count: 2, hours: 1, concurrency: 2 });
    await drain();
    assert.equal(analyticsCalls, 0, "The retired backfill analytics pipeline must not be revived");
    assert.equal(h.nativeBatches.length, 2);
    for (const batch of h.nativeBatches) {
        assert.equal(batch.events.length, 2, "Only launch and initial heartbeat are sent, not future playtime");
        assert.equal(batch.events[1].properties.duration_tracked_ms, 0);
    }
    assert.equal(h.restPosts.length, 2);
    assert.ok(h.restPosts.every(request => request.body.duration === 0 && request.body.token === null));
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
    h.engine.stopSpoofing();
});

test("BadgeSpoofer never replays an ambiguously delivered batch through another transport", async () => {
    const h = createEngineHarness({ postScienceEvents: async () => { throw new Error("Disconnected after sending"); } });
    await h.engine.startSpoofing({ count: 1, hours: 6, concurrency: 1 });
    await drain();
    await h.engine.tick();
    assert.equal(h.nativeBatches.length, 1);
    assert.equal(h.nativeBatches[0].events.length, 2);
    assert.equal(h.fetches.length, 0, "A second transport could duplicate already-delivered events");
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
    assert.equal(h.engine.getPendingJob().incomplete, true);
    h.engine.stopSpoofing();
});

test("BadgeSpoofer uses direct science with an analytics token when NoTrack blocks its analytics pipeline", async () => {
    const h = createEngineHarness({ submitEventsImmediately: async () => { throw new Error("Analytics tracking is disabled by NoTrack"); } });
    await h.engine.startSpoofing({ count: 1, hours: 1, concurrency: 1 });
    await drain();
    assert.equal(h.nativeBatches.length, 1);
    assert.equal(h.nativeBatches[0].token, "fixture-analytics");
    assert.equal(h.nativeBatches[0].events.length, 2);
    assert.equal(h.restPosts[0].body.closed, false);
    h.engine.stopSpoofing();
});

test("BadgeSpoofer cancelSpoofing clears saved/paused jobs and permits a fresh run", async () => {
    const h = createEngineHarness({ postScienceEvents: async () => ({ status: 400 }) });
    await h.engine.startSpoofing({ count: 2, hours: 1, concurrency: 1 });
    await drain();
    await h.engine.tick();
    await drain();
    await h.engine.tick();
    assert.equal(h.engine.hasPendingJob(), true);
    assert.ok(h.store.get(JOB_KEY));
    assert.equal(await h.engine.cancelSpoofing(), true);
    assert.equal(h.engine.hasPendingJob(), false);
    assert.equal(h.store.has(JOB_KEY), false);
    await h.engine.startSpoofing({ count: 1, hours: 1 });
    await drain();
    assert.ok(h.store.get(JOB_KEY), "Cancel must not deadlock subsequent explicit starts");
    h.engine.stopSpoofing();
});

test("BadgeSpoofer mass cancellation interrupts its inter-batch sleep immediately", async () => {
    const h = createEngineHarness();
    const running = h.engine.startMassSpoof();
    await drain();
    assert.equal(h.engine.getMassRunning(), true);
    assert.equal(h.timeouts.size, 1);
    assert.equal([...h.timeouts.values()][0].ms, 1000);
    h.engine.cancelMassSpoof();
    await running;
    assert.equal(h.timeouts.size, 0, "Aborting must remove the timer rather than wait for the delay");
    assert.equal(h.engine.getMassRunning(), false);
    assert.equal(h.restPosts.length, games.length);
    assert.equal(h.engine.getMassState().phase, "open", "Cancellation must not proceed to the close phase");
});

test("BadgeSpoofer starts before deferred init without claiming future playtime", async () => {
    const h = createEngineHarness();
    await h.engine.startSpoofing({ count: 1, hours: 1, concurrency: 1 });
    await drain();
    assert.equal(h.engine.getIsRunning(), true);
    assert.equal(h.engine.getActiveSessions(), 1);
    assert.equal(h.nativeBatches.length, 1);
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
    assert.equal(h.engine.getPendingJob().sessionHours, 1);
    assert.equal(h.engine.getPendingJob().concurrency, 1);
    h.engine.stopSpoofing();
    assert.equal(h.intervals.size, 0);
});

test("BadgeSpoofer reports elapsed activity with chained tokens and credits only completed sessions", async () => {
    const h = createEngineHarness();
    await h.engine.startSpoofing({ count: 1, hours: 1, concurrency: 1 });
    await drain();
    h.advance(30 * 60_000);
    await h.engine.tick();
    assert.equal(h.restPosts[1].body.duration, 1800);
    assert.equal(h.restPosts[1].body.token, "activity-1");
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
    h.advance(30 * 60_000);
    await h.engine.tick();
    assert.equal(h.restPosts[2].body.duration, 1800);
    assert.equal(h.restPosts[2].body.token, "activity-2");
    assert.equal(h.restPosts[2].body.closed, true);
    assert.equal(h.engine.getStats().totalHoursClaimed, 1);
    assert.equal(h.engine.getStats().totalGamesClaimed, 1);
    assert.equal(h.store.has(JOB_KEY), false);
    assert.equal(h.intervals.size, 0);
});

test("BadgeSpoofer resets activity duration after a gap exceeding the protocol grace", async () => {
    const h = createEngineHarness();
    await h.engine.startSpoofing({ count: 1, hours: 2 });
    await drain();
    h.advance(36 * 60_000);
    await h.engine.tick();
    assert.equal(h.restPosts[1].body.duration, 0);
    assert.equal(h.engine.getStats().totalHoursClaimed, 0);
    h.engine.stopSpoofing();
});

test("BadgeSpoofer renderer fallback carries the privacy allowlist marker and valid authorization", async () => {
    const h = createEngineHarness({ rendererFallback: true });
    await h.engine.startSpoofing({ count: 1, hours: 1 });
    await drain();
    assert.equal(h.fetches.length, 1);
    assert.equal(h.fetches[0].headers.authorization, "fixture-auth");
    assert.equal(h.fetches[0].headers["x-badge-spoofer"], "1");
    assert.equal(JSON.parse(h.fetches[0].body).token, "fixture-analytics");
    h.engine.stopSpoofing();
});

test("BadgeSpoofer stop aborts mass backoff without starting more activity requests", async () => {
    const h = createEngineHarness();
    const running = h.engine.startMassSpoof();
    await drain();
    h.engine.stopSpoofing();
    await running;
    assert.equal(h.timeouts.size, 0);
    assert.equal(h.restPosts.length, games.length);
    assert.equal(h.engine.getMassRunning(), false);
});

test("BadgeSpoofer ignores an in-flight activity response from an older generation", async () => {
    let resolveScience!: (response: { status: number; }) => void;
    const h = createEngineHarness({ postScienceEvents: () => new Promise(resolve => { resolveScience = resolve; }) });
    await h.engine.startSpoofing({ count: 1, hours: 1 });
    await drain();
    assert.equal(h.nativeBatches.length, 1);
    h.engine.stopSpoofing();
    h.engine.cancelRequested = false;
    resolveScience({ status: 204 });
    await drain();
    assert.equal(h.restPosts.length, 0, "Old native completion must not start an activity report");
    assert.equal(h.engine.getActiveSessions(), 0);
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
});
