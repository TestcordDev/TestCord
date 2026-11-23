/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

import type { StickyDraft, StickyEntry } from "./state";

const CHANNEL = "1501434056762458182";
const OTHER_CHANNEL = "1501434056762458183";
const OWNER = "100000000000000001";
const OLD_ID = "200000000000000010";
const KEY = "StickyMessages_entries";
const source = readFileSync(new URL("./state.ts", import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "");
const compiled = transformSync(source, { loader: "ts", format: "cjs" }).code;

type Request = { url: string; body: { content: string; nonce: string; enforce_nonce: boolean; }; };

function deferred() {
    let resolve = () => {};
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

async function flush() {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

function harness(saved: unknown = []) {
    const storage = new Map<string, unknown>([[KEY, structuredClone(saved)]]);
    const timers = new Map<number, { at: number; callback: () => void; }>();
    const posts: Array<Request & { id: string; }> = [];
    const deletes: string[] = [];
    let now = 1_700_000_000_000;
    let timerId = 0;
    let messageId = 200000000000000000n;
    let userId = OWNER;
    const control: {
        postGate?: ReturnType<typeof deferred>;
        writeGate?: ReturnType<typeof deferred>;
        postError?: unknown;
        deleteError?: unknown;
        writeError?: unknown;
        echo: boolean;
        permission: boolean;
        rateLimitPerUser: number;
    } = { echo: true, permission: true, rateLimitPerUser: 0 };
    const module = { exports: {} };
    const sandbox = {
        module, exports: module.exports, Error, Promise, Date: class extends Date { static now() { return now; } },
        console, crypto: webcrypto,
        setTimeout(callback: () => void, delay = 0) {
            const id = ++timerId;
            timers.set(id, { at: now + delay, callback });
            return id;
        },
        clearTimeout(id: number) { timers.delete(id); },
        DataStore: {
            async get(key: string) { return structuredClone(storage.get(key)); },
            async set(key: string, value: unknown) {
                if (control.writeGate) {
                    const gate = control.writeGate;
                    control.writeGate = undefined;
                    await gate.promise;
                }
                if (control.writeError) throw control.writeError;
                storage.set(key, structuredClone(value));
            }
        },
        UserStore: { getCurrentUser: () => userId ? { id: userId, premiumType: 0 } : undefined },
        ChannelStore: { getChannel: () => ({ isPrivate: () => true, isThread: () => false, isCategory: () => false, isDirectory: () => false, isForumLikeChannel: () => false, rateLimitPerUser: control.rateLimitPerUser }) },
        PermissionsBits: { VIEW_CHANNEL: 1n, SEND_MESSAGES: 2n, SEND_MESSAGES_IN_THREADS: 4n, BYPASS_SLOWMODE: 8n },
        PermissionStore: { can: () => control.permission },
        Constants: { Endpoints: { MESSAGES: (channel: string) => `/channels/${channel}/messages`, MESSAGE: (channel: string, id: string) => `/channels/${channel}/messages/${id}` } },
        RestAPI: {
            async post(request: Request) {
                if (control.postError) throw control.postError;
                const post = { ...request, id: String(messageId++) };
                posts.push(post);
                if (control.echo) api.onMessageCreate({ id: post.id, channel_id: request.url.split("/")[2], author: { id: userId }, content: request.body.content, nonce: request.body.nonce });
                if (control.postGate) {
                    const gate = control.postGate;
                    control.postGate = undefined;
                    await gate.promise;
                }
                return { ok: true, body: { id: post.id } };
            },
            async del(request: { url: string; }) {
                if (control.deleteError) throw control.deleteError;
                deletes.push(request.url);
                return { ok: true };
            }
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(compiled, sandbox);
    const api = module.exports as typeof import("./state");
    return {
        api, storage, timers, posts, deletes, control,
        setUser(id: string) { userId = id; },
        async tick(ms = 0) {
            const end = now + ms;
            await flush();
            for (let i = 0; i < 100; i++) {
                const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) { now = end; await flush(); return; }
                now = due[1].at;
                timers.delete(due[0]);
                due[1].callback();
                await flush();
            }
            assert.fail("Unexpected automatic posting loop");
        },
        async create(patch: Partial<StickyDraft> = {}) {
            const entry = await api.saveEntry({ channelId: CHANNEL, message: "first line\n\n**second line**\\n", delaySeconds: 3, ...patch });
            await this.tick();
            return entry;
        },
        traffic(id = "190000000000000001", content = "ordinary", authorId = "190000000000000002") {
            api.onMessageCreate({ id, channel_id: CHANNEL, content, author: { id: authorId } });
        }
    };
}

function savedEntry(patch: Partial<StickyEntry> = {}): StickyEntry {
    return { id: "legacy-id", channelId: CHANNEL, message: "keep me", delaySeconds: 3, paused: false, messageId: OLD_ID, authorId: OWNER, ...patch };
}

test("preserves real and literal newlines and ignores early and delayed own echoes", async () => {
    const h = harness();
    await h.api.start();
    await h.create();
    assert.equal(h.posts.length, 1);
    assert.equal(h.posts[0].body.content, "first line\n\n**second line**\\n");
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].messageId, h.posts[0].id);
    h.api.onMessageCreate({ id: h.posts[0].id, channel_id: CHANNEL, author: { id: OWNER }, nonce: h.posts[0].body.nonce });
    await h.tick(10_000);
    assert.equal(h.posts.length, 1);
});

test("debounces traffic and deletes only the previous tracked message after replacement", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.traffic();
    await h.tick(2000);
    h.traffic("190000000000000003");
    await h.tick(2999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
    assert.deepEqual(h.deletes, [`/channels/${CHANNEL}/messages/${OLD_ID}`]);
});

test("a manually sent identical message is traffic, not an owned sticky", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.traffic("190000000000000003", "keep me", OWNER);
    await h.tick(3000);
    assert.equal(h.posts.length, 1);
    assert.equal(h.deletes.some(url => url.endsWith("190000000000000003")), false);
});

test("simultaneous saves retain both entries and their confirmed message IDs", async () => {
    const h = harness();
    await h.api.start();
    await Promise.all([
        h.api.saveEntry({ channelId: CHANNEL, message: "one", delaySeconds: 0 }),
        h.api.saveEntry({ channelId: OTHER_CHANNEL, message: "two", delaySeconds: 0 })
    ]);
    await h.tick();
    assert.equal(h.api.getEntries().length, 2);
    assert.equal((h.storage.get(KEY) as StickyEntry[]).filter(entry => entry.messageId).length, 2);
});

test("pause persists without deleting the post, and resume replaces it once", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    await h.api.setPaused("legacy-id", true);
    h.traffic();
    await h.tick(5000);
    assert.equal(h.posts.length, 0);
    assert.equal(h.deletes.length, 0);
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].paused, true);
    await h.api.setPaused("legacy-id", false);
    await h.tick();
    assert.equal(h.posts.length, 1);
});

