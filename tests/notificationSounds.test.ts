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

interface Config { src: string; volume: number; muteStreaming?: boolean; muteInvisible?: boolean; }
interface Audio { audio: string; volume: number; }
interface Action { type: string; optimistic?: boolean; message?: Record<string, unknown>; }

function harness() {
    const interceptors: ((action: Action) => boolean)[] = [];
    const microtasks: (() => void)[] = [];
    const store = { categories: {} as Record<string, Config>, sounds: {} as Record<string, Config>, debug: false };
    let channelType = 0;
    let suppressRoles = false;
    let suppressEveryone = false;
    let streaming = false;
    let status = "online";
    const names = ["message1", "message2", "message3", "mention1", "mention2", "mention3", "mute", "deafen", "unmute", "user_join"];
    names.push(...names.map(name => `winter_${name}`));
    const imports: Record<string, unknown> = {
        "./styles.css": {},
        "@api/AudioPlayer": { AudioType: { DISCORD: "discord" }, defaultAudioNames: () => names },
        "@api/DataStore": {},
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@utils/constants": { TestcordDevs: { visiuun: {} } },
        "@utils/Logger": { Logger: class { error(message: string, error: unknown) { throw new Error(message, { cause: error }); } } },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} },
        "@webpack/common": {
            ApplicationStreamingStore: { getCurrentUserActiveStream: () => streaming ? {} : null },
            ChannelStore: { getChannel: () => ({ id: "channel", type: channelType, guild_id: "guild" }) },
            SelectedChannelStore: { getChannelId: () => "other" },
            SelfPresenceStore: { getStatus: () => status },
            UserStore: { getCurrentUser: () => ({ id: "me" }) },
            GuildMemberStore: { getMember: () => ({ roles: ["myrole"] }) },
            UserGuildSettingsStore: {
                isSuppressRolesEnabled: () => suppressRoles, isSuppressEveryoneEnabled: () => suppressEveryone,
                isGuildOrCategoryOrChannelMuted: () => false
            },
            FluxDispatcher: { _interceptors: interceptors, addInterceptor: (callback: (action: Action) => boolean) => interceptors.push(callback) }
        }
    };
    const source = readFileSync(new URL("../src/testcordplugins/notificationSounds/index.tsx", import.meta.url), "utf8");
    const module = { exports: {} as { default: { start(): void; stop(): void; audioProcessor(data: Audio & { type: string; speed: number; }): void; }; } };
    vm.runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module, require: (id: string) => { assert.ok(id in imports, `Unexpected import: ${id}`); return imports[id]; },
        queueMicrotask: (callback: () => void) => microtasks.push(callback)
    });
    const plugin = module.exports.default;
    plugin.start();
    return {
        plugin, store, interceptors,
        setType: (value: number) => channelType = value,
        suppress: () => { suppressRoles = suppressEveryone = true; },
        stream: () => streaming = true,
        invisible: () => status = "invisible",
        message(overrides: Record<string, unknown> = {}) {
            return interceptors[0]({ type: "MESSAGE_CREATE", message: { author: { id: "other" }, channel_id: "channel", guild_id: "guild", content: "", mentions: [], mention_roles: [], mention_everyone: false, type: 0, ...overrides } });
        },
        sound(name = "message1") {
            const data = { audio: name, volume: 80, speed: 1, type: names.includes(name) ? "discord" : "url" };
            plugin.audioProcessor(data);
            return { audio: data.audio, volume: data.volume };
        },
        flush: () => { for (const callback of microtasks.splice(0)) callback(); }
    };
}

test("Message categories distinguish DMs, replies, direct mentions, role pings, and mass pings", () => {
    const h = harness();
    for (const [type, sound] of [[1, "message3"], [3, "message3"], [11, "message1"]] as const) {
        h.setType(type);
        assert.equal(h.message(), false);
        assert.equal(h.sound().audio, sound);
    }
    h.setType(0);
    for (const [category, message] of [
        ["mention", { mentions: [{ id: "me" }], content: "<@me>" }],
        ["reply", { mentions: ["me"], type: 19 }],
        ["role", { mention_roles: ["myrole"] }],
        ["everyone", { mention_everyone: true, content: "@everyone" }],
        ["here", { mention_everyone: true, content: "@here" }]
    ] as const) {
        h.store.categories[category] = { src: "d:deafen", volume: 50 };
        h.message(message);
        assert.deepEqual(h.sound(), { audio: "deafen", volume: 40 });
        delete h.store.categories[category];
    }
    h.suppress();
    h.message({ mention_roles: ["myrole"], mention_everyone: true, content: "@everyone" });
    assert.equal(h.sound().audio, "message1");
});

test("Silent and self messages cannot misclassify a later sound", () => {
    const h = harness();
    h.setType(1);
    h.message();
    h.flush();
    assert.equal(h.sound().audio, "message1");
    h.message();
    h.message({ author: { id: "me" } });
    assert.equal(h.sound().audio, "message1");
    h.message();
    assert.equal(h.sound().audio, "message3");
    assert.equal(h.sound().audio, "message1");
    h.plugin.stop();
    assert.equal(h.interceptors.length, 0);
});

test("Discord's sound, seasonal overrides, volume, and status muting work", () => {
    const h = harness();
    h.setType(1);
    h.store.categories.dm = { src: "keep", volume: 50 };
    h.message();
    assert.deepEqual(h.sound(), { audio: "message1", volume: 40 });
    h.store.sounds.mute = { src: "d:deafen", volume: 25 };
    assert.deepEqual(h.sound("winter_mute"), { audio: "deafen", volume: 20 });
    h.store.sounds.winter_mute = { src: "none", volume: 100 };
    assert.equal(h.sound("winter_mute").volume, 0);
    h.store.categories.dm = { src: "", volume: 100 };
    h.message();
    assert.equal(h.sound("winter_message1").audio, "winter_message3");
    h.store.categories.dm = { src: "d:message2", volume: 100, muteInvisible: true };
    h.invisible();
    h.message();
    assert.equal(h.sound().volume, 0);
    h.store.categories.dm = { src: "d:message2", volume: 100, muteStreaming: true };
    h.stream();
    h.message();
    assert.equal(h.sound().volume, 0);
    assert.equal(h.sound("https://example.com/audio.mp3").audio, "https://example.com/audio.mp3");
});
