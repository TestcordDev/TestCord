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
    let slowmode = 9;
    let now = 0;
    let hostAvailable = false;
    let nativeIndicator = true;
    let discoveries = 0;
    let createdBadge: any;
    let modalChannelId: string | undefined;
    let postError: unknown;
    const posts: unknown[] = [];

    const host = {
        isConnected: true,
        textContent: "Slowmode",
        contains: () => false,
        querySelector: () => nativeIndicator ? {} : null,
        appendChild(el: any) { el.parentElement = host; }
    };
    const scope = {
        parentElement: { querySelectorAll: () => [{ parentElement: host }] },
        querySelectorAll: (selector: string) => nativeIndicator && selector.includes("slowmode") ? [host] : []
    };
    const editor = {
        closest: () => ({ parentElement: scope }),
        getBoundingClientRect: () => ({ left: 0, top: 100, width: 1000 })
    };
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
        ChannelStore: { getChannel: (id: string) => ({ id, rateLimitPerUser: slowmode }) },
        useStateFromStores: (_stores: unknown[], select: () => unknown) => select(),
        React: { createElement: (type: unknown, props: object | null) => ({ type, props }) },
        ChannelToolbarButton: () => null,
        TimerIcon: () => null,
        openModal(render: (props: object) => { props: { channelId: string; }; }) {
            modalChannelId = render({}).props.channelId;
        },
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
        setSlowmode(value: number) { slowmode = value; },
        headerButton: sandbox.plugin.headerBarButton,
        modalChannel: () => modalChannelId,
        setHostAvailable(available: boolean) {
            hostAvailable = available;
            host.isConnected = available;
        },
        setNativeIndicator(available: boolean) { nativeIndicator = available; },
        discoveries: () => discoveries,
        badge: () => createdBadge
    };
}

test("host discovery refreshes once per ten seconds while the countdown keeps ticking", () => {
    const h = createHarness();
    h.setHostAvailable(true);
    h.markSent();

    h.tick();
    assert.equal(h.discoveries(), 1);
    assert.equal(h.badge().textContent, "· 9.0s");

    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), 1, "ordinary ticks must not re-scan the composer");
    assert.equal(h.badge().textContent, "· 8.8s", "the countdown must still update every 250ms");

    h.advance(9500);
    h.tick();
    assert.equal(h.discoveries(), 1, "a discovery must not run again before ten seconds");

    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), 2, "the host must be refreshed after ten seconds");

    h.setChannel("two");
    h.tick();
    assert.equal(h.discoveries(), 3, "a channel change must reset the refresh timer immediately");
});

test("an absent native host is only retried on the ten-second refresh", () => {
    const h = createHarness();

    h.tick();
    assert.equal(h.discoveries(), 1);
    h.advance(250);
    h.tick();
    assert.equal(h.discoveries(), 1, "a missing host must not be searched every 250ms");

    h.advance(9750);
    h.tick();
    assert.equal(h.discoveries(), 2, "a missing host must be retried after ten seconds");
});

test("indicator never attaches to nearby user text when the native indicator is absent", () => {
    const h = createHarness();
    h.setHostAvailable(true);
    h.setNativeIndicator(false);
    h.tick();
    assert.equal(h.badge(), undefined, "a nearby icon and username must not be used as a slowmode host");
});

test("the ten-second refresh detaches a host that is no longer the native indicator", () => {
    const h = createHarness();
    h.setHostAvailable(true);
    h.tick();
    assert.ok(h.badge()?.parentElement);
    h.setNativeIndicator(false);
    h.advance(10_000);
    h.tick();
    assert.equal(h.badge().parentElement, null, "a stale host must not retain the timer past the refresh");
});

test("the channel toolbar stopwatch opens the selected queue without a composer indicator", () => {
    const h = createHarness();
    assert.equal(h.headerButton?.location, "channeltoolbar");
    h.setChannel("two");
    const button = h.headerButton.render();
    assert.equal(button.props.tooltip, "Slowmode Queue");
    assert.equal(button.props.icon, h.headerButton.icon);
    button.props.onClick();
    assert.equal(h.modalChannel(), "two");
    assert.equal(h.discoveries(), 0);

    h.setSlowmode(0);
    assert.equal(h.headerButton.render(), null);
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
