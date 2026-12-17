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

const root = new URL("../", import.meta.url);
function source(path: string) {
    return process.env.BATCH_05_BASELINE
        ? execFileSync("git", ["show", `HEAD:${path}`], { cwd: root, encoding: "utf8" })
        : readFileSync(new URL(path, root), "utf8");
}

function scheduledHarness() {
    const timers = new Map<number, () => void>();
    let timerId = 0;
    const saved = [{ id: "entry", channelId: "channel", content: "hello", createdAt: Date.now(), scheduledTime: Date.now() + 60_000 }];
    const module = { exports: {} };
    const sandbox = {
        module, exports: module.exports,
        DataStore: { get: async () => saved, set: async () => {} },
        Logger: class { info() {} warn() {} },
        settings: { store: { showPhantomMessages: true, maxMessagesPerMinute: 3 } },
        UserStore: { getCurrentUser: () => ({ id: "owner", username: "owner" }) },
        MessageStore: { hasPresent: () => true },
        FluxDispatcher: { dispatch() {} },
        document: { getElementById: () => ({ classList: { add() {} } }) },
        setTimeout(callback: () => void) { const id = ++timerId; timers.set(id, callback); return id; },
        clearTimeout(id: number) { timers.delete(id); }
    };
    const input = source("src/equicordplugins/scheduledMessages/utils.ts").replace(/^import .*;\r?\n/gm, "")
        + "\nmodule.exports.inspect = () => ({ pendingReactions, recentReactionChanges, pendingRecreations });";
    vm.runInNewContext(transformSync(input, { loader: "ts", format: "cjs" }).code, sandbox);
    const api = module.exports as typeof import("../src/equicordplugins/scheduledMessages/utils") & {
        inspect(): { pendingReactions: Map<string, unknown>; recentReactionChanges: Map<string, unknown>; pendingRecreations: Map<string, number>; };
    };
    return { api, timers, saved };
}

test("scheduled-message deletion releases reaction state and cancels its recreation", async () => {
    const { api, timers, saved } = scheduledHarness();
    await api.loadScheduledMessages();
    await api.createPhantomMessage(saved[0]);
    const emoji = { id: null, name: "heart" };
    api.handleReactionAdd("scheduled-entry", "channel", emoji);
    const state = api.inspect();
    const recreation = state.pendingRecreations.get("scheduled-entry");
    assert.equal(state.pendingReactions.size, 1);
    assert.equal(state.recentReactionChanges.size, 1);
    assert.ok(recreation);
    await api.removeScheduledMessage("entry");
    assert.equal(state.pendingReactions.size, 0);
    assert.equal(state.recentReactionChanges.size, 0);
    assert.equal(state.pendingRecreations.size, 0);
    assert.equal(timers.has(recreation), false);
    assert.equal(api.phantomMessageMap.size, 0);
});

test("phantom cleanup preserves saved reactions for the next enable", async () => {
    const { api, saved } = scheduledHarness();
    await api.loadScheduledMessages();
    await api.createPhantomMessage(saved[0]);
    api.handleReactionAdd("scheduled-entry", "channel", { id: null, name: "heart" });
    api.cleanupAllPhantomMessages();
    assert.equal(api.inspect().pendingReactions.size, 0);
    assert.equal(api.inspect().recentReactionChanges.size, 0);
    assert.equal(api.inspect().pendingRecreations.size, 0);
    assert.equal(api.getScheduledMessages().length, 1);
    await api.recreatePhantomMessages();
    assert.equal(api.inspect().pendingReactions.size, 1);
    assert.equal(api.phantomMessageMap.size, 1);
});

