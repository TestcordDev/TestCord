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

interface EngineHarnessOptions {
    submitEventsImmediately?: (events: any[], trackingUrl?: string) => Promise<unknown>;
    noTrackBlockedStub?: boolean;
    postScienceEvents?: (payload: any, token?: string, cookie?: string, superProps?: string) => Promise<{ status: number; body?: any; error?: string; }>;
    onSleepScheduled?: (ms: number) => void;
}

function createEngineHarness(options: EngineHarnessOptions = {}) {
    const { code } = transformSync(engineSource, {
        loader: "ts",
        format: "cjs",
        target: "es2022"
    });

    const store = new Map<string, any>();
    const dataStore = {
        get: async (key: string) => store.get(key),
        set: async (key: string, value: any) => { store.set(key, structuredClone(value)); },
        del: async (key: string) => { store.delete(key); }
    };

    const restPosts: any[] = [];
    const restApi = {
        get: async (opts: { url: string; }) => {
            if (opts.url.includes("with_analytics_token")) {
                return { status: 200, body: { analytics_token: "test-analytics-token" } };
            }
            return { status: 200, body: { badges: [] } };
        },
        post: async (opts: { url: string; body: any; }) => {
            restPosts.push(opts);
            return { status: 204 };
        }
    };

    const analyticsTrackingStore = options.noTrackBlockedStub
        ? {
            requestDrain() { },
            async submitEventsImmediately() {
                throw {
                    ok: false,
                    status: 500,
                    body: { message: "Analytics tracking is disabled by NoTrack", code: 0 }
                };
            }
        }
        : {
            requestDrain() { },
            submitEventsImmediately: options.submitEventsImmediately
        };

    const lazyModules: Record<string, any> = {
        submitEventsImmediately: analyticsTrackingStore,
        getStreamerActiveStreamMetadata: { getStreamerActiveStreamMetadata: () => null },
        getMediaEngine: { getMediaEngine: () => ({ getDesktopSource: async () => "screen:0:0" }) },
        getToken: { getToken: () => "test-auth-token" },
        getSuperPropertiesBase64: { getSuperPropertiesBase64: () => "test-super-props" }
    };

    const wrappedSetTimeout = (fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
        if (typeof ms === "number" && ms >= 10_000) {
            options.onSleepScheduled?.(ms);
        }
        return setTimeout(fn, ms, ...args);
    };

    const mod: { exports: any; } = { exports: {} };
    const req = (id: string) => {
        if (id === "@api/DataStore") return dataStore;
        if (id === "@utils/Logger") return { Logger: class { info() { } warn() { } error() { } debug() { } } };
        if (id === "@webpack") {
            return {
                findByPropsLazy: (...props: string[]) => lazyModules[props[0]] ?? {}
            };
        }
        if (id === "@webpack/common") {
            return {
                ChannelActions: { selectVoiceChannel: () => { } },
                ChannelStore: { getChannel: () => null },
                FluxDispatcher: { dispatch: () => { } },
                GuildChannelStore: { getVocalChannelIds: () => [] },
                GuildStore: { getGuilds: () => ({}) },
                PermissionsBits: { CONNECT: 1n, STREAM: 2n },
                PermissionStore: { can: () => true },
                RestAPI: restApi,
                RTCConnectionStore: { getMediaSessionId: () => null },
                SelectedChannelStore: { getVoiceChannelId: () => null },
                UserStore: { getCurrentUser: () => ({ id: "1" }) },
                VoiceStateStore: { getVoiceStatesForChannel: () => ({}) }
            };
        }
        throw new Error(`Unexpected import: ${id}`);
    };

    const bypassCalls: boolean[] = [];
    const globalObj: Record<string, any> = {
        console,
        crypto,
        Date,
        Math,
        Set,
        Map,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Promise,
        Error,
        AbortController,
        setTimeout: wrappedSetTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        fetch: async () => ({
            ok: true,
            status: 200,
            json: async () => [
                { id: "1001", name: "Game One", executables: [{ os: "win32", name: "one.exe" }] },
                { id: "1002", name: "Game Two", executables: [{ os: "win32", name: "two.exe" }] },
                { id: "1003", name: "Game Three", executables: [{ os: "win32", name: "three.exe" }] }
            ]
        }),
        VencordNative: {
            privacy: {
                setBadgeSpooferBypass: (active: boolean) => {
                    bypassCalls.push(active);
                    return active;
                },
                postScienceEvents: options.postScienceEvents
            }
        }
    };
    globalObj.globalThis = globalObj;

    vm.runInNewContext(`(function(exports, require, module){ ${code} })`, globalObj)(mod.exports, req, mod);
    return {
        engine: mod.exports.badgeSpooferEngine,
        store,
        restPosts,
        bypassCalls,
        globalObj
    };
}