test("failed saves retain prior content and reject normalized duplicate channels", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    await assert.rejects(h.api.saveEntry({ channelId: ` ${CHANNEL} `, message: "duplicate", delaySeconds: 3 }));
    h.control.writeError = new Error("disk unavailable");
    await assert.rejects(h.api.saveEntry({ id: "legacy-id", channelId: CHANNEL, message: "edited", delaySeconds: 3 }));
    assert.equal(h.api.getEntries()[0].message, "keep me");
});

test("a send failure preserves the previous sticky without a retry spin", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = new Error("send failed");
    h.traffic();
    await h.tick(30_000);
    assert.equal(h.posts.length, 0);
    assert.equal(h.deletes.length, 0);
    assert.equal(h.api.getEntries()[0].messageId, OLD_ID);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /send failed/);
});

test("fresh reload preserves pause, content and tracked identity without a startup duplicate", async () => {
    const h = harness([savedEntry({ paused: true, message: "a\nb" })]);
    await h.api.start();
    const fresh = harness(h.storage.get(KEY));
    await fresh.api.start();
    await fresh.tick(30_000);
    assert.equal(fresh.posts.length, 0);
    assert.equal(fresh.api.getEntries()[0].message, "a\nb");
    assert.equal(fresh.api.getEntries()[0].messageId, OLD_ID);
    assert.equal(fresh.api.getEntries()[0].paused, true);
});

