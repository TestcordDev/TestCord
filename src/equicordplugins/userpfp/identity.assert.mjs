/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run from the repository root: node src/equicordplugins/userpfp/identity.assert.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import ts from "typescript";

function loadPlugin(file, mocks) {
    const module = { exports: {} };
    const { outputText } = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React }
    });
    const shared = {
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: {} },
        "@utils/constants": { Devs: {}, EquicordDevs: {} },
        "@utils/css": { classNameFactory: () => () => "" },
        "@utils/Logger": { Logger: class { error(...args) { throw new Error(args.join(" ")); } } },
        "@api/Settings": {
            definePluginSettings: def => ({
                def,
                store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(option => option.default)?.value]))
            })
        },
        "@webpack": { extractAndLoadChunksLazy: () => () => Promise.resolve() }
    };
    runInNewContext(outputText, {
        module, exports: module.exports, URL, IS_DEV: false,
        require: name => mocks[name] ?? shared[name] ?? {}
    }, { filename: file });
    return module.exports.default;
}

test("server-avatar override uses the global or default avatar, never the guild avatar", () => {
    let user = { id: "123", avatar: null };
    let originalCalls = 0;
    const plugin = loadPlugin("./index.tsx", {
        "@webpack/common": {
            UserStore: { getUser: () => user },
            IconUtils: {
                getUserAvatarURL: (value, animated, size) => `${value.avatar ?? "default"}:${animated}:${size}`,
                getDefaultAvatarURL: id => `default:${id}`
            }
        }
    });
    const hook = plugin.getAvatarServerHook(() => { originalCalls++; return "guild-avatar"; });
    const config = { userId: "123", avatar: "guild-hash", size: 128, canAnimate: true };
    assert.equal(hook(config), "default:true:128");
    user = undefined;
    assert.equal(hook(config), "default:123");
    user = { id: "123", avatar: "a_global" };
    assert.equal(hook(config), "a_global:true:128");
    plugin.data.avatars["123"] = "data:image/png;base64,AA==";
    assert.equal(hook(config), "data:image/png;base64,AA==");
    plugin.data.avatars["123"] = "https://example.com/avatar.png";
    assert.equal(hook(config), "https://example.com/avatar.png?size=128");
    delete plugin.data.avatars["123"];
    assert.equal(originalCalls, 0);
    assert.equal(hook({ userId: "123" }), "guild-avatar");
    assert.equal(originalCalls, 1);
    assert.deepEqual(config, { userId: "123", avatar: "guild-hash", size: 128, canAnimate: true });
});

test("whitelisted group-DM authors bypass without mentions; existing gates remain", async () => {
    const state = { status: "dnd", focused: false, currentChannel: "other", privateCalls: 0, notifications: [], channel: undefined };
    const plugin = loadPlugin("../bypassStatus/index.tsx", {
        "@api/AudioPlayer": { playAudio() { throw new Error("sound disabled for this check"); } },
        "@api/index": { Notifications: { showNotification: async notification => state.notifications.push(notification) } },
        "@api/UserSettings": { getUserSettingLazy: () => ({ getSetting: () => state.status }) },
        "@utils/discord": { getCurrentChannel: () => ({ id: state.currentChannel }) },
        "@webpack/common": {
            ChannelActionCreators: { getOrEnsurePrivateChannel: async () => { state.privateCalls++; return "dm"; } },
            ChannelStore: { getChannel: () => state.channel },
            MessageStore: { getMessage: () => undefined },
            GuildMemberStore: { getMember: () => ({ roles: [] }) },
            UserGuildSettingsStore: { isSuppressRolesEnabled: () => false, isSuppressEveryoneEnabled: () => false },
            PresenceStore: { getStatus: () => state.status },
            UserStore: { getCurrentUser: () => ({ id: "self" }), getUser: () => ({ getAvatarURL: () => "avatar" }) },
            WindowStore: { isFocused: () => state.focused }
        }
    });
    Object.assign(plugin.settings.store, { users: "chosen", notificationSound: false, allowOutsideOfDms: false });
    async function check({ type = "group", author = "chosen", mentioned = false, flags = 0, status = "dnd", focused = false, current = "other", outside = false, sending = false } = {}, expected) {
        const guildId = type === "guild" ? "guild" : undefined;
        state.channel = type === "missing" ? undefined : { guild_id: guildId, isPrivate: () => type !== "guild" };
        Object.assign(state, { status, focused, currentChannel: current, privateCalls: 0 });
        state.notifications.length = 0;
        plugin.settings.store.allowOutsideOfDms = outside;
        await plugin.flux.MESSAGE_CREATE({
            channelId: type === "missing" ? "dm" : type, guildId,
            message: { id: "message", channel_id: type === "missing" ? "dm" : type, author: { id: author }, state: sending ? "SENDING" : "SENT", content: "hello", flags, mentions: mentioned ? ["self"] : [], mention_roles: [] }
        });
        assert.equal(state.notifications.length, expected, JSON.stringify({ type, author, mentioned, flags, status, focused, current, outside, sending }));
    }
    await check({}, 1);
    assert.equal(state.privateCalls, 0, "group messages must not create a separate 1:1 DM");
    await check({ type: "dm" }, 1);
    await check({ author: "other" }, 0);
    await check({ status: "online" }, 0);
    await check({ flags: 1 << 12 }, 0);
    await check({ focused: true, current: "group" }, 0);
    await check({ focused: false, current: "group" }, 1);
    await check({ author: "self" }, 0);
    await check({ sending: true }, 0);
    await check({ type: "guild", outside: true }, 0);
    await check({ type: "guild", mentioned: true }, 0);
    await check({ type: "guild", mentioned: true, outside: true }, 1);
    await check({ type: "missing" }, 1);
    assert.equal(state.privateCalls, 1, "uncached 1:1 DM detection is preserved");
});
