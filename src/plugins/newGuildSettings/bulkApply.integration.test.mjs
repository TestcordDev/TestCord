/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

import { build } from "esbuild";

const output = await build({
    entryPoints: [new URL("./index.tsx", import.meta.url).pathname], bundle: true, write: false,
    format: "cjs", platform: "node", jsx: "transform", jsxFactory: "React.createElement",
    plugins: [{ name: "fixture-boundaries", setup(build) {
        build.onResolve({ filter: /^@/ }, args => ({ path: args.path, external: true }));
    } }]
});

function fixture() {
    const calls = [], dispatched = [], hidden = [], toasts = [];
    const defaults = { guild: false, messages: 3, everyone: false, role: true, highlights: false, events: true, mobilePush: true, showAllChannels: true, voiceChannels: true };
    const settings = { store: new Proxy({}, { get: (_, key) => defaults[key] }) };
    const common = {
        GuildStore: { getGuilds: () => ({ "1": {}, "2": {} }) },
        UserGuildSettingsStore: { getGuildFlags: () => 16385 },
        Constants: { Endpoints: { USER_GUILD_SETTINGS: id => `/fixture/guilds/${id}/settings` } },
        RestAPI: { patch: async request => { calls.push(request); return { status: 200 }; } },
        FluxDispatcher: { dispatch: event => dispatched.push(event) },
        Alerts: { confirm: async () => true },
        ChannelStore: { getChannelIds: id => [`v${id}`], getChannel: () => ({ isGuildVocal: () => true }) },
        CollapsedVoiceChannelStore: { isCollapsed: () => false },
        showToast: value => toasts.push(value),
        useState: () => [0, () => {}], useEffect: () => {}
    };
    const require = createRequire(import.meta.url);
    const context = {
        exports: {}, module: { exports: {} }, AbortController, setTimeout, clearTimeout, Date,
        React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
        require(id) {
            if (id === "@api/Settings") return { definePluginSettings: () => settings };
            if (id === "@api/ContextMenu") return {};
            if (id === "@components/Button") return { Button: "Button" };
            if (id === "@components/Paragraph") return { Paragraph: "Paragraph" };
            if (id === "@components/Icons") return { CogWheel: "CogWheel" };
            if (id === "@utils/constants") return { Devs: {} };
            if (id === "@utils/misc") return {};
            if (id === "@utils/types") return { __esModule: true, default: value => value, OptionType: {} };
            if (id === "@vencord/discord-types/enums") return { GuildSettingsFlags: { OPT_IN_CHANNELS_ON: 16384, OPT_IN_CHANNELS_OFF: 8192 } };
            if (id === "@webpack/common") return common;
            if (id === "@webpack") return {
                findByPropsLazy: () => ({ updateGuildNotificationSettings() { assert.fail("legacy join action must not run"); }, update: id => hidden.push(id) }),
                findByCodeLazy: () => () => true,
                mapMangledModuleLazy: () => ({ toggleShowAllChannels() { assert.fail("must not blindly toggle flags"); } })
            };
            return require(id);
        }
    };
    vm.runInNewContext(output.outputFiles[0].text, context);
    const plugin = context.module.exports.default;
    const controls = () => plugin.settingsAboutComponent().props.children.filter(child => child?.type === "Button");
    return { plugin, calls, dispatched, hidden, common, toasts, apply: () => controls()[0].props.onClick() };
}

test("bulk UI reads unmaterialized defaults, preserves unrelated opt-in bits and updates each guild serially", async () => {
    const f = fixture();
    await f.apply();
    assert.equal(f.calls.length, 2);
    for (const call of f.calls) {
        assert.equal(call.body.muted, false);
        assert.equal(call.body.mobile_push, false);
        assert.equal(call.body.suppress_everyone, false);
        assert.equal(call.body.suppress_roles, true);
        assert.equal(call.body.mute_scheduled_events, true);
        assert.equal(call.body.flags, 8193);
        assert.equal("message_notifications" in call.body, false);
        assert.equal(call.retries, 0);
        assert.equal(call.rejectWithError, true);
    }
    assert.deepEqual(f.hidden, ["v1", "v2"]);
    assert.equal(f.dispatched.length, 2);
    assert.match(f.toasts.at(-1).text, /Applied to 2\/2/);
});

test("stopping during confirmation or an in-flight request prevents later mutations", async () => {
    const confirmation = fixture();
    let confirm;
    confirmation.common.Alerts.confirm = () => new Promise(resolve => { confirm = resolve; });
    const pendingConfirmation = confirmation.apply();
    confirmation.plugin.stop();
    confirm(true);
    await pendingConfirmation;
    assert.equal(confirmation.calls.length, 0);

    const inflight = fixture();
    let finish, started;
    const requestStarted = new Promise(resolve => { started = resolve; });
    inflight.common.RestAPI.patch = request => {
        inflight.calls.push(request);
        started();
        return new Promise(resolve => { finish = resolve; });
    };
    const pendingRequest = inflight.apply();
    await requestStarted;
    inflight.plugin.stop();
    finish({ status: 200 });
    await pendingRequest;
    assert.equal(inflight.calls.length, 1);
    assert.equal(inflight.dispatched.length, 0);
    assert.equal(inflight.hidden.length, 0);
});
