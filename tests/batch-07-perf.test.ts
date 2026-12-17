/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

function evaluate(path: string, sandbox: Record<string, unknown>, expose: string) {
    const source = (process.env.BATCH_07_BASELINE
        ? execFileSync("git", ["show", `bd50d146f:src/${path}`], { encoding: "utf8" })
        : readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8"))
        .replace(/^import[\s\S]*?from\s+"[^"]+";\r?\n/gm, "")
        .replace(/^import "[^"]+";\r?\n/gm, "")
        .replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source + `\nglobalThis.api = { ${expose} };`, { loader: "tsx" }).code, sandbox);
    return sandbox;
}

const react = { createElement: (type: unknown, props: unknown) => ({ type, props }) };

test("timeout rendering only formats the localized tooltip when returned", () => {
    let formats = 0;
    const sandbox = evaluate("plugins/showTimeoutDuration/index.tsx", {
        React: react,
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: () => ({}),
        OptionType: {}, Devs: {},
        canonicalizeMatch: () => /never/,
        findComponentLazy: () => "countdown",
        ErrorBoundary: { wrap: (component: unknown) => component },
        ChannelStore: { getChannel: () => ({ guild_id: "guild" }) },
        GuildMemberStore: { getMember: () => ({ communicationDisabledUntil: "2030-01-01" }) },
        getIntlMessage: () => { formats++; return "localized"; }
    }, "renderTimeout");
    const { renderTimeout } = sandbox.api as { renderTimeout: (message: object, inline: boolean) => unknown; };
    const message = { channel_id: "channel", author: { id: "user", username: "name" } };
    assert.ok(renderTimeout(message, true));
    assert.equal(formats, 0);
    assert.equal(renderTimeout(message, false), "localized");
    assert.equal(formats, 1);
});

function silentTypingHarness() {
    const store = {
        alwaysEnableInActiveVoiceChat: false,
        temporaryEnableThresholdServers: 0,
        temporaryEnableThresholdDirectMessages: 0,
        hideChatBoxTypingIndicators: false,
        hideMembersListTypingIndicators: false,
        hideDmListTypingIndicators: false
    };
    let userReads = 0;
    let rerenders = 0;
    let nextTimer = 0;
    const timers = new Map<number, () => void>();
    const keys: readonly string[][] = [];
    const seenKeys = keys as string[][];
    const sandbox = evaluate("plugins/silentTyping/index.tsx", {
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: () => ({ store, use: (paths: string[]) => { seenKeys.push(paths); return store; } }),
        SettingsStore: { plain: { plugins: {} } },
        OptionType: {}, ApplicationCommandInputType: {}, ApplicationCommandOptionType: {},
        Devs: {}, EquicordDevs: {},
        UserStore: { getCurrentUser() { userReads++; return { id: "me" }; } },
        setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
        clearTimeout: (id: number) => timers.delete(id),
        removeHeaderBarButton() { }, removeChannelToolbarButton() { },
        rerender: () => rerenders++
    }, "settings, plugin: globalThis.plugin, addListener: () => rerenderListeners.add(rerender), shouldHideChatBarTypingIndicators, shouldHideMembersListTypingIndicators, shouldHideDmListTypingIndicators");
    const api = sandbox.api as {
        plugin: { flux: { MESSAGE_CREATE: (data: object) => void; VOICE_STATE_UPDATES: (data: object) => void; }; stop: () => void; };
        addListener: () => void;
        shouldHideChatBarTypingIndicators: () => boolean;
        shouldHideMembersListTypingIndicators: () => boolean;
        shouldHideDmListTypingIndicators: () => boolean;
    };
    api.addListener();
    return { api, store, timers, keys, userReads: () => userReads, rerenders: () => rerenders };
}

test("SilentTyping disabled event branches avoid current-user store lookups", () => {
    const h = silentTypingHarness();
    h.api.plugin.flux.MESSAGE_CREATE({ message: { guild_id: "guild", author: { id: "me" } } });
    h.api.plugin.flux.VOICE_STATE_UPDATES({ voiceStates: [{ userId: "me", channelId: "new", oldChannelId: "old" }] });
    assert.equal(h.userReads(), 0);
    assert.equal(h.rerenders(), 0);
    h.store.alwaysEnableInActiveVoiceChat = true;
    h.api.plugin.flux.VOICE_STATE_UPDATES({ voiceStates: [{ userId: "me", channelId: "new", oldChannelId: "old" }] });
    assert.equal(h.rerenders(), 1);
    h.store.temporaryEnableThresholdServers = 2;
    h.api.plugin.flux.MESSAGE_CREATE({ message: { guild_id: "guild", author: { id: "other" } } });
    assert.equal(h.timers.size, 0);
});

