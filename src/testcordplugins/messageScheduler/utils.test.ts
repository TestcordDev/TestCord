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

import type { ScheduledMessage } from "./types";

const CHANNEL = "1501434056762458182";
const OWNER = "100000000000000001";
const KEY = "MessageScheduler_queue_v2";
const START = 1_700_000_000_000;
const compile = (file: string) => transformSync(readFileSync(new URL(file, import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, ""), { loader: "ts", format: "cjs" }).code;

type Attempt = { url: string; body: { content: string; nonce: string; enforce_nonce: boolean; }; };

async function flush() {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

function harness(saved: ScheduledMessage[]) {
    const storage = new Map<string, unknown>([[KEY, structuredClone(saved)]]);
    const timers = new Map<number, { at: number; callback: () => void; }>();
    const attempts: Attempt[] = [];
    let now = START;
    let timerId = 0;
    let messageId = 200000000000000000;
    const control: { postError?: unknown; } = {};
    const timeModule = { exports: {} };
    const timeSandbox = { module: timeModule, exports: timeModule.exports };
    vm.createContext(timeSandbox);
    vm.runInContext(compile("./time.ts"), timeSandbox);
    const module = { exports: {} };
    const sandbox = {
        module, exports: module.exports,
        ...timeModule.exports,
        Date: class extends Date { static now() { return now; } },
        console, structuredClone,
        require: (name: string) => { assert.equal(name, "./time"); return timeModule.exports; },
        setTimeout(callback: () => void, delay = 0) {
            const id = ++timerId;
            timers.set(id, { at: now + delay, callback });
            return id;
        },
        clearTimeout(id: number) { timers.delete(id); },
        DataStore: {
            async get(key: string) { return structuredClone(storage.get(key)); },
            async set(key: string, value: unknown) { storage.set(key, structuredClone(value)); },
            async setMany(pairs: [string, unknown][]) { for (const [key, value] of pairs) storage.set(key, structuredClone(value)); }
        },
        Logger: class { error(...args: unknown[]) { console.error(...args); } warn(...args: unknown[]) { console.warn(...args); } },
        CloudUploadPlatform: { WEB: 0 },
        CloudUploader: class { on() {} cancel() {} upload() { return Promise.resolve(); } },
        ChannelStore: { getChannel: () => ({ isPrivate: () => true, isThread: () => false, rateLimitPerUser: 0 }) },
        GuildStore: { getGuild: () => undefined },
        IconUtils: {},
        MessageStore: { hasPresent: () => false },
        PermissionsBits: { SEND_MESSAGES: 2n, SEND_MESSAGES_IN_THREADS: 4n, BYPASS_SLOWMODE: 8n, ATTACH_FILES: 16n },
        PermissionStore: { can: () => true },
        FluxDispatcher: { dispatch() {} },
        showToast() {},
        SnowflakeUtils: { fromTimestamp: (timestamp: number) => (timestamp - 1420070400000) * 4194304 },
        UserStore: { getCurrentUser: () => ({ id: OWNER, premiumType: 0 }), getUser: () => ({ id: OWNER }) },
        Constants: { Endpoints: { MESSAGES: (channel: string) => `/channels/${channel}/messages` } },
        RestAPI: {
            async post(request: Attempt) {
                attempts.push(structuredClone(request));
                if (control.postError) throw control.postError;
                return { ok: true, body: { id: String(messageId++) } };
            },
            async put() { return { ok: true }; },
            async del() { return { ok: true }; }
        },
        settings: { store: { checkIntervalSeconds: 1, showNotifications: false, showPhantomMessages: false } }
    };
    vm.createContext(sandbox);
    vm.runInContext(compile("./utils.ts"), sandbox);
    const api = module.exports as typeof import("./utils");
    return {
        api, storage, attempts, control,
        now: () => now,
        entry: () => api.getEntries()[0],
        async start() { await api.loadEntries(); api.startScheduler(); },
        async tick(ms = 0) {
            const end = now + ms;
            await flush();
            for (let i = 0; i < 200; i++) {
                const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) { now = end; await flush(); return; }
                now = due[1].at;
                timers.delete(due[0]);
                due[1].callback();
                await flush();
            }
            assert.fail("Unexpected timer loop");
        }
    };
}

function savedEntry(patch: Partial<ScheduledMessage> = {}): ScheduledMessage {
    return { id: "e1", channelId: CHANNEL, content: "hello", scheduledTime: START + 1000, createdAt: START, userId: OWNER, ...patch } as ScheduledMessage;
}

test("a network drop after the POST started retries on the clock with the same nonce instead of pausing", async () => {
    const h = harness([savedEntry()]);
    await h.start();
    h.control.postError = new Error("network down");
    await h.tick(1000);
    assert.equal(h.attempts.length, 1);
    assert.equal(h.entry().paused ?? false, false);
    assert.equal(h.entry().deliveryPending ?? false, false);
    assert.match(h.entry().lastError ?? "", /network down/);
    assert.equal((h.entry().nextAttemptAt ?? 0) > h.now(), true);
    h.control.postError = undefined;
    await h.tick(29_999);
    assert.equal(h.attempts.length, 1);
    await h.tick(1);
    assert.equal(h.attempts.length, 2);
    assert.equal(h.attempts[1].body.nonce, h.attempts[0].body.nonce);
    assert.equal(h.attempts[1].body.enforce_nonce, true);
    assert.equal(h.api.getEntries().length, 0);
    assert.equal((h.storage.get(KEY) as ScheduledMessage[]).length, 0);
});

test("a 5xx failure keeps the schedule alive and retries", async () => {
    const h = harness([savedEntry()]);
    await h.start();
    h.control.postError = { status: 503, body: { message: "upstream" } };
    await h.tick(1000);
    assert.equal(h.entry().paused ?? false, false);
    assert.equal(h.entry().deliveryPending ?? false, false);
    h.control.postError = undefined;
    await h.tick(30_000);
    assert.equal(h.attempts.length, 2);
    assert.equal(h.api.getEntries().length, 0);
});

test("a 403 still pauses instead of retrying", async () => {
    const h = harness([savedEntry()]);
    await h.start();
    h.control.postError = { status: 403, body: { message: "Missing Permissions" } };
    await h.tick(1000);
    assert.equal(h.entry().paused, true);
    assert.equal(h.attempts.length, 1);
    await h.tick(60_000);
    assert.equal(h.attempts.length, 1);
});

test("CONNECTION_OPEN looks at the clock again and resumes a due entry immediately", async () => {
    const h = harness([savedEntry()]);
    await h.start();
    h.control.postError = new Error("network down");
    await h.tick(1000);
    assert.equal(h.attempts.length, 1);
    h.control.postError = undefined;
    h.api.onConnectionOpen();
    await h.tick(1000);
    assert.equal(h.attempts.length, 2);
    assert.equal(h.api.getEntries().length, 0);
});

test("a repeating entry survives an outage and resumes its interval", async () => {
    const h = harness([savedEntry({ repeatInterval: 60_000 })]);
    await h.start();
    h.control.postError = new Error("network down");
    await h.tick(1000);
    assert.equal(h.entry().paused ?? false, false);
    h.control.postError = undefined;
    await h.tick(30_000);
    assert.equal(h.attempts.length, 2);
    assert.equal(h.entry().scheduledTime > h.now(), true);
    await h.tick(60_000);
    assert.equal(h.attempts.length, 3);
});