test("traffic arriving during delivery produces one later repost, never overlapping sends", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    const gate = deferred();
    h.control.postGate = gate;
    h.traffic();
    await h.tick(3000);
    h.traffic("190000000000000005");
    await h.tick(3000);
    assert.equal(h.posts.length, 1);
    gate.resolve();
    await flush();
    await h.tick();
    assert.equal(h.posts.length, 2);
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].messageId, h.posts[1].id);
});

test("an editor save during delivery is rejected without losing its draft or posted identity", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    const gate = deferred();
    h.control.postGate = gate;
    h.traffic();
    await h.tick(3000);
    await assert.rejects(h.api.saveEntry({ id: "legacy-id", channelId: CHANNEL, message: "edited draft", delaySeconds: 3 }), /being posted/);
    assert.equal(h.api.getEntries()[0].message, "keep me");
    gate.resolve();
    await flush();
    assert.equal(h.api.getEntries()[0].messageId, h.posts[0].id);
});

test("pausing during delivery preserves the completed post but stops further reposts", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    const gate = deferred();
    h.control.postGate = gate;
    h.traffic();
    await h.tick(3000);
    await h.api.setPaused("legacy-id", true);
    gate.resolve();
    await flush();
    h.traffic();
    await h.tick(30_000);
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntries()[0].paused, true);
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].messageId, h.posts[0].id);
});

test("removal during delivery waits for the confirmed ID and removes the finished post", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    const gate = deferred();
    h.control.postGate = gate;
    h.traffic();
    await h.tick(3000);
    const removal = h.api.removeEntry("legacy-id");
    gate.resolve();
    await removal;
    await h.tick(30_000);
    assert.equal(h.api.getEntries().length, 0);
    assert.equal((h.storage.get(KEY) as StickyEntry[]).length, 0);
    assert.equal(h.deletes.includes(`/channels/${CHANNEL}/messages/${h.posts[0].id}`), true);
    assert.equal(h.posts.length, 1);
});

test("stop during delivery records the issued message without starting more network requests", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    const gate = deferred();
    h.control.postGate = gate;
    h.traffic();
    await h.tick(3000);
    h.api.stop();
    gate.resolve();
    await flush();
    await h.tick(30_000);
    assert.equal(h.posts.length, 1);
    assert.equal(h.deletes.length, 0);
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].messageId, h.posts[0].id);
});

test("other accounts cannot repost, edit, or delete the original account's sticky", async () => {
    const h = harness([savedEntry()]);
    h.setUser("100000000000000002");
    await h.api.start();
    h.traffic();
    await h.tick(30_000);
    await assert.rejects(h.api.postNow("legacy-id"), /another account/);
    await assert.rejects(h.api.removeEntry("legacy-id"), /another account/);
    await assert.rejects(h.api.saveEntry({ id: "legacy-id", channelId: CHANNEL, message: "new", delaySeconds: 3 }), /another account/);
    assert.equal(h.posts.length, 0);
    assert.equal(h.deletes.length, 0);
});

test("failed old-message cleanup keeps its ID for recovery and never sends another duplicate", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.deleteError = { status: 403, message: "delete denied" };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntries()[0].previousMessages?.[0].messageId, OLD_ID);
    await assert.rejects(h.api.postNow("legacy-id"), /delete denied/);
    assert.equal(h.posts.length, 1);
    h.control.deleteError = undefined;
    await h.api.postNow("legacy-id");
    assert.equal(h.posts.length, 2);
    assert.equal(h.api.getEntries()[0].previousMessages?.length, 0);
});

test("rate limiting retries only after Discord's exact retry_after delay", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = { status: 429, body: { retry_after: 7, message: "Too fast" } };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    assert.equal(h.deletes.length, 0);
    h.control.postError = undefined;
    await h.tick(6999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
});

test("malformed saved data surfaces an error without overwriting the original", async () => {
    const original = { unexpected: "format" };
    const h = harness(original);
    await h.api.start();
    assert.equal(h.api.isReady(), false);
    assert.match(h.api.getLoadError() ?? "", /Nothing was overwritten/);
    assert.deepEqual(h.storage.get(KEY), original);
});

