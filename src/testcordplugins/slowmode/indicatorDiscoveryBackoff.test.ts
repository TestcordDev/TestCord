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

function createHarness() {
    let channelId = "one";
    let now = 0;
    let hostAvailable = false;
    let discoveries = 0;
    let createdBadge: any;
    let postError: unknown;
    const posts: unknown[] = [];

    const host = {
        isConnected: true,
        textContent: "Slowmode",
        contains: () => false,
        querySelector: () => ({}),
        appendChild(el: any) { el.parentElement = host; }
    };
    const editor = { closest: () => ({ parentElement: { querySelectorAll: () => [host] } }) };
    const document = {
        querySelector() {
            discoveries++;
            return hostAvailable ? editor : null;
        },
        createElement() {
            createdBadge = {
                style: {},
                dataset: {},
                parentElement: null,
                textContent: "",
                addEventListener() { },
                remove() { this.parentElement = null; }
            };
            return createdBadge;
        }
    };
    const sandbox = {
        definePluginSettings: () => ({ store: { marginMs: 0, maxQueue: 5, unlockInput: false } }),
        definePlugin: (plugin: unknown) => plugin,
        OptionType: { NUMBER: 0, BOOLEAN: 1 },
        TestcordDevs: { dsghwww_41599: {} },
        Logger: class { warn() { } },
        findStoreLazy: () => ({}),
        findByPropsLazy: () => ({}),
        SelectedChannelStore: { getChannelId: () => channelId },
        ChannelStore: { getChannel: () => ({ id: channelId, rateLimitPerUser: 9 }) },
        PermissionsBits: {},
        PermissionStore: { can: () => false },
        MessageStore: { getMessages: () => ({ _array: [] }) },
        UserStore: { getCurrentUser: () => ({ id: "me" }) },
        RestAPI: {
            post(body: unknown) {
                posts.push(body);
                return postError ? Promise.reject(postError) : Promise.resolve({});
            }
        },
        FluxDispatcher: { subscribe() { }, unsubscribe() { }, dispatch() { } },
        Toasts: { Type: { MESSAGE: 0, SUCCESS: 1, FAILURE: 2 }, genId: () => 1, show() { } },
        window: { setTimeout: () => 1, clearTimeout() { }, setInterval: () => 1, clearInterval() { } },
        Date: { now: () => now },
        document,
        plugin: undefined as any,
        testApi: undefined as any
    };
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8")
        .replace(/^import[\s\S]*?from\s+"[^"]+";\r?\n/gm, "")
        .replace("export default definePlugin(", "globalThis.plugin = definePlugin(")
        + "\nglobalThis.testApi = { tick: indicatorTick, markSent: () => lastOwnSend.set(SelectedChannelStore.getChannelId(), Date.now()), enqueue: preSend, flush, reset: resetCooldown };";
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source, { loader: "tsx" }).code, sandbox);

    return {
        tick: () => sandbox.testApi.tick(),
        markSent: () => sandbox.testApi.markSent(),
        start: () => sandbox.plugin.start(),
        enqueue: () => sandbox.testApi.enqueue("one", { content: "queued", tts: false }, {}),
        flush: (force = false) => sandbox.testApi.flush("one", force),
        reset: () => sandbox.testApi.reset("one"),
        posts: () => posts,
        rejectPosts(error: unknown) { postError = error; },
        advance(ms: number) { now += ms; },
        setChannel(id: string) { channelId = id; },
        setHostAvailable(available: boolean) {
            hostAvailable = available;
            host.isConnected = available;
        },
        discoveries: () => discoveries,
        badge: () => createdBadge
    };
}

test("indicator discovery backs off only while the host is unavailable", () => {
    const h = createHarness();

    h.tick();
    assert.equal(h.discoveries(), 1);
    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), 1, "an absent host must not be rediscovered every 250ms");

    h.setChannel("two");
    h.tick();
    assert.equal(h.discoveries(), 2, "a channel change must reset discovery backoff immediately");
    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), 2);
    h.advance(500);
    h.tick();
    assert.equal(h.discoveries(), 3, "discovery must still retry after the backoff");

    h.setChannel("three");
    h.setHostAvailable(true);
    h.markSent();
    h.tick();
    assert.equal(h.badge().textContent, "· 9.0s");
    const connectedDiscoveries = h.discoveries();
    h.advance(250);
    h.tick();
    assert.equal(h.badge().textContent, "· 8.8s", "a connected indicator must keep its 250ms countdown");
    assert.equal(h.discoveries(), connectedDiscoveries);

    h.setHostAvailable(false);
    h.advance(250);
    h.tick();
    const disconnectedDiscoveries = h.discoveries();
    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), disconnectedDiscoveries, "a disconnected host must use the same backoff");
});

test("try now bypasses the local cooldown without dropping a rejected message", async () => {
    const h = createHarness();
    h.start();
    h.advance(1000);
    h.markSent();
    h.enqueue();

    await h.flush();
    assert.equal(h.posts().length, 0, "automatic flush must respect the cooldown");

    h.rejectPosts({ status: 429, body: { code: 20016, retry_after: 2, message: "Slowmode" } });
    await h.flush(true);
    assert.equal(h.posts().length, 1, "manual flush must attempt the send immediately");
    h.rejectPosts(undefined);
    await h.flush(true);
    assert.equal(h.posts().length, 2, "a slowmode rejection must leave the message queued for another try");
});

test("reset cooldown lets the next direct send bypass the queue", () => {
    const h = createHarness();
    h.start();
    h.advance(1000);
    h.markSent();

    assert.equal(h.enqueue()?.cancel, true, "a message during slowmode is queued");
    h.reset();
    assert.equal(h.enqueue(), undefined, "after a local reset the next message must send directly");
});
