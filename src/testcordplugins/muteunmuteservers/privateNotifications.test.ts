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
    const requests: any[] = [], dispatches: any[] = [], toasts: any[] = [];
    const state = { confirm: true, fail: false, accountId: "me", send: null as (() => Promise<void>) | null, confirmHook: null as (() => Promise<boolean>) | null, channels: [{ id: "dm", type: 1 }, { id: "group", type: 3 }, { id: "guild", type: 0 }] };
    const overrides = { dm: { muted: false, message_notifications: 1, collapsed: true, flags: 8 }, other: { muted: true } };
    const module = { exports: {} as { default?: any; } };
    const element = (type: unknown, props: unknown) => ({ type, props });
    runInNewContext(transformSync(readFileSync(new URL("./implementation.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "test" }).code, {
        module, exports: module.exports, Date, Error,
        require(id: string) {
            if (id === "test/jsx-runtime") return { jsx: element, jsxs: element };
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@api/Settings") return { definePluginSettings: (def: Record<string, any>) => ({ def, store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find((o: any) => o.default)?.value])) }) };
            if (id === "@api/ContextMenu") return { addContextMenuPatch() {}, removeContextMenuPatch() {} };
            if (id.startsWith("@components/")) return { Button: "Button", Paragraph: "Paragraph" };
            if (id === "@utils/constants") return { TestcordDevs: { x2b: {} } };
            if (id === "@webpack") return { findByPropsLazy: () => ({ getGuilds: () => ({}) }) };
            if (id === "@webpack/common") return {
                UserStore: { getCurrentUser: () => ({ id: state.accountId }) },
                Alerts: { confirm: async () => state.confirmHook ? state.confirmHook() : state.confirm }, ChannelStore: { getSortedPrivateChannels: () => state.channels },
                Constants: { Endpoints: { USER_GUILD_SETTINGS: (id: string) => `/users/@me/guilds/${id}/settings` } },
                UserGuildSettingsStore: { getChannelOverrides: (guild: unknown) => { assert.equal(guild, null); return overrides; } },
                RestAPI: { patch: async (request: unknown) => { requests.push(request); if (state.fail) throw new Error("Forbidden"); await state.send?.(); } },
                FluxDispatcher: { dispatch: (event: unknown) => dispatches.push(event) },
                showToast: (message: string, type: string) => toasts.push({ message, type }),
                Toasts: { Type: { SUCCESS: "success", FAILURE: "failure", MESSAGE: "message" } },
                useState: () => [false, () => {}]
            };
            throw new Error(`Unexpected host access: ${id}`);
        }
    });
    const plugin = module.exports.default;
    const click = async (muted: boolean) => {
        const panel = plugin.settingsAboutComponent();
        const buttons = panel.props.children.filter((node: any) => node?.type === "Button");
        await buttons[muted ? 0 : 1].props.onClick();
    };
    return { plugin, state, requests, dispatches, toasts, overrides, click };
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("never changes notifications on startup and targets only selected private channel types", async () => {
    const h = loadPlugin();
    h.plugin.start();
    assert.equal(h.requests.length, 0);
    h.plugin.settings.store.privateTarget = "dms";
    h.plugin.settings.store.privateDuration = 900;
    const before = Date.now();
    await h.click(true);
    const request = h.requests[0];
    assert.equal(request.url, "/users/@me/guilds/@me/settings");
    assert.equal(request.rejectWithError, true);
    assert.deepEqual(Object.keys(request.body.channel_overrides), ["dm"]);
    assert.equal(request.body.channel_overrides.dm.muted, true);
    assert.equal(request.body.channel_overrides.dm.flags, 8);
    assert.equal(request.body.channel_overrides.dm.collapsed, true);
    assert.equal(request.body.channel_overrides.dm.message_notifications, 1);
    assert.equal(request.body.channel_overrides.dm.mute_config.selected_time_window, 900);
    assert.ok(Date.parse(request.body.channel_overrides.dm.mute_config.end_time) >= before + 900_000);
    assert.deepEqual(plain(h.overrides), { dm: { muted: false, message_notifications: 1, collapsed: true, flags: 8 }, other: { muted: true } });
    assert.equal(h.dispatches[0].type, "USER_GUILD_SETTINGS_CHANNEL_UPDATE_BULK");
    assert.equal(h.dispatches[0].guildId, null);
    assert.deepEqual(plain(h.dispatches[0].overrides), plain(request.body.channel_overrides));
    assert.equal(h.toasts.at(-1).type, "success");
});

test("supports group-only, both, indefinite mute and unmute without changing server fields", async () => {
    const h = loadPlugin();
    h.plugin.settings.store.privateTarget = "groups";
    await h.click(true);
    assert.deepEqual(plain(h.requests[0].body), { channel_overrides: { group: { muted: true, mute_config: { selected_time_window: -1, end_time: null } } } });
    h.plugin.settings.store.privateTarget = "both";
    await h.click(false);
    const changes = h.requests[1].body.channel_overrides;
    assert.deepEqual(Object.keys(changes), ["dm", "group"]);
    assert.equal(changes.dm.mute_config, null);
    assert.equal(changes.group.muted, false);
    assert.equal("suppress_everyone" in h.requests[1].body, false);
});

test("reports rejected REST requests, releases busy state, and never dispatches a false success", async () => {
    const h = loadPlugin();
    h.state.fail = true;
    await h.click(true);
    assert.equal(h.dispatches.length, 0);
    assert.equal(h.toasts.at(-1).type, "failure");
    assert.match(h.toasts.at(-1).message, /Forbidden/);
    h.state.fail = false;
    await h.click(true);
    assert.equal(h.requests.length, 2);
    assert.equal(h.dispatches.length, 1);
});

test("blocks parallel private updates and ignores completion after stop", async () => {
    const h = loadPlugin();
    let finish!: () => void;
    h.state.send = () => new Promise<void>(resolve => { finish = resolve; });
    const first = h.click(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    await h.click(false);
    assert.equal(h.requests.length, 1);
    h.plugin.stop();
    finish();
    await first;
    assert.equal(h.dispatches.length, 0);
    assert.equal(h.toasts.length, 0);
});

test("logout invalidates a pending private mute response before account-local dispatch", async () => {
    const h = loadPlugin();
    let finish!: () => void;
    h.state.send = () => new Promise<void>(resolve => { finish = resolve; });
    const pending = h.click(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    h.plugin.flux?.LOGOUT?.(); h.state.accountId = "new-account";
    finish(); await pending;
    assert.equal(h.dispatches.length, 0, "old response must not change the new account's local overrides");
    assert.equal(h.toasts.length, 0);
});

test("old account confirmation cannot authorize a request for a new account", async () => {
    const h = loadPlugin();
    let confirm!: (answer: boolean) => void;
    h.state.confirmHook = () => new Promise(resolve => { confirm = resolve; });
    const pending = h.click(true);
    h.state.accountId = "new-account";
    confirm(true); await pending;
    assert.equal(h.requests.length, 0);
});

test("old request completion does not release a new account's active-request guard", async () => {
    const h = loadPlugin();
    const finishes: (() => void)[] = [];
    h.state.send = () => new Promise<void>(resolve => { finishes.push(resolve); });
    const first = h.click(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    h.plugin.flux.LOGOUT(); h.state.accountId = "new-account";
    const second = h.click(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    finishes[0](); await first;
    const third = h.click(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    const requestCount = h.requests.length;
    finishes[1](); await second;
    finishes[2]?.(); await third;
    assert.equal(requestCount, 2);
});

test("cancellation, no matches and invalid settings do not send a request", async () => {
    const h = loadPlugin();
    h.state.confirm = false;
    await h.click(true);
    assert.equal(h.requests.length, 0);
    h.state.confirm = true;
    h.state.channels = [];
    await h.click(true);
    assert.match(h.toasts.at(-1).message, /No matching/);
    h.plugin.settings.store.privateDuration = NaN;
    await h.click(true);
    assert.equal(h.toasts.at(-1).type, "failure");
    assert.equal(h.requests.length, 0);
});
