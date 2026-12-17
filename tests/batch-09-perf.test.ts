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
import ts from "typescript";

const root = new URL("../", import.meta.url);

function readSource(path: string) {
    return process.env.BATCH09_BASELINE
        ? execFileSync("git", ["show", `bd50d146f:${path}`], { cwd: root, encoding: "utf8" })
        : readFileSync(new URL(path, root), "utf8");
}

function loadPlugin(path: string, mocks: Record<string, unknown>) {
    const source = readSource(path).replace(/^import .*;\n/gm, "").replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
    const context = vm.createContext({ definePlugin: (plugin: unknown) => plugin, ...mocks });
    vm.runInContext(ts.transpileModule(source, { fileName: path, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, jsx: ts.JsxEmit.React } }).outputText, context);
    return context;
}

test("ReactionLogger retains only the first user and a count, preserving notifications and stop cleanup", () => {
    const timers = new Map<number, () => void>();
    const notifications: { body: string; icon: string; onClick: () => void; }[] = [];
    const navigation: string[] = [];
    let nextTimer = 0;
    const context = loadPlugin("src/testcordplugins/ReactionTracker/notifications.tsx", {
        definePluginSettings: () => ({ store: { delay: 15, ignoreSelf: true } }),
        OptionType: {}, TestcordDevs: {},
        MessageStore: { getMessage: () => ({ author: { id: "self" } }) },
        UserStore: { getCurrentUser: () => ({ id: "self" }), getUser: (id: string) => ({ username: id, getAvatarURL: () => id }) },
        ChannelStore: { hasChannel: () => true },
        NavigationRouter: { transitionTo: (path: string) => navigation.push(path) },
        showNotification: (notification: typeof notifications[number]) => notifications.push(notification),
        setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
        clearTimeout: (id: number) => timers.delete(id)
    });
    const event = { type: "MESSAGE_REACTION_ADD", guildId: "guild", channelId: "channel", messageId: "message", emoji: { name: "Wave" }, userId: "first" };
    context.plugin.flux.MESSAGE_REACTION_ADD(event);
    for (let i = 1; i < 10000; i++) context.plugin.flux.MESSAGE_REACTION_ADD({ ...event, userId: `user${i}` });
    assert.equal(timers.size, 1);
    assert.ok(vm.runInContext("JSON.stringify(reactions.get('wave')).length", context) < 128, "A single emoji must not retain every reacting user's ID");
    const flush = () => { const callback = [...timers.values()][0]; timers.clear(); callback(); };
    flush();
    assert.equal(notifications[0].body, "You received 10000 reactions of wave");
    assert.equal(notifications[0].icon, "first");
    notifications[0].onClick();
    assert.deepEqual(navigation, ["/channels/guild/channel"]);
    assert.equal(vm.runInContext("reactions.size", context), 0);
    context.plugin.flux.MESSAGE_REACTION_ADD(event);
    flush();
    assert.equal(notifications[1].body, "first reacted with wave to your message");
    context.plugin.flux.MESSAGE_REACTION_ADD(event);
    context.plugin.stop();
    assert.equal(timers.size, 0);
    assert.equal(vm.runInContext("reactions.size", context), 0);
});

test("GifTransfer cancels its coalesced injection frame on stop", () => {
    const path = "src/testcordplugins/gifTransfer/index.tsx";
    const source = readSource(path);
    const lifecycle = source.slice(source.indexOf("let pollInterval:"), source.indexOf("// ─── Plugin"));
    const frames = new Map<number, () => void>();
    let nextFrame = 0;
    let injections = 0;
    const context = vm.createContext({
        requestAnimationFrame: (callback: () => void) => { frames.set(++nextFrame, callback); return nextFrame; },
        cancelAnimationFrame: (id: number) => frames.delete(id),
        tryInject: () => injections++,
        document: { removeEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
        onDocumentClick() {}, BUTTONS_STYLE_ID: "style", BUTTONS_ID: "buttons"
    });
    vm.runInContext(ts.transpileModule(lifecycle, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
    vm.runInContext("observerActive = true; scheduleTryInject(); scheduleTryInject()", context);
    assert.equal(frames.size, 1);
    vm.runInContext("stopObserver()", context);
    assert.equal(frames.size, 0);
    assert.equal(injections, 0);
    vm.runInContext("observerActive = true; scheduleTryInject()", context);
    const callback = [...frames.values()][0];
    frames.clear();
    callback();
    assert.equal(injections, 1);
    vm.runInContext("stopObserver()", context);
});

test("MacOsButtons reinjection releases old focus listeners and styles", () => {
    const elements: FakeElement[] = [];
    const listeners = new Map<string, Set<unknown>>();
    class FakeElement {
        id = "";
        style = {};
        children: FakeElement[] = [];
        parentElement: FakeElement | null = null;
        classList = { add() {}, remove() {} };
        appendChild(child: FakeElement) { child.parentElement = this; this.children.push(child); return child; }
        remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
        addEventListener() {}
        removeEventListener() {}
        querySelectorAll() { return this.children; }
    }
    const head = new FakeElement();
    const body = new FakeElement();
    const context = loadPlugin("src/testcordplugins/macOsButtons/index.tsx", {
        VencordNative: { pluginHelpers: { MacOsButtons: {} } },
        document: {
            createElement: () => { const element = new FakeElement(); elements.push(element); return element; },
            getElementById: (id: string) => elements.find(element => element.id === id && element.parentElement),
            head, body, hasFocus: () => true
        },
        window: {
            addEventListener: (type: string, listener: unknown) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)?.add(listener); },
            removeEventListener: (type: string, listener: unknown) => listeners.get(type)?.delete(listener)
        }
    });
    for (let i = 0; i < 10; i++) {
        vm.runInContext("injectMacOsButtons()", context);
        assert.equal(listeners.get("focus")?.size, 1);
        assert.equal(listeners.get("blur")?.size, 1);
        assert.equal(head.children.length, 2);
        body.children[0].remove();
    }
    vm.runInContext("removeMacOsButtons()", context);
    assert.equal(listeners.get("focus")?.size, 0);
    assert.equal(listeners.get("blur")?.size, 0);
    assert.equal(head.children.length, 0);
});

test("ShareBanPerm queue interval belongs to start/stop, not module import", () => {
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    const context = loadPlugin("src/testcordplugins/shareVCBan/index.tsx", {
        definePluginSettings: () => ({ store: {} }), OptionType: {}, TestcordDevs: {},
        setInterval: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
        clearInterval: (id: number) => timers.delete(id),
        FluxDispatcher: { subscribe() {}, unsubscribe() {} },
        console: { log() {} }
    });
    assert.equal(timers.size, 0);
    context.plugin.start();
    assert.equal(timers.size, 1);
    context.plugin.stop();
    assert.equal(timers.size, 0);
    context.plugin.start();
    assert.equal(timers.size, 1);
    context.plugin.stop();
    assert.equal(timers.size, 0);
});