test("BadgeSpoofer recognizes NoTrack badge-allow mode and submits batched chunks via AnalyticsTrackingStore", async () => {
    const submittedBatches: any[][] = [];
    let directCalls = 0;

    // Mimics Discord's real submitEventsImmediately(e, t) patched by NoTrack's badge-allow mode
    function submitWithNoTrackBadgeFilter(e: any[], _t?: string) {
        const marker = "Vencord.Plugins.plugins[\"NoTrack\"].isBadgeEvent";
        void marker;
        submittedBatches.push(e);
        return Promise.resolve({ ok: true, status: 204 });
    }

    const { engine, globalObj } = createEngineHarness({
        submitEventsImmediately: submitWithNoTrackBadgeFilter,
        postScienceEvents: async () => {
            directCalls++;
            return { status: 204 };
        }
    });

    await engine.init();
    await engine.startSpoofing({ count: 2, hours: 1, batchSize: 2 });
    engine.stopSpoofing();

    assert.equal(directCalls, 0, "Should not unnecessarily fall back to direct /science when NoTrack allows badge events");
    assert.equal(submittedBatches.length, 1);
    assert.equal(submittedBatches[0].length, 28); // 2 games * (launch + initial + 12 heartbeats)
    assert.equal(globalObj.__TESTCORD_BADGE_SPOOFER_ACTIVE__, false);
    assert.equal(engine.getStats().totalGamesClaimed, 2);
});

test("BadgeSpoofer falls back to direct /science only for unsent chunks when AnalyticsTrackingStore fails mid-wave", async () => {
    let analyticsChunkIndex = 0;
    const analyticsEventsSent: any[] = [];
    const directEventsSent: any[] = [];

    const { engine } = createEngineHarness({
        submitEventsImmediately: async (e: any[], _t?: string) => {
            analyticsChunkIndex++;
            if (analyticsChunkIndex === 1) {
                analyticsEventsSent.push(...e);
                return { ok: true, status: 204 };
            }
            return { ok: false, status: 500 };
        },
        postScienceEvents: async payload => {
            directEventsSent.push(...payload.events);
            return { status: 204 };
        }
    });

    await engine.init();
    // 1 game * 6h = 1 launch + 1 initial + 72 heartbeats = 74 events (chunk 1 = 50, chunk 2 = 24)
    await engine.startSpoofing({ count: 1, hours: 6, batchSize: 1 });
    engine.stopSpoofing();

    assert.equal(analyticsEventsSent.length, 50);
    assert.equal(directEventsSent.length, 24, "Fallback should only send remaining unsent events without duplicating chunk 1");
});

test("BadgeSpoofer uses direct /science immediately when NoTrack blocks analytics", async () => {
    const directBatches: any[] = [];
    const { engine } = createEngineHarness({
        noTrackBlockedStub: true,
        postScienceEvents: async payload => {
            directBatches.push(payload);
            return { status: 204 };
        }
    });

    await engine.init();
    await engine.startSpoofing({ count: 1, hours: 1, batchSize: 1 });
    engine.stopSpoofing();

    assert.equal(directBatches.length, 1);
    assert.equal(directBatches[0].events.length, 14);
    assert.equal(directBatches[0].token, "test-analytics-token");
});

test("BadgeSpoofer cancelSpoofing clears saved/paused jobs so new runs are not deadlocked", async () => {
    const { engine, store } = createEngineHarness({
        noTrackBlockedStub: true,
        postScienceEvents: async () => ({ status: 400 })
    });

    await engine.init();
    await engine.startSpoofing({ count: 2, hours: 1, batchSize: 1 });

    assert.equal(engine.hasPendingJob(), true);
    assert.ok(store.get("badge_spoofer_job"));

    await engine.cancelSpoofing();

    assert.equal(engine.hasPendingJob(), false);
    assert.equal(store.get("badge_spoofer_job"), undefined);
    engine.stopSpoofing();
});

test("BadgeSpoofer cancelSpoofing interrupts inter-wave sleep immediately", async () => {
    let resolveSleepStarted: (() => void) | null = null;
    const sleepStarted = new Promise<void>(resolve => { resolveSleepStarted = resolve; });

    const { engine, globalObj } = createEngineHarness({
        noTrackBlockedStub: true,
        postScienceEvents: async () => ({ status: 204 }),
        onSleepScheduled: () => resolveSleepStarted?.()
    });

    await engine.init();
    const runPromise = engine.startSpoofing({ count: 2, hours: 1, batchSize: 1, batchDelay: 60_000 });
    await sleepStarted;

    const start = Date.now();
    await engine.cancelSpoofing();
    const elapsedMs = Date.now() - start;
    await runPromise;

    assert.ok(elapsedMs < 500, `Expected cancelSpoofing() to interrupt sleep immediately, took ${elapsedMs}ms`);
    assert.equal(engine.hasPendingJob(), false);
    assert.equal(globalObj.__TESTCORD_BADGE_SPOOFER_ACTIVE__, false);
    engine.stopSpoofing();
});

test("BadgeSpoofer startSpoofing lazily initializes when invoked before deferred init runs", async () => {
    const directBatches: any[] = [];
    const { engine } = createEngineHarness({
        noTrackBlockedStub: true,
        postScienceEvents: async payload => {
            directBatches.push(payload);
            return { status: 204 };
        }
    });

    // Note: intentionally NOT calling engine.init() first
    await engine.startSpoofing({ count: 1, hours: 1, batchSize: 1 });
    engine.stopSpoofing();

    assert.equal(directBatches.length, 1);
    assert.equal(engine.getStats().totalGamesClaimed, 1);
});