function fontSearchHarness() {
    const timers = new Map<number, () => unknown>();
    let timerId = 0;
    let query = "";
    let stateIndex = 0;
    let effectIndex = 0;
    let styleCreations = 0;
    const effects: Array<{ deps: unknown[]; cleanup?: () => void; }> = [];
    const requested: string[] = [];
    let finishSearch: (fonts: unknown[]) => void = () => {};
    const preview = { current: null };
    const React = {
        useState: (initial: unknown) => {
            const index = stateIndex++;
            return [index === 0 ? query : initial, (value: string) => { if (index === 0) query = value; }];
        },
        useRef: () => preview,
        useEffect: (run: () => (() => void) | undefined, deps: unknown[]) => {
            const index = effectIndex++;
            const previous = effects[index];
            if (previous && deps.every((value, i) => value === previous.deps[i])) return;
            previous?.cleanup?.();
            effects[index] = { deps, cleanup: run() };
        }
    };
    const sandbox = {
        React, settings: { use: () => ({ selectedFont: "" }) },
        managedStyleRootNode: {},
        createAndAppendStyle: () => { styleCreations++; return { textContent: "", remove() {} }; },
        searchGoogleFonts: (value: string) => { requested.push(value); return new Promise(resolve => { finishSearch = resolve; }); },
        fontImport: () => "",
        setTimeout(callback: () => unknown) { const id = ++timerId; timers.set(id, callback); return id; },
        clearTimeout(id: number) { timers.delete(id); }
    };
    const code = source("src/equicordplugins/fontLoader/index.tsx");
    const component = code.slice(code.indexOf("function GoogleFontSearch("), code.indexOf("    return (\n        <section>"))
        + "return handleSearch; }";
    const debounce = readFileSync(new URL("src/shared/debounce.ts", root), "utf8").replace("export function", "function");
    const renderFunction = vm.runInNewContext(transformSync(debounce + "\n" + component + "\nGoogleFontSearch", { loader: "tsx" }).code, sandbox) as (props: { onSelect(): void; }) => (value: string) => void;
    const render = () => { stateIndex = effectIndex = 0; return renderFunction({ onSelect() {} }); };
    return {
        render, timers, requested,
        styles: () => styleCreations,
        unmount: () => effects.forEach(effect => effect.cleanup?.()),
        finish: () => finishSearch([])
    };
}

test("font search debounces across rerenders and cancels work on unmount", () => {
    const h = fontSearchHarness();
    h.render()("a");
    h.render()("ab");
    h.render()("abc");
    h.render();
    assert.equal(h.timers.size, 1);
    h.unmount();
    assert.equal(h.timers.size, 0);
});

test("font search cannot recreate a preview style after unmount", async () => {
    const h = fontSearchHarness();
    h.render()("font");
    h.render();
    const [id, callback] = [...h.timers][0];
    h.timers.delete(id);
    const pending = callback();
    assert.deepEqual(h.requested, ["font"]);
    h.unmount();
    h.finish();
    await pending;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(h.styles(), 0);
});

test("class highlighter releases its stylesheet snapshot when disabled", () => {
    const code = source("src/testcordplugins/ClassHighlighter/index.tsx");
    const disable = code.slice(code.indexOf("function disable()"), code.indexOf("function getConfiguredKeybind()"));
    const sandbox = {
        active: true, cachedRules: Array.from({ length: 1000 }, () => ({ selector: ".rule", specificity: 1, color: "red" })),
        lastTarget: {}, pendingElement: {}, pendingFrame: 12,
        cancelAnimationFrame: (id: number) => assert.equal(id, 12),
        overlay: { remove() {} }, tooltip: { remove() {} },
        document: { removeEventListener() {}, body: { classList: { remove() {} } } },
        onMouseMove() {}, onClick() {}, onKeyDown() {}, cl: (value: string) => value
    };
    vm.runInNewContext(transformSync(disable + "\ndisable();", { loader: "ts" }).code, sandbox);
    assert.equal(sandbox.cachedRules.length, 0);
    assert.equal(sandbox.pendingFrame, 0);
    assert.equal(sandbox.lastTarget, null);
    assert.equal(sandbox.pendingElement, null);
});
