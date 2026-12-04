/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

function loadPlugin() {
    const requests: any[] = [], handlers = new Map<string, (event: unknown) => Promise<void>>(), timers = new Map<number, () => void>();
    const state = { now: 10_000, fail: false, accountId: "me", send: null as (() => Promise<void>) | null };
    let buttonFactory: (() => any) | undefined;
    let timerId = 0;
    const module = { exports: {} as { default?: any; } };
    runInNewContext(transformSync(readFileSync(new URL("./index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "test" }).code, {
        module, exports: module.exports, Date: { now: () => state.now },
        setTimeout: (fn: () => void) => { timers.set(++timerId, fn); return timerId; },
        clearTimeout: (id: number) => timers.delete(id),
        require(id: string) {
            if (id === "test/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }) };
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@api/Settings") return { definePluginSettings: (def: Record<string, { default: unknown; }>) => ({ def, store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) }) };
            if (id === "@utils/Logger") return { Logger: class { error() {} } };
            if (id === "@api/HeaderBar") return { HeaderBarButton: "HeaderBarButton", addHeaderBarButton: (_: string, render: () => unknown) => { buttonFactory = render; }, removeHeaderBarButton() {} };
            if (id === "@webpack/common") return {
                React: { useState: (value: unknown) => [value, () => {}] }, UserStore: { getCurrentUser: () => ({ id: state.accountId }) },
                ChannelStore: { getChannel: (cid: string) => ({ type: cid === "dm" ? 1 : cid === "group" ? 3 : 0 }) },
                Constants: { Endpoints: { MESSAGES: (cid: string) => `/channels/${cid}/messages` } },
                FluxDispatcher: { subscribe: (name: string, handler: (event: unknown) => Promise<void>) => handlers.set(name, handler), unsubscribe: (name: string) => handlers.delete(name) },
                RestAPI: { post: async (request: unknown) => { requests.push(request); if (state.fail) throw new Error("Rejected"); await state.send?.(); } },
                Toasts: { show() {}, Type: {}, genId: () => "toast" }
            };
            throw new Error(`Unexpected host access: ${id}`);
        }
    });
    const plugin = module.exports.default;
    const toggle = () => { assert.ok(buttonFactory); const node = buttonFactory(); node.type().props.onClick(); };
    const emit = async (author = "other", cid = "dm", guild_id?: string) => {
        await handlers.get("MESSAGE_CREATE")?.({ message: { author: { id: author }, channel_id: cid, guild_id } });
    };
    return { plugin, state, requests, timers, toggle, emit };
}

test("keeps cooldown, group replies, message and opt-in defaults", async () => {
    const h = loadPlugin();
    assert.equal(h.plugin.settings.store.replyOnce, false);
    assert.equal(h.plugin.settings.store.oneToOneOnly, false);
    assert.equal(h.plugin.settings.store.cooldownMinutes, 30);
    h.plugin.start();
    await h.emit();
    assert.equal(h.requests.length, 0);
    h.toggle();
    await h.emit("other", "group");
    await h.emit("other", "dm");
    assert.equal(h.requests.length, 1);
    h.state.now += 30 * 60_000;
    await h.emit("other", "group");
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[0].body.content, "I'm away right now, I'll get back to you soon.");
    assert.equal(h.requests[0].url, "/channels/group/messages");
    assert.equal(h.requests[0].rejectWithError, true);
    await h.emit("me");
    await h.emit("server", "guild", "guild");
    assert.equal(h.requests.length, 2);
});

test("strict replyOnce lasts across cooldowns and resets only for a new Away session", async () => {
    const h = loadPlugin();
    h.plugin.settings.store.replyOnce = true;
    h.plugin.start();
    h.toggle();
    await h.emit();
    h.state.now += 10 * 60 * 60_000;
    await h.emit("other", "group");
    assert.equal(h.requests.length, 1);
    await h.emit("second");
    assert.equal(h.requests.length, 2);
    h.toggle();
    h.toggle();
    await h.emit();
    assert.equal(h.requests.length, 3);
});

test("1:1 restriction consults ChannelStore and rejects group or guild channels", async () => {
    const h = loadPlugin();
    h.plugin.settings.store.oneToOneOnly = true;
    h.plugin.start();
    h.toggle();
    await h.emit("group-user", "group");
    await h.emit("guild-user", "guild");
    await h.emit("dm-user", "dm");
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].url, "/channels/dm/messages");
});

test("strict replies are reserved in flight, release on rejection, and ignore old-session completion", async () => {
    const h = loadPlugin();
    h.plugin.settings.store.replyOnce = true;
    h.plugin.settings.store.cooldownMinutes = 0;
    h.plugin.start();
    h.toggle();
    let finish!: () => void;
    h.state.send = () => new Promise<void>(resolve => { finish = resolve; });
    const first = h.emit();
    await h.emit();
    assert.equal(h.requests.length, 1);
    h.toggle();
    h.toggle();
    finish();
    await first;
    h.state.send = null;
    h.state.fail = true;
    await h.emit();
    h.state.fail = false;
    await h.emit();
    await h.emit();
    assert.equal(h.requests.length, 3);
});

test("logout ends Away and a pending old-account reply cannot repopulate a new session", async () => {
    const h = loadPlugin();
    h.plugin.start(); h.toggle();
    let finish!: () => void;
    h.state.send = () => new Promise<void>(resolve => { finish = resolve; });
    const first = h.emit();
    h.plugin.flux?.LOGOUT?.();
    h.state.accountId = "new-account";
    h.plugin.flux?.CONNECTION_OPEN?.();
    finish(); await first; h.state.send = null;
    await h.emit();
    assert.equal(h.requests.length, 1, "Away must not silently remain active after account change");
    h.toggle(); await h.emit();
    assert.equal(h.requests.length, 2, "old-account cooldown must not leak to a new Away session");
});

test("same-account reconnect keeps the once-per-Away-session history", async () => {
    const h = loadPlugin(); h.plugin.start(); h.plugin.settings.store.replyOnce = true;
    h.toggle(); await h.emit();
    h.plugin.flux.CONNECTION_OPEN();
    h.state.now += 60 * 60_000;
    await h.emit("new-author"); await h.emit();
    assert.equal(h.requests.length, 2, "reconnect must neither turn Away off nor reset replied authors");
    h.plugin.stop();
});

test("idle activation starts one session and stop clears timers and reply history", async () => {
    const h = loadPlugin();
    h.plugin.settings.store.replyOnce = true;
    h.plugin.settings.store.idleMinutes = 1;
    h.plugin.start();
    assert.equal(h.timers.size, 1);
    [...h.timers.values()][0]();
    await h.emit();
    await h.emit();
    assert.equal(h.requests.length, 1);
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
    h.plugin.start();
    [...h.timers.values()][0]();
    await h.emit();
    assert.equal(h.requests.length, 2);
    h.plugin.stop();
});