test("onConnectionOpen preserves in-flight delivery and pending timers", async () => {
    const h = harness([savedEntry({ messageId: undefined })]);
    const gate = deferred();
    h.control.postGate = gate;
    await h.api.start();
    await h.tick();
    assert.equal(h.posts.length, 1);
    await h.api.onConnectionOpen();
    gate.resolve();
    await flush();
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntries()[0].messageId, h.posts[0].id);
    assert.equal(h.api.getEntries()[0].pendingNonce, undefined);
});

test("nested response.status 429 retry_after and failed removeEntry preserve tracked message", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    assert.notEqual(h.api.getEntries(), h.api.getEntries());
    h.control.postError = { response: { status: 429, body: { retry_after: 5, message: "Slow down" } } };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    h.control.postError = undefined;
    await h.tick(5000);
    assert.equal(h.posts.length, 1);

    h.control.deleteError = { response: { status: 500, body: { message: "Server error" } } };
    await assert.rejects(h.api.removeEntry("legacy-id"), /Server error/);
    assert.equal(h.api.getEntries().length, 1);
});

test("a network drop retries on the clock and recovers when the connection returns", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = new Error("network down");
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /network down/);
    assert.equal(h.api.getEntries()[0].messageId, OLD_ID);
    await h.tick(29_999);
    assert.equal(h.posts.length, 0);
    h.control.postError = undefined;
    await h.api.onConnectionOpen();
    await h.tick(1);
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntryError("legacy-id"), undefined);
    assert.equal(h.api.getEntries()[0].messageId, h.posts[0].id);
    assert.equal(h.deletes.includes(`/channels/${CHANNEL}/messages/${OLD_ID}`), true);
});

test("traffic during a pending retry resets the delay instead of latching", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = new Error("network down");
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    h.control.postError = undefined;
    h.traffic("190000000000000009");
    await h.tick(2999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntries()[0].messageId, h.posts[0].id);
});

test("a permission error still waits for user action instead of retrying", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = { status: 403, message: "Missing Permissions" };
    h.traffic();
    await h.tick(60_000);
    assert.equal(h.posts.length, 0);
    h.traffic("190000000000000009");
    await h.tick(60_000);
    assert.equal(h.posts.length, 0);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /Missing Permissions/);
});

test("repeated external deletes without channel traffic halt repost spin", async () => {
    const h = harness([savedEntry({ delaySeconds: 0 })]);
    await h.api.start();
    for (let i = 0; i < 4; i++) {
        const currentId = h.api.getEntries()[0].messageId;
        if (!currentId) break;
        h.api.onMessageDelete(CHANNEL, currentId);
        await h.tick(100);
    }
    assert.equal(h.posts.length, 2);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /deleted repeatedly/);
});

test("slowmode rejection waits out the channel window and sends without latching", async () => {
    const h = harness([savedEntry()]);
    h.control.rateLimitPerUser = 5;
    await h.api.start();
    h.control.postError = { status: 400, body: { code: 20016, message: "This action cannot be performed due to slowmode" } };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /Retrying in 5 seconds/);
    assert.equal((h.storage.get(KEY) as StickyEntry[])[0].lastError, undefined);
    h.control.postError = undefined;
    await h.tick(4999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
    assert.equal(h.api.getEntryError("legacy-id"), undefined);
    assert.equal(h.api.getEntries()[0].messageId, h.posts[0].id);
    assert.equal(h.deletes.includes(`/channels/${CHANNEL}/messages/${OLD_ID}`), true);
});

test("slowmode retry_after in milliseconds is corrected against the channel window", async () => {
    const h = harness([savedEntry()]);
    h.control.rateLimitPerUser = 30;
    await h.api.start();
    h.control.postError = { status: 429, body: { code: 20016, message: "This action cannot be performed due to slowmode", retry_after: 4000 } };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    h.control.postError = undefined;
    await h.tick(3999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
});

test("a slowmode message without an error body still retries on the fallback clock", async () => {
    const h = harness([savedEntry()]);
    await h.api.start();
    h.control.postError = { status: 400, message: "This action cannot be performed due to slowmode" };
    h.traffic();
    await h.tick(3000);
    assert.equal(h.posts.length, 0);
    assert.match(h.api.getEntryError("legacy-id") ?? "", /Retrying in 30 seconds/);
    h.control.postError = undefined;
    await h.tick(29_999);
    assert.equal(h.posts.length, 0);
    await h.tick(1);
    assert.equal(h.posts.length, 1);
});
