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

const { code } = transformSync(readFileSync(new URL("./index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs" });

function fixture(saved = {}) {
    const raw = { ...saved };
    const dispatched = [];
    const replies = [];
    const header = new Map();
    const toolbar = new Map();
    const cleanups = [];
    let settings;
    const module = { exports: {} };
    const React = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Fragment: "fragment" };
    const headerAPI = {
        HeaderBarButton: "header", ChannelToolbarButton: "toolbar",
        addHeaderBarButton: (id, render) => header.set(id, render),
        addChannelToolbarButton: (id, render) => toolbar.set(id, render),
        removeHeaderBarButton: id => header.delete(id),
        removeChannelToolbarButton: id => toolbar.delete(id)
    };
    const channels = { c: { id: "c", guild_id: "g" }, other: { id: "other", guild_id: "other-g" }, dm: { id: "dm" } };
    const mocks = {
        "@api/ChatButtons": { ChatBarButton: "chat" },
        "@api/Commands": {
            ApplicationCommandInputType: {}, ApplicationCommandOptionType: {},
            findOption: (args, name, fallback) => args[name] ?? fallback,
            sendBotMessage: (channelId, message) => replies.push({ channelId, ...message })
        },
        "@api/ContextMenu": { findGroupChildrenByChildId: () => undefined },
        "@api/HeaderBar": headerAPI,
        "@api/PluginManager": { plugins: {} },
        "@api/Settings": {
            SettingsStore: { plain: { plugins: { SilentTyping: raw } }, markAsChanged() {} },
            migratePluginSetting(plugin, next, old) {
                assert.equal(plugin, "SilentTyping");
                if (Object.hasOwn(raw, old) && !Object.hasOwn(raw, next)) {
                    raw[next] = raw[old];
                    delete raw[old];
                }
            },
            definePluginSettings(def) {
                const store = new Proxy(raw, {
                    get(target, key) {
                        if (!Object.hasOwn(target, key) && def[key]) target[key] = def[key].default ?? def[key].options?.find(option => option.default)?.value;
                        return target[key];
                    }
                });
                settings = { store, def, use: () => store };
                return settings;
            }
        },
        "@components/settings": {},
        "@utils/constants": { Devs: {}, EquicordDevs: {} },
        "@utils/react": { useForceUpdater: () => () => {} },
        "@utils/types": { default: value => value, OptionType: {} },
        "@webpack/common": {
            React, ChannelStore: { getChannel: id => channels[id] },
            FluxDispatcher: { dispatch: event => dispatched.push(event) },
            MessageStore: { getLastEditableMessage: () => undefined },
            SelectedChannelStore: { getVoiceChannelId: () => undefined },
            UserStore: { getCurrentUser: () => ({ id: "self" }) },
            useEffect: effect => cleanups.push(effect())
        }
    };
    runInNewContext(code, {
        module, exports: module.exports, React,
        require(id) {
            assert.ok(Object.hasOwn(mocks, id), `Unexpected fixture import ${id}`);
            return { __esModule: true, ...mocks[id] };
        }
    });
    return { plugin: module.exports.default, settings, raw, dispatched, replies, header, toolbar, channels, cleanups };
}

test("saved global off and icon visibility migrate before defaults are read", async () => {
    const { plugin, settings, raw, dispatched } = fixture({ isEnabled: false, showIcon: false, specificChats: true, disabledFor: "g, dm" });
    assert.equal(settings.store.enabledGlobally, false);
    assert.equal(settings.store.chatIcon, false);
    await plugin.startTyping("other");
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].channelId, "other");
    assert.equal(Object.hasOwn(raw, "isEnabled"), false);
    assert.equal(Object.hasOwn(raw, "specificChats"), false);
});

test("saved guild and DM exclusions retain their conditional meaning", async () => {
    const active = fixture({ isEnabled: true, specificChats: true, disabledFor: " g, dm, " });
    await active.plugin.startTyping("c");
    await active.plugin.startTyping("dm");
    await active.plugin.startTyping("other");
    assert.deepEqual(active.dispatched.map(event => event.channelId), ["c", "dm"]);
    const inactive = fixture({ isEnabled: true, specificChats: false, disabledFor: "g, dm" });
    await inactive.plugin.startTyping("c");
    await inactive.plugin.startTyping("dm");
    assert.equal(inactive.dispatched.length, 0);
    assert.equal(inactive.settings.store.chatIconLeftClickAction, "global");
});

