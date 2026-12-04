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

async function loadPlugin() {
    const sent: any[] = [], timers = new Map<number, { callback: () => Promise<void>; delay: number; }>();
    let timerId = 0;
    const records = new Map<string, unknown>([["AutoReplyContent_rules", [{ id: "legacy-rule", trigger: "hello*", reply: "First {user}\nSecond {user}" }]], ["AutoReplyContent_migrated", true]]);
    const state = { now: 10_000, random: 0, fail: false };
    const module = { exports: {} as { default?: any; } };
    runInNewContext(transformSync(readFileSync(new URL("./index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "test" }).code, {
        module, exports: module.exports, Date: { now: () => state.now }, Math: { random: () => state.random, floor: Math.floor, max: Math.max },
        setTimeout: (callback: () => Promise<void>, delay: number) => { timers.set(++timerId, { callback, delay }); return timerId; },
        clearTimeout: (id: number) => timers.delete(id),
        require(id: string) {
            if (id === "test/jsx-runtime") return { jsx: () => null, jsxs: () => null };
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@api/Settings") return {
                migratePluginSetting() {},
                definePluginSettings: (def: Record<string, { default: unknown; }>) => {
                    const store = Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default]));
                    const settings = { def, store, plain: store, withPrivateSettings: () => settings };
                    return settings;
                }
            };
            if (id === "@api/DataStore") return { get: async (key: string) => records.get(key), set: async (key: string, value: unknown) => records.set(key, value), setMany: async () => assert.fail("Existing rules should not be migrated") };
            if (id === "@utils/Logger") return { Logger: class { error() {} } };
            if (id === "@utils/constants") return { TestcordDevs: {} };
            if (id === "@utils/discord") return { sendMessage: async (channel: string, body: unknown) => { if (state.fail) throw new Error("Rejected"); sent.push({ channel, body }); } };
            if (id === "@utils/react") return {};
            if (id.startsWith("@components/")) return {};
            if (id === "@webpack/common") return { UserStore: { getCurrentUser: () => ({ id: "me" }) } };
            throw new Error(`Unexpected host access: ${id}`);
        }
    });
    const plugin = module.exports.default;
    plugin.start();
    await new Promise<void>(resolve => setImmediate(resolve));
    let sequence = 0;
    const emit = (author = "123456789012345678", content = "hello world", channel = "channel", extra = {}) => plugin.flux.MESSAGE_CREATE({ message: { id: String(++sequence), content, channel_id: channel, author: { id: author, username: "Reader" }, guild_id: "guild", ...extra } });
    const flush = async () => {
        for (const [id, timer] of [...timers]) {
            timers.delete(id);
            await timer.callback();
        }
    };
    return { plugin, state, sent, timers, records, emit, flush };
}

test("leaves existing rules, any-author defaults, random newline replies and delay intact", async () => {
    const h = await loadPlugin();
    assert.equal(h.plugin.settings.store.targetUserId, "");
    assert.equal(h.plugin.settings.store.delayMs, 500);
    assert.equal(h.plugin.settings.store.perUserCooldownMs, 10_000);
    h.state.random = 0.9;
    h.emit();
    assert.equal(h.sent.length, 0);
    assert.equal([...h.timers.values()][0].delay, 500);
    await h.flush();
    assert.equal(h.sent[0].channel, "channel");
    assert.equal(h.sent[0].body.content, "Second Reader");
    assert.equal(h.sent.length, 1);
    assert.deepEqual(h.records.get("AutoReplyContent_rules"), [{ id: "legacy-rule", trigger: "hello*", reply: "First {user}\nSecond {user}" }]);
});

test("combines exact author targeting with trigger rules and channel allowlists", async () => {
    const h = await loadPlugin();
    Object.assign(h.plugin.settings.store, { targetUserId: " 123456789012345678 ", channelId: "allowed", channelWhitelist: "extra, third" });
    h.emit("999999999999999999", "hello world", "allowed");
    h.emit("123456789012345678", "no trigger", "allowed");
    h.emit("123456789012345678", "hello world", "blocked");
    assert.equal(h.timers.size, 0);
    h.emit("123456789012345678", "hello world", "extra");
    await h.flush();
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].channel, "extra");
    h.state.now += 10_000;
    h.emit("123456789012345678", "hello world", "allowed");
    await h.flush();
    assert.equal(h.sent.length, 2);
});

test("rechecks an author filter changed during a pending response and stops cleanly", async () => {
    const h = await loadPlugin();
    h.emit();
    h.plugin.settings.store.targetUserId = "999999999999999999";
    await h.flush();
    assert.equal(h.sent.length, 0);
    h.emit("999999999999999999");
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
    await h.flush();
    assert.equal(h.sent.length, 0);
});

test("keeps self, bot, DM and cooldown exclusions, and ignores non-target activity", async () => {
    const h = await loadPlugin();
    Object.assign(h.plugin.settings.store, { targetUserId: "123456789012345678", onlyInDMs: true });
    h.emit();
    assert.equal(h.timers.size, 0);
    h.emit("123456789012345678", "hello world", "channel", { guild_id: undefined });
    h.emit("999999999999999999", "hello world", "channel", { guild_id: undefined });
    await h.flush();
    assert.equal(h.sent.length, 1);
    h.emit("123456789012345678", "hello world", "channel", { guild_id: undefined });
    await h.flush();
    assert.equal(h.sent.length, 1);
    h.plugin.settings.store.targetUserId = "";
    h.emit("me", "hello world", "channel", { guild_id: undefined });
    h.emit("123456789012345678", "hello world", "channel", { guild_id: undefined, author: { id: "bot", bot: true } });
    assert.equal(h.timers.size, 0);
});

test("validates the optional target ID at the settings boundary", async () => {
    const h = await loadPlugin();
    const validate = h.plugin.settings.def.targetUserId.isValid;
    for (const value of ["", "  ", "123456789012345678", " 123456789012345678 "]) assert.equal(validate(value), true);
    for (const value of [123, null, {}, "someone", "123", "123456789012345678|999999999999999999"]) assert.notEqual(validate(value), true);
});
