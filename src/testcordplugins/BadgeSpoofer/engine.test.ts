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

import type { SpoofProgress } from "./types";

const JOB_KEY = "badge_spoofer_job_v2";
const GAMES_CACHE_KEY = "badge_spoofer_cached_games";
const NOW = 1_800_000_000_000;

function harness({ analyticsToken = "analytics", nativeStatus = 204, nativeThrows = false, activityStatus = 200, storage = new Map<string, unknown>(), failDelete = false, failJobSave = false } = {}) {
    const requests: Array<{ url: string; retries?: number; rejectWithError?: boolean }> = [];
    let nativeCalls = 0;
    let fetchCalls = 0;
    const imports: Record<string, unknown> = {
        "@api/DataStore": {
            get: async (key: string) => structuredClone(storage.get(key)),
            set: async (key: string, value: unknown) => {
                if (key === JOB_KEY && failJobSave) throw new Error("Storage write failed");
                storage.set(key, structuredClone(value));
            },
            del: async (key: string) => {
                if (failDelete) throw new Error("Storage delete failed");
                storage.delete(key);
            }
        },
        "@utils/Logger": { Logger: class { info() {} warn() {} error() {} } },
        "@utils/misc": { sleep: async () => {} },
        "@webpack": { findByPropsLazy: (prop: string) => prop === "getSuperPropertiesBase64"
            ? { getSuperPropertiesBase64: () => "props" }
            : { getAnalyticsToken: () => analyticsToken, getToken: () => "auth", getSessionId: () => "session" } },
        "@webpack/common": {
            RestAPI: {
                get: async (request: { url: string }) => { requests.push(request); return { status: 200, body: {} }; },
                post: async (request: { url: string; retries?: number; rejectWithError?: boolean }) => {
                    requests.push(request);
                    return { status: activityStatus, body: activityStatus === 200 ? { token: "next" } : {} };
                }
            },
            SelectedChannelStore: { getVoiceChannelId: () => null },
            RTCConnectionStore: { getMediaSessionId: () => null },
            UserStore: { getCurrentUser: () => ({ id: "self" }) }
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(transformSync(readFileSync(new URL("./engine.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports,
        require: (id: string) => { assert.ok(id in imports, `Unexpected import ${id}`); return imports[id]; },
        crypto, AbortController, navigator: { language: "en-US" }, Date: { now: () => NOW },
        setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
        VencordNative: { privacy: { postScienceEvents: async () => {
            nativeCalls++;
            if (nativeThrows) throw new Error("Transport disconnected");
            return { status: nativeStatus };
        } } },
        fetch: async () => { fetchCalls++; return { status: 204 }; }
    });
    // The VM exposes TypeScript-private methods to exercise the real engine.
    const engine = (module.exports as { badgeSpooferEngine: Record<string, any> }).badgeSpooferEngine;
    return { engine, requests, nativeCalls: () => nativeCalls, fetchCalls: () => fetchCalls };
}

const session = () => ({
    game: { id: "1", name: "Example", exe: "game.exe" }, gameSessionId: "game-session",
    startedAt: NOW - 3_600_000, lastBeatAt: NOW - 300_000,
    sessionHours: 1, activityToken: "previous", lastActivityReportAt: NOW - 60_000,
    reportedSeconds: 0
});

const cachedCatalog = () => new Map<string, unknown>([[GAMES_CACHE_KEY, [session().game]]]);
const drain = () => new Promise<void>(resolve => setImmediate(resolve));

test("an incomplete run keeps its local checkpoint and reopens without sending anything", async () => {
    const storage = cachedCatalog();
    const first = harness({ nativeStatus: 400, storage });
    const progress: SpoofProgress[] = [];
    await first.engine.startSpoofing({ count: 1, hours: 1, onProgress: (p: SpoofProgress) => progress.push(p) });
    await drain();
    await first.engine.tick();
    assert.equal(first.engine.getIsRunning(), false);
    assert.equal(progress.at(-1)?.total, 1);
    assert.match(progress.at(-1)?.status ?? "", /ended early/i);
    const reopened = harness({ storage });
    await reopened.engine.init();
    assert.equal(reopened.engine.getPendingJob()?.completed, 0);
    assert.equal(reopened.engine.getPendingJob()?.incomplete, true);
    assert.equal(await reopened.engine.resumePendingJob(), false);
    assert.equal(reopened.nativeCalls(), 0);
    assert.equal(reopened.fetchCalls(), 0);
    assert.equal(reopened.requests.length, 0);
});

test("a failed checkpoint write prevents a run from starting", async () => {
    const storage = cachedCatalog();
    const h = harness({ storage, failJobSave: true });
    const progress: SpoofProgress[] = [];
    await h.engine.startSpoofing({ count: 1, hours: 1, onProgress: (p: SpoofProgress) => progress.push(p) });
    await drain();
    assert.equal(h.engine.getIsRunning(), false);
    assert.match(progress.at(-1)?.status ?? "", /could not save/i);
    assert.equal(h.nativeCalls(), 0);
    assert.equal(h.fetchCalls(), 0);
    assert.equal(h.requests.length, 0);
});

test("a failed discard keeps the checkpoint visible", async () => {
    const storage = cachedCatalog();
    const first = harness({ nativeStatus: 400, storage, failDelete: true });
    await first.engine.startSpoofing({ count: 1, hours: 1 });
    await drain();
    assert.equal(await first.engine.cancelSpoofing(), false);
    assert.equal(first.engine.hasPendingJob(), true);
    const reopened = harness({ storage });
    await reopened.engine.init();
    assert.equal(reopened.engine.getPendingJob()?.id, first.engine.getPendingJob()?.id);
    assert.equal(reopened.nativeCalls(), 0);
});

test("plugin startup does not resume telemetry-producing jobs", () => {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const startup = source.slice(source.indexOf("async start()"), source.indexOf("    commands:"));
    assert.ok(startup.includes("badgeSpooferEngine.init()"));
    assert.equal(startup.includes("resumePendingJob"), false);
    assert.equal(startup.includes("startMassSpoof"), false);
    assert.equal(source.includes("SET_ANALYTICS_TOKEN()"), false);
});

test("stop cancels both workers without sending more requests", () => {
    const h = harness();
    h.engine.stopSpoofing();
    assert.equal(h.engine.cancelRequested, true);
    assert.equal(h.engine.massCancelRequested, true);
    assert.equal(h.requests.length, 0);
});

test("science is never sent without an analytics token", async () => {
    const h = harness({ analyticsToken: "" });
    assert.equal(await h.engine.sendScience([]), 0);
    assert.equal(h.nativeCalls(), 0);
    assert.equal(h.fetchCalls(), 0);
});

test("ambiguous native failure is not replayed through a second transport", async () => {
    const h = harness({ nativeThrows: true });
    assert.equal(await h.engine.sendScience([]), 0);
    assert.equal(h.nativeCalls(), 1);
    assert.equal(h.fetchCalls(), 0);
});

test("rejected activity reports do not advance tokens or playtime", async () => {
    const h = harness({ activityStatus: 429 });
    const active = session();
    assert.equal(await h.engine.reportActivity(active, false), false);
    assert.equal(active.activityToken, null);
    assert.equal(active.lastActivityReportAt, null);
    assert.equal(active.reportedSeconds, 0);
    assert.equal(h.requests[0].retries, 0);
    assert.equal(h.requests[0].rejectWithError, true);
});

test("accepted activity reports chain tokens and count only elapsed seconds", async () => {
    const h = harness();
    const active = session();
    assert.equal(await h.engine.reportActivity(active, false), true);
    assert.equal(active.activityToken, "next");
    assert.equal(active.reportedSeconds, 60);
});

test("failed final report is not announced as a completed game", async () => {
    const h = harness({ activityStatus: 403 });
    const active = session();
    await h.engine.endSession(active, true);
    assert.equal(h.engine.getStats().totalGamesClaimed, 0);
    assert.equal(h.engine.getStats().totalHoursClaimed, 0);
});

test("all games and configured defaults reach the modal without the hidden 25-game cap", () => {
    const source = readFileSync(new URL("./components/BadgeSpooferModal.tsx", import.meta.url), "utf8");
    assert.match(source, /useState\(\(\) => String\(settings\.store\.sessionHours/);
    assert.match(source, /\? totalAvailableGames/);
});

test("the stop command cancels both the run and the mass worker", () => {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const stopCommand = source.slice(source.indexOf('name: "badgespoof-stop"'));
    assert.ok(stopCommand.indexOf("cancelSpoofing()") < stopCommand.indexOf("cancelMassSpoof()"));
    assert.ok(stopCommand.includes("cancelMassSpoof()"));
});

test("stop during initialization does not recreate the accounting timer", async () => {
    const h = harness();
    let resolveStats!: () => void;
    h.engine.loadStats = () => new Promise<void>(resolve => { resolveStats = resolve; });
    const initializing = h.engine.init();
    h.engine.stopSpoofing();
    resolveStats();
    assert.equal(await initializing, false);
    assert.equal(h.engine.streamTimer, null);
    assert.equal(h.requests.length, 0);
});

test("a stale launch cannot report activity after a new lifecycle resets cancellation", async () => {
    const h = harness();
    let resolveScience!: (status: number) => void;
    h.engine.sendScience = () => new Promise<number>(resolve => { resolveScience = resolve; });
    const launching = h.engine.launchSession(session().game, 1);
    h.engine.stopSpoofing();
    // A subsequent explicit start clears this flag; the generation must still reject the old response.
    h.engine.cancelRequested = false;
    resolveScience(204);
    await launching;
    assert.equal(h.requests.length, 0);
    assert.equal(h.engine.getActiveSessions(), 0);
});

test("stop during game loading cannot start telemetry after cancellation is reset", async () => {
    const h = harness();
    let resolveGames!: (games: unknown[]) => void;
    h.engine.loadGames = () => new Promise<unknown[]>(resolve => { resolveGames = resolve; });
    const starting = h.engine.startSpoofing({ count: 1, hours: 1 });
    h.engine.stopSpoofing();
    h.engine.cancelRequested = false;
    resolveGames([session().game]);
    await starting;
    assert.equal(h.engine.getIsRunning(), false);
    assert.equal(h.engine.getPendingJob(), null);
    assert.equal(h.nativeCalls(), 0);
    assert.equal(h.requests.length, 0);
});
