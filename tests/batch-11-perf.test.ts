/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const require = createRequire(import.meta.url);
function source(path: string) {
    return process.env.BATCH11_BASELINE
        ? execFileSync("git", ["show", `HEAD:src/${path}`], { encoding: "utf8" })
        : readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
}
function evaluate(code: string, globals: Record<string, unknown> = {}) {
    const compiled = transformSync(code, { loader: "tsx", format: "cjs" }).code;
    return runInNewContext(compiled, { Error, ...globals }, { timeout: 1000 });
}

for (const outcome of ["stdout", "stderr", "error", "timeout"]) {
    test(`OBS startProcess releases its timeout and listeners after ${outcome}`, async () => {
        const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            unref() { }
        });
        const timers = new Map<number, () => void>();
        const module = { exports: {} as typeof import("../src/testcordplugins/obsRemoteControl/native.ts") };
        const dependencies: Record<string, unknown> = {
            "@main/settings": { RendererSettings: { store: { plugins: { ObsRemoteControl: { appPath: "/bin/obs", arguments: "" } } } } },
            "node:child_process": { exec() { }, spawn: () => child }
        };
        evaluate(source("testcordplugins/obsRemoteControl/native.ts"), {
            module, exports: module.exports, Buffer,
            require: (name: string) => dependencies[name] ?? require(name),
            setTimeout: (fn: () => void) => { timers.set(1, fn); return 1; },
            clearTimeout: (id: number) => timers.delete(id)
        });
        const { startProcess } = module.exports;
        const result = startProcess({} as Parameters<typeof startProcess>[0]);
        assert.equal(timers.size, 1);
        if (outcome === "stdout") child.stdout.emit("data", Buffer.from("ready"));
        if (outcome === "stderr") child.stderr.emit("data", Buffer.from("failed"));
        if (outcome === "error") child.emit("error", new Error("spawn failed"));
        if (outcome === "timeout") {
            const callbacks = [...timers.values()];
            timers.clear();
            for (const callback of callbacks) callback();
        }
        const value = await result;
        assert.equal(outcome === "stdout" ? value === undefined : value instanceof Error, true);
        assert.equal(timers.size, 0, "startup timeout must be cleared");
        assert.equal(child.stdout.listenerCount("data"), 0);
        assert.equal(child.stderr.listenerCount("data"), 0);
        assert.equal(child.listenerCount("error"), 0);
    });
}

for (const winner of ["frame", "timeout", "stop"]) test(`ShowMeYourName ${winner} cancels both refresh schedulers`, () => {
    const text = source("plugins/showMeYourName/index.tsx");
    const state = text.slice(text.indexOf("let refreshScheduled ="), text.indexOf("function addHoverIdListener"));
    const fn = text.slice(text.indexOf("function triggerNameRerender()"), text.indexOf("function CustomNicknameModal"));
    const stop = text.slice(text.indexOf("    stop() {"), text.indexOf("\n    contextMenus:", text.indexOf("    stop() {")));
    const frames = new Map<number, () => void>();
    const timers = new Map<number, () => void>();
    let renders = 0;
    const globals = {
        nameRefreshListeners: new Set([() => renders++]),
        requestAnimationFrame: (callback: () => void) => { frames.set(1, callback); return 1; },
        cancelAnimationFrame: (id: number) => frames.delete(id),
        setTimeout: (callback: () => void) => { timers.set(1, callback); return 1; },
        clearTimeout: (id: number) => timers.delete(id),
        SettingsStore: { removePrefixChangeListener() { }, removeGlobalChangeListener() { } },
        onPluginSettingsChange() { }, onGlobalSettingsReset() { }, stopGradientVisibilityTracking() { },
        toCSSCache: null, toCSSProbe: null, convertToRGBCache: null, convertToRGBCanvas: null, convertToRGBCtx: null,
        parseTemplateCache: new Map(), resolveColorCache: new Map(), hoverIdListeners: new Map(), pendingHoverIds: new Set(),
        cachedTemplate: "", cachedSplitResult: [], cachedDefaultColor: null
    };
    evaluate(`${state}\n${fn}\ntriggerNameRerender(); ${winner === "stop" ? `const plugin = { ${stop} }; plugin.stop();` : ""}`, globals);
    if (winner !== "stop") {
        const pending = winner === "frame" ? frames : timers;
        const callbacks = [...pending.values()];
        pending.clear();
        for (const callback of callbacks) callback();
    }
    assert.equal(renders, winner === "stop" ? 0 : 1);
    assert.equal(frames.size, 0);
    assert.equal(timers.size, 0);
});

test("LastOnline does not retain dirty writes when persistence is off", () => {
    const text = source("testcordplugins/lastOnline/index.tsx");
    const fn = text.slice(text.indexOf("function handlePresenceUpdate("), text.indexOf("function formatTime("));
    const recentlyOnlineList = new Map();
    const dirtyEntries = new Map();
    evaluate(`${fn}\nfor (let i = 0; i < 3000; i++) handlePresenceUpdate("online", String(i));`, {
        recentlyOnlineList, dirtyEntries, MAX_IN_MEMORY_ENTRIES: 2500,
        settings: { store: { persistAcrossRestarts: false } }, saveOnlineList() { }
    });
    assert.equal(recentlyOnlineList.size, 2500);
    assert.equal(dirtyEntries.size, 0);
});

