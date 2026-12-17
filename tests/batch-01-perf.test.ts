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

test("RpcMirror releases cleared activity keys and does not dispatch redundant removals", () => {
    const maps: Map<unknown, unknown>[] = [];
    class TrackedMap extends Map {
        constructor() { super(); maps.push(this); }
    }
    const events: unknown[] = [];
    let channel = { onmessage: (_event: { data: unknown; }) => {} };
    const module = { exports: {} as { default: { start(): void; stop(): void; }; } };
    runInNewContext(transformSync(readFileSync(new URL("../src/testcordplugins/rpcMirror/index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports, Map: TrackedMap, VencordNative: undefined,
        BroadcastChannel: class { onmessage = (_event: { data: unknown; }) => {}; constructor() { channel = this; } close() {} },
        setInterval: () => 1, clearInterval() {},
        require(id: string) {
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@utils/constants") return { TestcordDevs: {} };
            if (id === "@utils/Logger") return { Logger: class { debug() {} } };
            if (id === "@vencord/discord-types/enums") return { ActivityType: { CUSTOM_STATUS: 4, LISTENING: 2 } };
            if (id === "@api/Settings") return { definePluginSettings: () => ({ store: { mirrorActivities: true, shareMyActivity: true, ignoredApps: "", pollInterval: 5 } }) };
            if (id === "@webpack/common") return { UserStore: { getCurrentUser() {} }, FluxDispatcher: { dispatch: (e: unknown) => events.push(e) }, lodash: { cloneDeep: (v: unknown) => v } };
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    const plugin = module.exports.default;
    plugin.start();
    const send = (key: string, activityJson: string | null) => channel.onmessage({ data: { key, activityJson, owner: "other" } });
    for (let i = 0; i < 1000; i++) {
        send(`app${i}`, '{"name":"Game","type":0}');
        send(`app${i}`, null);
        send(`app${i}`, null);
    }
    assert.equal(events.length, 2000);
    assert.equal(maps.reduce((n, map) => n + map.size, 0), 0, "no per-activity tombstones survive removal");
    send("stillActive", '{"name":"Game","type":0}');
    plugin.stop();
    assert.equal(maps.reduce((n, map) => n + map.size, 0), 0, "stop releases remote activity records");
});

test("UnitConverter keeps conversions until dismissal or stop and releases them on stop", () => {
    const accessory = { exports: {} as { setConversion(id: string, text: string): void; hasConversion(id: string): boolean; } };
    const plugin = { exports: {} as { default: { start(): void; stop(): void; }; } };
    const require = (id: string) => {
        if (id.endsWith(".css")) return {};
        if (id === "@api/MessageAccessories") return { rerenderMessageAccessories() {}, addMessageAccessory() {}, removeMessageAccessory() {} };
        if (id === "@utils/css") return { classNameFactory: () => () => "" };
        if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
        if (id === "@utils/constants") return { Devs: {} };
        if (id === "@api/Settings") return { definePluginSettings: () => ({}) };
        if (id === "@webpack/common") return {};
        if (id === "./converter") return {};
        if (id === "./ConverterAccessory") return accessory.exports;
        throw new Error(`Unexpected import: ${id}`);
    };
    const load = (file: string, module: { exports: unknown; }) => runInNewContext(transformSync(readFileSync(new URL(`../src/equicordplugins/unitConverter/${file}`, import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, { module, exports: module.exports, require });
    load("ConverterAccessory.tsx", accessory);
    load("index.tsx", plugin);
    plugin.exports.default.start();
    for (let i = 0; i < 1000; i++) accessory.exports.setConversion(`${i}`, "12 feet");
    assert.equal(accessory.exports.hasConversion("1"), true);
    accessory.exports.setConversion("1", "");
    assert.equal(accessory.exports.hasConversion("1"), false);
    assert.equal(accessory.exports.hasConversion("2"), true);
    plugin.exports.default.stop();
    for (let i = 0; i < 1000; i++) assert.equal(accessory.exports.hasConversion(`${i}`), false);
});

function loadReminders() {
    let resolveLoad = (_saved: unknown[]) => {};
    let resolveSave = () => {};
    let delaySave = false;
    const timers = new Set<number>();
    const notifications: unknown[] = [];
    const module = { exports: {} as { default: { start(): Promise<void>; stop(): void; }; } };
    runInNewContext(transformSync(readFileSync(new URL("../src/testcordplugins/MessageReminders/index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports,
        setInterval: () => { timers.add(1); return 1; }, clearInterval: (id: number) => timers.delete(id),
        require(id: string) {
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p };
            if (id === "@utils/constants") return { TestcordDevs: {} };
            if (id === "@api/DataStore") return { get: () => new Promise(resolve => { resolveLoad = resolve; }), set: () => delaySave ? new Promise<void>(resolve => { resolveSave = resolve; }) : Promise.resolve() };
            if (id === "@api/Notifications") return { showNotification: (n: unknown) => notifications.push(n) };
            if (["@api/ContextMenu", "@components/Flex", "@utils/modal", "@webpack/common"].includes(id)) return {};
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    return { plugin: module.exports.default, timers, notifications, load: (saved: unknown[]) => resolveLoad(saved), save: () => resolveSave(), delaySave: () => { delaySave = true; } };
}

test("MessageReminders cannot install an interval after stopped asynchronous startup", async () => {
    const h = loadReminders();
    const pending = h.plugin.start();
    h.plugin.stop();
    h.load([]);
    await pending;
    assert.equal(h.timers.size, 0);
    const next = h.plugin.start();
    h.load([]);
    await next;
    assert.equal(h.timers.size, 1);
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
});

test("MessageReminders owns the interval across a pending due-reminder save", async () => {
    const h = loadReminders();
    h.delaySave();
    const pending = h.plugin.start();
    h.load([{ id: "1", remindAt: 0, author: "a", content: "saved reminder" }]);
    await new Promise<void>(resolve => setImmediate(resolve));
    h.plugin.stop();
    h.save();
    await pending;
    assert.equal(h.timers.size, 0);
    assert.equal(h.notifications.length, 1, "a due reminder already persisted as removed must still be delivered");
});

test("BetterActivities produces the same icons without a temporary filtered array", () => {
    const module = { exports: {} as { getApplicationIcons(activities: unknown[], preferSmall?: boolean): { image: { src: string; }; }[]; } };
    runInNewContext(transformSync(readFileSync(new URL("../src/equicordplugins/betterActivities/utils.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports,
        require(id: string) {
            if (id === "@utils/css") return { classNameFactory: () => () => "" };
            if (id === "@webpack") return { findByPropsLazy: () => ({}), findComponentByCodeLazy() {} };
            if (id === "@webpack/common") return { ApplicationStore: { getApplication: () => ({ id: "app", icon: "icon", name: "Game" }) } };
            if (id === "./settings") return { settings: { store: { renderGifs: true } } };
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    const activities = [null, {}, { platform: "xbox" }, { application_id: "app" }, { id: "spotify:1", assets: { large_image: "spotify:cover" } }, { application_id: "app", assets: { small_image: "small", large_image: "large" } }];
    Object.defineProperty(activities, "filter", { value() { throw new Error("unnecessary filter"); } });
    const icons = module.exports.getApplicationIcons(activities);
    assert.deepEqual(Array.from(icons, icon => icon.image.src), ["/assets/9a15d086141be29d9fcd.png", "https://cdn.discordapp.com/app-icons/app/icon.png", "https://i.scdn.co/image/cover", "https://cdn.discordapp.com/app-assets/app/large.png"]);
    assert.equal(module.exports.getApplicationIcons(activities, true).at(-1)?.image.src, "https://cdn.discordapp.com/app-assets/app/small.png");
});

test("FriendshipRanks removes the exact registered badge objects on every stop", () => {
    const badges = new Set<unknown>();
    const module = { exports: {} as { default: { start(): void; stop(): void; }; } };
    runInNewContext(transformSync(readFileSync(new URL("../src/equicordplugins/friendshipRanks/index.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports,
        require(id: string) {
            if (id.endsWith(".css")) return {};
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@utils/constants") return { Devs: {}, EquicordDevs: {} };
            if (id === "@utils/css") return { classNameFactory: () => () => "" };
            if (id === "@api/Badges") return { BadgePosition: { END: 1 } };
            if (id === "@api/index") return { Badges: { addProfileBadge: (badge: unknown) => badges.add(badge), removeProfileBadge: (badge: unknown) => badges.delete(badge) } };
            if (id === "@api/Settings") return { definePluginSettings: () => ({}) };
            if (id.startsWith("@components/") || id === "@webpack/common") return {};
            throw new Error(`Unexpected import: ${id}`);
        }
    });
    for (let i = 0; i < 10; i++) {
        module.exports.default.start();
        assert.equal(badges.size, 7);
        module.exports.default.stop();
        assert.equal(badges.size, 0);
    }
});