test("migrated per-chat clicks toggle guilds and DMs and re-enable a saved global off", () => {
    const { plugin, settings, channels } = fixture({ isEnabled: true, specificChats: true, disabledFor: "" });
    const click = channel => plugin.chatBarButton.render({ channel, type: { analyticsName: "normal" } }).props.onClick({ button: 0 });
    click(channels.c);
    assert.equal(settings.store.disabledLocations, "g");
    click(channels.dm);
    assert.equal(settings.store.disabledLocations, "g, dm");
    settings.store.enabledGlobally = false;
    click(channels.c);
    assert.equal(settings.store.enabledGlobally, true);
    assert.equal(settings.store.disabledLocations, "g, dm");
    click(channels.c);
    assert.equal(settings.store.disabledLocations, "dm");
    const malformed = fixture({ isEnabled: true, specificChats: true, disabledFor: 1 });
    assert.equal(malformed.settings.store.disabledLocations, "");
});

test("migration is one-shot and does not overwrite explicit survivor settings", () => {
    const first = fixture({ isEnabled: false, specificChats: true, disabledFor: "g", showIcon: false });
    first.settings.store.enabledGlobally = true;
    first.settings.store.disabledLocations = "dm";
    const second = fixture(first.raw);
    assert.equal(second.settings.store.enabledGlobally, true);
    assert.equal(second.settings.store.disabledLocations, "dm");
    const mixed = fixture({ isEnabled: false, enabledGlobally: true, showIcon: false, chatIcon: true, specificChats: true, disabledFor: "g", disabledLocations: "dm", defaultHidden: false, chatIconLeftClickAction: "channel" });
    assert.equal(mixed.settings.store.enabledGlobally, true);
    assert.equal(mixed.settings.store.chatIcon, true);
    assert.equal(mixed.settings.store.disabledLocations, "dm");
    assert.equal(mixed.settings.store.defaultHidden, false);
    assert.equal(mixed.settings.store.chatIconLeftClickAction, "channel");
});

test("legacy header and toolbar locations register one global toggle and clean up", () => {
    for (const location of ["chatbar", "headerbar", "channeltoolbar", "disabled"]) {
        const { plugin, settings, header, toolbar, channels } = fixture({ isEnabled: false, showIcon: true, location });
        plugin.start();
        assert.equal(header.size, Number(location === "headerbar"));
        assert.equal(toolbar.size, Number(location === "channeltoolbar"));
        const render = header.get("SilentTyping") ?? toolbar.get("SilentTyping");
        if (render) {
            const renderButton = () => {
                const element = render();
                return element.type(element.props);
            };
            const button = renderButton();
            assert.equal(button.props.tooltip, "Silent Typing: OFF");
            button.props.onClick();
            assert.equal(settings.store.enabledGlobally, true);
            assert.equal(renderButton().props.tooltip, "Silent Typing: ON");
            settings.store.chatIcon = false;
            assert.equal(renderButton(), null);
        }
        const chat = plugin.chatBarButton.render({ channel: channels.c, type: { analyticsName: "normal" } });
        assert.equal(chat?.type ?? null, location === "chatbar" ? "chat" : null);
        plugin.stop();
        assert.equal(header.size + toolbar.size, 0);
    }
});

test("silenttype alias retains explicit boolean and no-argument toggle behavior", async () => {
    const { plugin, settings, replies, channels } = fixture({ isEnabled: true });
    assert.ok(plugin.commands.some(command => command.name === "silent-typing"));
    const alias = plugin.commands.find(command => command.name === "silenttype");
    assert.ok(alias);
    await alias.execute({ value: false }, { channel: channels.c });
    assert.equal(settings.store.enabledGlobally, false);
    assert.equal(replies.at(-1).content, "Silent typing disabled!");
    await alias.execute({}, { channel: channels.c });
    assert.equal(settings.store.enabledGlobally, true);
    assert.equal(replies.at(-1).content, "Silent typing enabled!");
});