test("SilentTyping expiry timers retain timing while active and are canceled on stop", () => {
    const h = silentTypingHarness();
    h.store.temporaryEnableThresholdServers = 2;
    const message = { message: { guild_id: "guild", author: { id: "me" } } };
    h.api.plugin.flux.MESSAGE_CREATE(message);
    assert.equal(h.rerenders(), 1);
    assert.equal(h.timers.size, 1);
    const first = [...h.timers.entries()][0];
    h.timers.delete(first[0]);
    first[1]();
    assert.equal(h.rerenders(), 2);
    h.api.plugin.flux.MESSAGE_CREATE(message);
    assert.equal(h.timers.size, 1);
    h.api.plugin.stop();
    assert.equal(h.timers.size, 0);
});

test("SilentTyping indicator hooks reuse stable settings key arrays", () => {
    const h = silentTypingHarness();
    for (const fn of [h.api.shouldHideChatBarTypingIndicators, h.api.shouldHideMembersListTypingIndicators, h.api.shouldHideDmListTypingIndicators]) {
        assert.equal(fn(), false);
        assert.equal(fn(), false);
        assert.equal(h.keys[h.keys.length - 1], h.keys[h.keys.length - 2]);
    }
    h.store.hideDmListTypingIndicators = true;
    assert.equal(h.api.shouldHideDmListTypingIndicators(), true);
});

test("ConsoleJanitor restores media play and never stacks catch wrappers across enable cycles", () => {
    let calls = 0;
    let catches = 0;
    const result = { catch() { catches++; } };
    const original = function () { calls++; return result; };
    const media = { prototype: { play: original } };
    const sandbox = evaluate("plugins/consoleJanitor/index.tsx", {
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: () => ({ store: { whitelistedLoggers: "Routing/Utils" } }),
        defineDefault: (value: unknown) => value,
        ErrorBoundary: { wrap: (value: unknown) => value },
        OptionType: {}, StartAt: {}, Devs: {},
        HTMLMediaElement: media
    }, "plugin: globalThis.plugin");
    const { plugin } = sandbox.api as { plugin: { start: () => void; stop: () => void; }; };
    for (let i = 0; i < 3; i++) {
        plugin.start();
        plugin.start();
        assert.equal(media.prototype.play(), result);
        assert.equal(catches, i + 1);
        plugin.stop();
        assert.equal(media.prototype.play, original);
    }
    assert.equal(calls, 3);
    plugin.start();
    const laterWrapper = () => result;
    media.prototype.play = laterWrapper;
    plugin.stop();
    assert.equal(media.prototype.play, laterWrapper);
});

test("LiveWallpaper stops and unloads looping video before removing its container", () => {
    const calls: string[] = [];
    let playing = true;
    let source = "wallpaper.webm";
    const video = {
        pause() { playing = false; calls.push("pause"); },
        removeAttribute(name: string) { assert.equal(name, "src"); source = ""; calls.push("clear"); },
        load() { assert.equal(source, ""); calls.push("load"); }
    };
    const container = {
        querySelectorAll: () => [video],
        remove() { calls.push("remove"); }
    };
    let present = true;
    const sandbox = evaluate("testcordplugins/liveWallpaper/index.tsx", {
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: () => ({}),
        OptionType: {},
        document: {
            getElementById: (id: string) => present && id === "live-wallpaper-container" ? container : null
        }
    }, "removeWallpaperElements, plugin: globalThis.plugin");
    const api = sandbox.api as { removeWallpaperElements: () => void; plugin: { stop: () => void; }; };
    api.plugin.stop();
    assert.equal(playing, false);
    assert.equal(source, "");
    assert.deepEqual(calls, ["pause", "clear", "load", "remove"]);
    present = false;
    api.removeWallpaperElements();
    assert.equal(calls.length, 4);
});
