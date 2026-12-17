/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const root = new URL("../", import.meta.url);

function readSource(path: string) {
    return process.env.BATCH12_BASELINE
        ? execFileSync("git", ["show", `HEAD:${path}`], { cwd: root, encoding: "utf8" })
        : readFileSync(new URL(path, root), "utf8");
}

function loadFunction(path: string, name: string, context: Record<string, unknown>) {
    const source = readSource(path);
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1);
    const body = source.slice(start, source.indexOf("\n}", start) + 2);
    return runInNewContext(transformSync(`${body}\n${name};`, { loader: "tsx", jsxFactory: "jsx" }).code, { jsx: () => null, ...context });
}

test("GIF previews revoke replaced/final URLs and ignore generation completed after unmount", async () => {
    const slots: unknown[] = [];
    const effects: { deps: unknown[]; cleanup?: () => void; }[] = [];
    let cursor = 0;
    const pendingEffects: (() => void)[] = [];
    const timers = new Map<number, () => void>();
    let timerId = 0;
    const generated: ((blob: Blob) => void)[] = [];
    const revoked: string[] = [];
    let urls = 0;
    const component = loadFunction("src/equicordplugins/gifMaker/index.tsx", "GifMakerModal", {
        useState(value: unknown) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = typeof value === "function" ? value() : value;
            return [slots[index], (next: unknown) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
        },
        useRef(value: unknown) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = { current: value };
            return slots[index];
        },
        useEffect(callback: () => (() => void) | undefined, deps: unknown[]) {
            const index = cursor++;
            if (effects[index] && deps.every((value, i) => Object.is(value, effects[index].deps[i]))) return;
            pendingEffects.push(() => {
                effects[index]?.cleanup?.();
                effects[index] = { deps, cleanup: callback() };
            });
        },
        settings: { store: {} }, DEFAULT_OPTIONS: {}, resolveInitialSize: () => [100, 100],
        setTimeout(fn: () => void) { timers.set(++timerId, fn); return timerId; },
        clearTimeout(id: number) { timers.delete(id); },
        createGif: () => new Promise<Blob>(resolve => generated.push(resolve)),
        URL: { createObjectURL: () => `blob:${++urls}`, revokeObjectURL: (url: string) => revoked.push(url) },
        Modal: "Modal", Margins: {}, cl: () => "", CAPTIONS: [], FontPicker: "FontPicker", Select: "Select", Slider: "Slider", TextInput: "TextInput", logger: { error() {} }
    });
    function render() {
        cursor = 0;
        component({ url: "test", isVideo: false, sourceWidth: 100, sourceHeight: 100 });
        pendingEffects.splice(0).forEach(run => run());
    }
    function generate() {
        const callbacks = [...timers.values()];
        timers.clear();
        callbacks.forEach(run => run());
    }
    render();
    generate();
    generated.shift()?.(new Blob());
    await Promise.resolve();
    render();
    assert.equal(urls, 1);
    slots[0] = { ...(slots[0] as object), captionText: "changed" };
    render();
    generate();
    generated.shift()?.(new Blob());
    await Promise.resolve();
    render();
    assert.deepEqual(revoked, ["blob:1"]);
    slots[0] = { ...(slots[0] as object), captionText: "pending" };
    render();
    generate();
    effects.forEach(effect => effect.cleanup?.());
    generated.shift()?.(new Blob());
    await Promise.resolve();
    assert.equal(urls, 2);
    assert.deepEqual(revoked, ["blob:1", "blob:2"]);
    assert.equal(timers.size, 0);
});

test("keyword regex cache is bounded, reuses hot patterns and preserves matching", () => {
    const regexCache = new Map<string, RegExp>();
    const getRegex = loadFunction("src/equicordplugins/keywordNotify/index.tsx", "getCachedRegex", { regexCache });
    const first = getRegex("first", "i");
    assert.equal(getRegex("first", "i"), first);
    assert.equal(getRegex("[", ""), null);
    for (let i = 0; i < 1000; i++) assert.equal(getRegex(`^word${i}$`, "i").test(`WORD${i}`), true);
    assert.equal(regexCache.size, 512);
    assert.equal(regexCache.has("first:i"), false);
    assert.equal(getRegex("first", "i").test("FIRST"), true);
    assert.equal(regexCache.size, 512);
});

