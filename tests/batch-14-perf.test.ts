/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

function load(relative: string, mocks: Record<string, unknown>, globals: Record<string, unknown> = {}) {
    const module = { exports: {} as { default: any; } };
    const source = process.env.BATCH14_BASELINE
        ? execFileSync("git", ["show", `HEAD:${relative}`], { encoding: "utf8" })
        : readFileSync(relative, "utf8");
    runInNewContext(transformSync(source, {
        loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "fixture"
    }).code, {
        module, exports: module.exports,
        require(name: string) { assert.ok(name in mocks, name); return mocks[name]; },
        ...globals
    });
    return module.exports.default ?? module.exports;
}
const jsx = (type: unknown, props: unknown) => ({ type, props });
const commonMocks = {
    "fixture/jsx-runtime": { jsx, jsxs: jsx },
    "@utils/constants": { Devs: {}, TestcordDevs: {} },
    "@utils/types": { __esModule: true, default: (x: unknown) => x, OptionType: {}, StartAt: {}, ReporterTestable: {}, makeRange: () => [] }
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function jamHarness() {
    let next = 0;
    const timers = new Map<number, () => void>();
    let releases: ((value: unknown) => void)[] = [];
    let jamPolls = 0;
    const native = {
        start: async () => true, stop() {},
        poll: () => new Promise(resolve => { releases.push(resolve); }),
        jamPoll: async () => { jamPolls++; return []; }
    };
    const timeout = (callback: () => void) => { timers.set(++next, callback); return next; };
    const plugin = load("src/testcordplugins/SpicetifyJam/index.tsx", {
        ...commonMocks,
        "@api/MessageAccessories": { addMessageAccessory() {}, removeMessageAccessory() {} },
        "@api/Settings": { definePluginSettings: () => ({ store: { token: "a".repeat(48), port: 47891, autoUpdate: false } }) },
        "@components/Button": {}, "@webpack/common": { React: {}, Toasts: { Type: {} } }
    }, {
        VencordNative: { pluginHelpers: { SpicetifyJam: native } },
        document: { createElement: () => ({ remove() {} }), head: { append() {} } },
        window: { setTimeout: timeout, setInterval: () => 1, addEventListener() {}, removeEventListener() {} },
        clearTimeout: (id: number) => timers.delete(id), clearInterval() {}
    });
    return { plugin, timers, release: () => releases.shift()?.({ frames: [], connected: true }), jamPolls: () => jamPolls,
        tick() { const [id, callback] = [...timers][0]; timers.delete(id); callback(); } };
}

test("Spicetify poll cannot resurrect after stop or overlap a new start", async () => {
    const h = jamHarness();
    await h.plugin.start();
    h.tick();
    h.plugin.stop();
    await h.plugin.start();
    h.release();
    await flush();
    assert.equal(h.timers.size, 1);
    assert.equal(h.jamPolls(), 0);
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
});

test("Spicetify active poll continues scheduling normally", async () => {
    const h = jamHarness();
    await h.plugin.start(); h.tick(); h.release(); await flush();
    assert.equal(h.jamPolls(), 1);
    assert.equal(h.timers.size, 1);
    h.plugin.stop();
});

function previewHarness(image = false) {
    const revoked: string[] = [], sent: unknown[] = [];
    let next = 0;
    const images: { onload: () => void; }[] = [];
    const plugin = load("src/plugins/previewMessage/index.tsx", {
        ...commonMocks,
        "@api/ChatButtons": { ChatBarButton: "button" },
        "@api/Commands": { generateId: () => "attachment", sendBotMessage: (_: unknown, message: unknown) => { sent.push(message); return { id: String(sent.length) }; } },
        "@components/Icons": {},
        "@webpack/common": {
            DraftStore: { getDraft: () => "draft" }, DraftType: { ChannelMessage: 0 },
            UploadAttachmentStore: { getUploads: () => [{ isImage: image, filename: "fixture", item: { file: {} }, getSize: () => 1 }] },
            UserStore: { getCurrentUser: () => ({ id: "fixture" }) },
            useStateFromStores: (_: unknown, fn: () => unknown) => fn()
        }
    }, {
        URL: { createObjectURL: () => `blob:${++next}`, revokeObjectURL: (url: string) => revoked.push(url) },
        Image: class { onload = () => {}; constructor() { images.push(this); } }
    });
    const click = () => plugin.chatBarButton.render({ isAnyChat: true, isEmpty: false, type: { attachments: true }, channel: { id: "fixture" } }).props.onClick();
    return { plugin, revoked, sent, images, click };
}

test("Preview URLs stay valid until delete/logout/stop and cleanup is idempotent", async () => {
    const h = previewHarness();
    await h.click(); assert.deepEqual(h.revoked, []);
    h.plugin.flux.MESSAGE_DELETE({ id: "1" }); assert.deepEqual(h.revoked, ["blob:1"]);
    await h.click(); h.plugin.flux.LOGOUT?.();
    await h.click(); h.plugin.stop?.(); h.plugin.stop?.();
    assert.deepEqual(h.revoked, ["blob:1", "blob:2", "blob:3"]);
});

test("Preview image resolving after stop releases its URL without publishing", async () => {
    const h = previewHarness(true);
    const pending = h.click(); h.plugin.stop?.(); h.images[0].onload(); await pending;
    assert.deepEqual(h.revoked, ["blob:1"]);
    assert.equal(h.sent.length, 0);
});

test("CustomDNS resolver reuse is bounded without cancelling in-flight work", async () => {
    let constructed = 0;
    let finish: (() => void) | undefined;
    class Resolver {
        servers: string[] = [];
        constructor() { constructed++; }
        setServers(servers: string[]) { this.servers = servers; }
        cancel() { assert.fail("Eviction must not cancel in-flight lookups"); }
        resolve4(hostname: string, callback: (error: null, addresses: string[]) => void) {
            if (hostname === "pending.invalid") finish = () => callback(null, [this.servers[0]]);
            else callback(null, [this.servers[0]]);
        }
    }
    const plugin = load("src/testcordplugins/CustomDNS/native.ts", { dns: { Resolver } }, { setTimeout, clearTimeout });
    const query = (server: string) => plugin.resolveDNS(null, "fixture.invalid", [server]);
    await query("192.0.2.1"); await query("192.0.2.1");
    assert.equal(constructed, 1);
    const pending = plugin.resolveDNS(null, "pending.invalid", ["192.0.2.20"]);
    for (let i = 21; i <= 36; i++) await query(`192.0.2.${i}`);
    assert.equal(constructed, 18);
    finish?.();
    assert.equal((await pending).success, true);
    await query("192.0.2.36"); assert.equal(constructed, 18);
    await query("192.0.2.20"); assert.equal(constructed, 19);
});

test("XSOverlay rejects ignored channels before formatting but keeps eligible delivery", async () => {
    let allow = false, reads = 0, delivered = 0;
    const store = { serverNotifications: false, dmNotifications: false, groupDmNotifications: false, botNotifications: false,
        pingColor: "fff", channelPingColor: "fff", lengthBasedTimeout: false, timeout: 3 };
    const plugin = load("src/plugins/xsOverlay/index.tsx", {
        ...commonMocks,
        "@components/Button": {}, "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@webpack": { findLazy: () => ({ DM: 1, GROUP_DM: 3 }), findByCodeLazy: () => () => true },
        "@webpack/common": {
            ChannelStore: { getChannel: () => ({ type: 1, name: "Fixture" }) },
            UserStore: { getCurrentUser: () => ({ id: "self" }) },
            IconUtils: { getUserAvatarURL: () => "https://fixture.invalid" }
        }
    }, {
        IS_WEB: true, VencordNative: { pluginHelpers: { XSOverlay: {} } },
        fetch: () => { delivered++; return new Promise(() => {}); }
    });
    const message = { channel_id: "fixture", author: { id: "other", username: "Fixture" }, embeds: [], mentions: [], mention_roles: [], attachments: [] };
    Object.defineProperty(message, "content", { get() { reads++; assert.ok(allow, "ignored formatting must not run"); return "hello"; } });
    plugin.flux.MESSAGE_CREATE({ message, optimistic: false });
    assert.equal(reads, 0); assert.equal(delivered, 0);
    allow = true; store.dmNotifications = true;
    plugin.flux.MESSAGE_CREATE({ message, optimistic: false });
    assert.equal(reads, 1); assert.equal(delivered, 1);
});

test("Spicetify non-invite accessories own no timer; invite timer cleans up", async () => {
    let accessory: (props: unknown) => any = () => {};
    let intervals = 0;
    const effects: (() => void | (() => void))[] = [];
    const plugin = load("src/testcordplugins/SpicetifyJam/index.tsx", {
        ...commonMocks,
        "@api/MessageAccessories": { addMessageAccessory: (_: string, render: typeof accessory) => { accessory = render; }, removeMessageAccessory() {} },
        "@api/Settings": { definePluginSettings: () => ({ store: { token: "a".repeat(48), port: 47891 } }) },
        "@components/Button": {},
        "@webpack/common": { ChannelStore: { getChannel: () => ({ isPrivate: () => true }) }, UserStore: { getCurrentUser: () => ({ id: "self" }) },
            React: { useReducer: () => [0, () => {}], useRef: () => ({ current: null }), useEffect: (fn: typeof effects[number]) => effects.push(fn) } }
    }, {
        VencordNative: { pluginHelpers: { SpicetifyJam: { start: async () => true, stop() {} } } },
        document: { createElement: () => ({ remove() {} }), head: { append() {} } },
        window: { setTimeout: () => 1, setInterval: () => 1, addEventListener() {}, removeEventListener() {} },
        setInterval: () => ++intervals, clearInterval: () => --intervals, clearTimeout() {},
        atob, TextDecoder
    });
    await plugin.start();
    const render = (content: string) => { effects.length = 0; const tree = accessory({ message: { content, channel_id: "fixture", author: { id: "other" }, timestamp: 0 } }); return tree.type(tree.props); };
    assert.equal(render("ordinary message"), null);
    effects.forEach(fn => fn()); assert.equal(intervals, 0);
    const invite = Buffer.from(JSON.stringify({ code: "one-two-three", end: 1 })).toString("base64");
    assert.ok(render(`https://jam.invalid/#${invite}`));
    const cleanups = effects.map(fn => fn()); assert.equal(intervals, 1);
    cleanups.forEach(fn => fn?.()); assert.equal(intervals, 0);
    plugin.stop();
});
