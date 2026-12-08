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

function load(relative, mocks) {
    const module = { exports: {} };
    const { code } = transformSync(readFileSync(new URL(relative, import.meta.url), "utf8"), {
        loader: relative.endsWith("tsx") ? "tsx" : "ts", format: "cjs"
    });
    runInNewContext(code, {
        module, exports: module.exports, React: mocks["@webpack/common"]?.React,
        require(id) {
            assert.ok(Object.hasOwn(mocks, id), `Unexpected fixture import ${id}`);
            return { __esModule: true, ...mocks[id] };
        }
    });
    return module.exports;
}

function fixture() {
    let enabled = true;
    const override = { usernameColor: "12ab34", avatarUrl: "edited-avatar", flags: 0 };
    const store = { users: { u: override } };
    const subscriptions = [];
    const calls = [];
    const user = { id: "u", getAvatarURL(...args) { assert.equal(this, user); calls.push(args); return store.users.u.avatarUrl; } };
    const editSettings = {
        store,
        use(keys) { subscriptions.push(keys); return store; },
        withPrivateSettings() { return this; }
    };
    const pluginManager = { isPluginEnabled: name => name === "EditUsers" && enabled };
    const data = load("./data.ts", {
        "@api/PluginManager": pluginManager,
        "@api/Settings": { definePluginSettings: () => editSettings }
    });
    const member = Object.freeze({ colorString: "#112233", colorStrings: { primaryColor: "#112233", secondaryColor: "#445566" } });
    const common = {
        React: {
            createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
            Fragment: "fragment", isValidElement: element => !!element?.type
        },
        useState: value => [value, () => {}],
        ChannelStore: { getChannel: () => ({ guild_id: "g" }) },
        GuildStore: { getGuild: () => ({ id: "g" }) },
        GuildMemberStore: { getMember: () => member, getNick: () => "" },
        SelectedGuildStore: { getGuildId: () => "g" },
        RelationshipStore: { getNickname: () => "" },
        UsernameUtils: { getName: () => "fixture" },
        Avatar: "avatar"
    };
    const mocks = {
        "@api/PluginManager": pluginManager,
        "@api/Settings": {
            definePluginSettings(def) {
                const values = Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(option => option.default)?.value]));
                return { store: values, use: () => values };
            },
            migratePluginToSettings() {}, Settings: { plugins: {} }
        },
        "@components/ErrorBoundary": { default: { wrap: component => component } },
        "@equicordplugins/customUserColors": { default: { name: "CustomUserColors" }, getCustomColorString: () => undefined },
        "@plugins/showMeYourName": { default: { name: "ShowMeYourName" } },
        "@testcordplugins/editUsers/data": data,
        "@utils/constants": { Devs: {}, EquicordDevs: {} },
        "@utils/css": { classNameFactory: () => value => value },
        "@utils/discord": { hasGuildFeature: () => true },
        "@utils/guards": {},
        "@utils/Logger": { Logger: class { error(error) { throw error; } } },
        "@utils/types": { default: value => value, OptionType: {}, makeRange: () => [] },
        "@webpack": { findByCodeLazy: () => () => ({ colorString: "#112233" }) },
        "@webpack/common": common,
        "./styles.css": {}, "./style.css?managed": {},
        "./avatarPresentation": { getAvatarPresentation: () => ({ size: 16, borderRadius: "50%" }) }
    };
    return { data, override, store, user, member, subscriptions, calls, mocks, disable: () => { enabled = false; } };
}

test("name colors preserve enablement, legacy rows and role-color precedence", () => {
    const { data, override, store, disable } = fixture();
    assert.equal(data.getNameColor("u"), "#12ab34");
    assert.equal(data.getNameColor("u", "#112233"), undefined);
    override.flags = data.OverrideFlags.OverrideRoleColor;
    assert.equal(data.getNameColor("u", "#112233"), "#12ab34");
    assert.equal(data.getNameColor(undefined), undefined);
    assert.equal(data.getNameColor("missing"), undefined);
    store.users.u = { flags: 0 };
    assert.equal(data.getNameColor("u"), undefined);
    store.users.u = override;
    disable();
    assert.equal(data.getNameColor("u"), undefined);
});

test("avatar hook subscribes narrowly with stable keys and forwards native URL arguments", () => {
    const { data, user, override, subscriptions, calls } = fixture();
    assert.equal(data.useUserAvatarURL(user, "g", 32, true), "edited-avatar");
    assert.deepEqual(calls[0], ["g", 32, true]);
    override.avatarUrl = "updated-avatar";
    assert.equal(data.useUserAvatarURL(user, null, 16, false), "updated-avatar");
    assert.equal(data.useUserAvatarURL(undefined), undefined);
    assert.deepEqual(Array.from(subscriptions[0]), ["users"]);
    assert.equal(subscriptions.length, 3);
    assert.equal(subscriptions[0], subscriptions[1]);
    assert.equal(subscriptions[1], subscriptions[2]);
});

test("RoleColorEverywhere uses survivor colors without mutating guild gradients", () => {
    const { data, override, member, mocks, disable } = fixture();
    const plugin = load("../../plugins/roleColorEverywhere/index.tsx", mocks).default;
    assert.equal(plugin.getMember("u", "g").member, member);
    override.flags = data.OverrideFlags.OverrideRoleColor;
    const colored = plugin.getMember("u", "g").member;
    assert.equal(colored.colorString, "#12ab34");
    assert.equal(colored.colorStrings, null);
    assert.equal(member.colorStrings.secondaryColor, "#445566");
    const message = { author: { id: "u" }, state: "SENT" };
    assert.match(plugin.useMessageColorsStyle(message).color, /#12ab34/);
    assert.equal(plugin.useMessageColorsStyle({ ...message, state: "SEND_FAILED" }), undefined);
    disable();
    assert.equal(plugin.getMember("u", "g").member, member);
});

test("TypingTweaks and both MentionAvatars render paths subscribe through the survivor", () => {
    const { data, override, user, subscriptions, calls, mocks } = fixture();
    override.flags = data.OverrideFlags.OverrideRoleColor;
    const typing = load("../../plugins/typingTweaks/index.tsx", mocks).default;
    const [typingElement] = typing.renderTypingUsers({ guildId: "g", users: [user], children: [{ type: "strong" }] });
    const strong = typingElement.type(typingElement.props);
    assert.equal(strong.props.style.color, "#12ab34");
    assert.equal(strong.props.children[0].props.src, "edited-avatar");
    assert.deepEqual(calls[0], ["g", 128, undefined]);
    const mention = load("../../plugins/mentionAvatars/index.tsx", mocks).default;
    const inline = mention.UsernameAvatar({ message: { author: user, channel_id: "c" } });
    assert.equal(inline.type(inline.props).props.src, "edited-avatar");
    const username = mention.renderUsername({ user, username: "fixture" });
    assert.equal(username.props.children[0].props.src, "edited-avatar");
    assert.deepEqual(calls[1], ["g", 32, false]);
    assert.deepEqual(calls[2], ["g", 16, false]);
    assert.equal(subscriptions.length, 3);
});