test("cancel request cleanup releases detached buttons but keeps connected handlers", () => {
    const intervals: (() => void)[] = [];
    const removed: unknown[][] = [];
    const makeButton = () => ({
        isConnected: true, dataset: {} as Record<string, string>, style: {},
        closest: () => ({ querySelector: () => ({ getAttribute: () => "https://cdn.discordapp.com/avatars/123/avatar.png" }) }),
        addEventListener() {}, removeEventListener: (...args: unknown[]) => removed.push(args), removeAttribute() {}
    });
    const detached = makeButton();
    const connected = makeButton();
    const module = { exports: {} as { default: { start(): void; stop(): void; }; } };
    const source = readSource("src/testcordplugins/cancelFriendRequest/index.tsx");
    let outgoing = true;
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports, console: { log() {} },
        document: { body: {}, querySelectorAll: (selector: string) => selector.startsWith('button[aria-label') ? [detached, connected] : [] },
        MutationObserver: class { observe() {} disconnect() {} },
        setInterval: (callback: () => void) => { intervals.push(callback); return 1; }, clearInterval() {},
        require(id: string) {
            if (id === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin };
            if (id === "@webpack") return { findByPropsLazy: () => ({}) };
            if (id === "@webpack/common") return { RelationshipStore: { getRelationships: () => outgoing ? { "123": 4 } : {} } };
            throw new Error(`Unexpected import ${id}`);
        }
    });
    module.exports.default.start();
    assert.equal(detached.dataset.cfp, "1");
    detached.isConnected = false;
    outgoing = false;
    intervals[0]();
    assert.equal(removed.length, 1);
    assert.equal(removed[0][0], "click");
    assert.equal(removed[0][2], true);
    assert.equal("cfp" in detached.dataset, false);
    assert.equal("_cfpHandler" in detached, false);
    assert.equal(connected.dataset.cfp, "1");
    module.exports.default.stop();
    assert.equal(removed.length, 2);
    assert.equal("cfp" in connected.dataset, false);
});

test("settings search retains multi-term matching, ordering and dynamic visibility", () => {
    let hidden = false;
    let strings = 0;
    const description = { toString: () => { strings++; return "Alpha beta description"; } };
    const plugins = {
        one: { name: "One", description, settings: { def: { visible: { type: 1, description: "Alpha beta value" }, dynamic: { type: 1, description: "Alpha beta dynamic" }, custom: { type: 99 } } } },
        hidden: { name: "Hidden", hidden: true, settings: { def: {} } }
    };
    const search = loadFunction("src/plugins/betterSettings/search.ts", "searchSettings", {
        getSchemas: () => [], OptionType: { CUSTOM: 99 }, isSettingHidden: (_settings: unknown, setting: unknown) => hidden && setting === plugins.one.settings.def.dynamic
    });
    const keys = (query: string) => Array.from(search(plugins, query), (result: { key?: string; }) => result.key ?? "plugin");
    assert.deepEqual(keys("ALPHA beta"), ["plugin", "dynamic", "visible"]);
    assert.equal(strings, 1);
    hidden = true;
    assert.deepEqual(keys("alpha beta"), ["plugin", "visible"]);
    assert.deepEqual(keys("does not exist"), []);
    strings = 0;
    assert.deepEqual(keys(""), ["plugin", "visible"]);
    assert.equal(strings, 0);
});

test("keybind hub renders skip the unused plugin-wide settings search", () => {
    const module = { exports: {} as { SettingsHub?: (props: object) => unknown; } };
    let keybindView = false;
    let searches = 0;
    let stateIndex = 0;
    const wrap = (component: unknown) => component;
    const jsx = (_type: unknown, props: unknown) => props;
    const source = readSource("src/plugins/betterSettings/Hub.tsx");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsxFactory: "React.createElement" }).code, {
        module, exports: module.exports,
        require(id: string) {
            if (id === "@webpack/common") return {
                React: { createElement: jsx },
                useState: (value: unknown) => [stateIndex++ === 2 ? keybindView : value, () => {}],
                useReducer: () => [0, () => {}], useEffect() {}
            };
            if (id === "@components/ErrorBoundary") return { __esModule: true, default: { wrap } };
            if (id === "./registry") return { getKeybinds: () => [] };
            if (id === "./search") return { searchSettings: () => { searches++; return []; } };
            if (id === "~plugins") return { __esModule: true, default: {} };
            return {};
        }
    });
    const { SettingsHub } = module.exports;
    if (!SettingsHub) throw new Error("SettingsHub export missing");
    SettingsHub({});
    assert.equal(searches, 1);
    stateIndex = 0;
    keybindView = true;
    SettingsHub({});
    assert.equal(searches, 1);
});