test("LastOnline filtered loads honor the same memory cap as full loads", async () => {
    const records = new Map(Array.from({ length: 6 }, (_, i) => [String(i), { userId: String(i), hasBeenOnline: true, lastOffline: null }]));
    const module = { exports: {} as typeof import("../src/testcordplugins/lastOnline/db.ts") };
    evaluate(source("testcordplugins/lastOnline/db.ts"), {
        module, exports: module.exports,
        require: () => ({ openDB: async () => ({ transaction: () => ({ store: { get: async (id: string) => records.get(id) }, done: Promise.resolve() }) }) })
    });
    const target = new Map();
    await module.exports.loadPresenceIntoMap(target, { onlyUserIds: new Set(records.keys()), maxEntries: 3 });
    assert.deepEqual([...target.keys()], ["3", "4", "5"]);
});

test("PingNotifications formats content only for messages eligible to notify", () => {
    const text = source("equicordplugins/pingNotifications/index.tsx");
    const fn = text.slice(text.indexOf("        MESSAGE_CREATE({ message })"), text.lastIndexOf("\n    }\n});"));
    let formats = 0;
    const notifications: Array<{ body: string; }> = [];
    const settings = { store: { showInActive: true, mentions: false, friends: false, dms: false } };
    const globals = {
        settings,
        ChannelStore: { getChannel: () => ({ id: "channel", type: 0, name: "Channel" }) },
        UserStore: { getCurrentUser: () => ({ id: "me" }), getUser: () => ({ username: "Author" }) },
        PresenceStore: { getStatus: () => "online" },
        RelationshipStore: { isFriend: () => true },
        checkIfMuted: () => false, isUserBlocked: () => false,
        formatContent: () => { formats++; return "formatted"; },
        showNotification: (notification: { body: string; }) => notifications.push(notification), console,
        message: { channel_id: "channel", author: { id: "author" }, mentions: [{ id: "me" }] }
    };
    evaluate(`const handlers = { ${fn} }; handlers.MESSAGE_CREATE({ message });`, globals);
    assert.equal(formats, 0);
    settings.store.mentions = true;
    evaluate(`const handlers = { ${fn} }; handlers.MESSAGE_CREATE({ message });`, globals);
    assert.equal(formats, 1);
    assert.deepEqual(notifications.map(n => n.body), ["formatted"]);
});

test("CustomReactionButtons unregisters removed editor rows on stop", () => {
    const text = source("testcordplugins/customreactionbuttons/index.tsx");
    const declaration = text.slice(text.indexOf("let reactionButtons:"), text.indexOf("function generateId("));
    const methods = text.slice(text.indexOf("    unregisterAllButtons()"), text.indexOf("\n});", text.indexOf("    unregisterAllButtons()")));
    const registry = new Map();
    evaluate(`${declaration}\nconst plugin = { ${methods} }; reactionButtons = [{ id: "first", emoji: "ok", label: "first" }, { id: "second", emoji: "ok", label: "second" }]; plugin.registerButtons(); reactionButtons.splice(0, 1); plugin.unregisterAllButtons();`, {
        parseEmoji: (emoji: string) => emoji,
        addMessagePopoverButton: (id: string, factory: unknown) => registry.set(id, factory),
        removeMessagePopoverButton: (id: string) => registry.delete(id)
    });
    assert.equal(registry.size, 0);
});

test("CustomReactionButtons cannot register after being stopped during its async load", async () => {
    const text = source("testcordplugins/customreactionbuttons/index.tsx");
    const declaration = text.slice(text.indexOf("let reactionButtons:"), text.indexOf("function generateId("));
    const lifecycle = text.slice(text.indexOf("    async start()"), text.indexOf("\n});", text.indexOf("    async start()")));
    const registry = new Map();
    let resolveLoad: (value: unknown) => void = () => { throw new Error("No pending load"); };
    const load = new Promise(resolve => { resolveLoad = resolve; });
    const started = evaluate(`${declaration}\nconst plugin = { ${lifecycle} }; const started = plugin.start(); plugin.stop(); started;`, {
        BUTTONS_KEY: "buttons", DataStore: { get: () => load },
        parseEmoji: (emoji: string) => emoji,
        addMessagePopoverButton: (id: string, factory: unknown) => registry.set(id, factory),
        removeMessagePopoverButton: (id: string) => registry.delete(id)
    });
    resolveLoad([{ id: "late", emoji: "ok", label: "late" }]);
    await started;
    assert.equal(registry.size, 0);
});

test("Vimium uses a usable alphabet for a single unique configured hint character", () => {
    const text = source("testcordplugins/Vimium/hintEngine.ts");
    const init = text.slice(text.indexOf("    chars = options.chars"), text.indexOf("    const candidates ="));
    const fn = text.slice(text.indexOf("function generateLabels("), text.indexOf("function findCandidates("));
    const labels = evaluate(`const FALLBACK_CHARS = "sadfjklewcmpgh"; let chars, mode; const options = { chars: "sss" }; ${init}\n${fn}\ngenerateLabels(20, chars);`);
    assert.equal(labels.length, 20);
    assert.equal(new Set(labels).size, 20);
});
