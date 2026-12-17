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

function loadPlugin<T>(path: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const source = process.env.SPECIAL_TRANSLATE_BASELINE
        ? execFileSync("git", ["show", `${process.env.SPECIAL_TRANSLATE_BASELINE}:src/${path}`], { encoding: "utf8" })
        : readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: "tsx", format: "cjs" });
    const module = { exports: {} };
    runInNewContext(code, {
        module, exports: module.exports,
        require(name: string) {
            if (name.endsWith(".css")) return {};
            if (!(name in dependencies)) throw new Error(`Unexpected import: ${name}`);
            return dependencies[name];
        },
        URLSearchParams, AbortController, Error, console,
        React: { createElement: (type: unknown, props: unknown) => ({ type, props }) },
        ...globals
    });
    return module.exports as T;
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const identityPlugin = Object.assign((plugin: unknown) => plugin, { OptionType: {} });

test("MessageTranslate parsed lists reuse unchanged settings and invalidate independently", () => {
    const store = { excludedLanguages: " EN, es, ,EN ", ignoredGuilds: "1, 2", ignoredChannels: "3", ignoredUsers: "4" };
    const settings = loadPlugin<typeof import("../src/equicordplugins/messageTranslate/settings.ts")>("equicordplugins/messageTranslate/settings.ts", {
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@utils/types": { makeRange: () => [], OptionType: {} }
    });
    const excluded = settings.getExcludedLanguages();
    const guilds = settings.getIgnoredGuilds();
    assert.deepEqual([...excluded], ["en", "es"]);
    for (let i = 0; i < 100; i++) assert.equal(settings.getExcludedLanguages(), excluded);
    store.excludedLanguages = "de";
    assert.deepEqual([...settings.getExcludedLanguages()], ["de"]);
    assert.equal(settings.getIgnoredGuilds(), guilds);
    assert.deepEqual([...settings.getIgnoredChannels()], ["3"]);
    assert.deepEqual([...settings.getIgnoredUsers()], ["4"]);
});

test("MessageTranslate consumes one body and bounds unchanged-result failures", async () => {
    let clones = 0;
    let requests = 0;
    const translator = loadPlugin<typeof import("../src/equicordplugins/messageTranslate/utils/translate.ts")>("equicordplugins/messageTranslate/utils/translate.ts", {
        "@utils/cacheLimits": { TRANSLATION_CACHE_MAX: 2 },
        "@utils/Logger": { Logger: class { error() { } warn() { } } },
        "../settings": { settings: { store: { targetLanguage: "en", confidenceRequirement: 0 } }, getExcludedLanguages: () => new Set() }
    }, {
        fetch: async () => {
            requests++;
            const response = { ok: true, status: 200, json: async () => ({ src: "es", confidence: 1, sentences: [{ trans: "unchanged" }] }), clone: () => { clones++; return response; } };
            return response;
        }
    });
    for (const id of ["1", "2", "3"]) await translator.translate(id, "unchanged");
    assert.equal(clones, 0);
    assert.equal(requests, 3);
    assert.equal(translator.hasFailed("1", "unchanged"), false);
    assert.equal(translator.hasFailed("2", "unchanged"), true);
    assert.equal(translator.hasFailed("3", "unchanged"), true);
});

for (const staleStatus of [200, 429, 500]) test(`SurfaceTranslate stale ${staleStatus} completions cannot release new slots or dedupe keys`, async () => {
    const pending: Array<{ signal: AbortSignal; resolve(value: unknown): void; }> = [];
    const store = { targetLanguage: "en", translateSearchResults: true };
    const { default: plugin } = loadPlugin<{ default: { transformSearchMessage(message: unknown, props: unknown): unknown; stop(): void; }; }>("testcordplugins/surfaceTranslate/index.tsx", {
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@utils/cloneWithDescriptors": { cloneWithDescriptors: (value: object, update: object) => ({ ...value, ...update }) },
        "@utils/constants": { TestcordDevs: {} },
        "@utils/Logger": { Logger: class { warn() { } } },
        "@utils/types": identityPlugin,
        "@webpack/common": { ChannelStore: {}, FluxDispatcher: { dispatch() { } }, MessageStore: { getMessage() { } } }
    }, { fetch: (_url: string, init: { signal: AbortSignal; }) => new Promise(resolve => pending.push({ signal: init.signal, resolve })) });
    const message = (id: string) => ({ id, channel_id: "channel", content: `text ${id}` });
    for (const id of ["a", "b", "c"]) plugin.transformSearchMessage(message(id), { search: true });
    assert.equal(pending.length, 3);
    plugin.stop();
    assert.ok(pending.slice(0, 3).every(request => request.signal.aborted));
    for (const id of ["a", "b", "c", "d", "e"]) plugin.transformSearchMessage(message(id), { search: true });
    assert.equal(pending.length, 6);
    for (const request of pending.slice(0, 3)) request.resolve(staleStatus === 200
        ? { ok: true, status: staleStatus, json: async () => ({ src: "es", sentences: [{ trans: "translated" }] }) }
        : { ok: false, status: staleStatus });
    await tick();
    assert.equal(pending.length, 6, "stale finally drained requests past the three-slot limit");
    if (staleStatus === 429) plugin.transformSearchMessage(message("a"), { search: true });
    for (const request of pending.slice(3, 6)) request.resolve({ ok: true, status: 200, json: async () => ({ src: "es", sentences: [{ trans: "translated" }] }) });
    await tick();
    assert.equal(pending.length, 8, "stale response poisoned the new generation's cooldown or queue");
    plugin.stop();
    for (const request of pending.slice(5)) request.resolve({ status: 429 });
    await tick();
});

test("TranslatePlus deduplicates concurrent requests, respects settings, and releases settled keys", async () => {
    const store = { target: "en", toki: false, sitelen: false, shavian: false };
    const pending: Array<(value: unknown) => void> = [];
    const translator = loadPlugin<typeof import("../src/equicordplugins/translatePlus/utils/translator.ts")>("equicordplugins/translatePlus/utils/translator.ts", {
        "@api/index": { TestcordRequestCoordinator: {} },
        "@equicordplugins/translatePlus/settings": { settings: { store } }
    }, { fetch: () => new Promise(resolve => pending.push(resolve)) });
    const first = translator.translate("hello");
    const duplicate = translator.translate("hello");
    assert.equal(pending.length, 1);
    store.target = "fr";
    const french = translator.translate("hello");
    assert.equal(pending.length, 2);
    for (const resolve of pending.splice(0)) resolve({ ok: true, json: async () => ({ src: "en", sentences: [{ trans: "bonjour" }] }) });
    assert.equal((await first).text, "bonjour");
    assert.equal((await duplicate).text, "bonjour");
    await french;
    const retry = translator.translate("hello");
    assert.equal(pending.length, 1);
    pending.shift()?.({ ok: true, json: async () => ({ src: "en", sentences: [{ trans: "bonjour" }] }) });
    await retry;
});

test("TranslatePlus reuses the Sitelen pattern and repeated detector calls remain stateless", async () => {
    const store = { target: "en", toki: true, sitelen: true, shavian: true };
    let constructions = 0;
    const dictionary = { "󱤀": "a", "󱤁": "b" };
    const translator = loadPlugin<typeof import("../src/equicordplugins/translatePlus/utils/translator.ts")>("equicordplugins/translatePlus/utils/translator.ts", {
        "@api/index": { TestcordRequestCoordinator: { request: async () => dictionary } },
        "@equicordplugins/translatePlus/settings": { settings: { store } }
    }, {
        RegExp: class extends RegExp { constructor(pattern: string, flags: string) { super(pattern, flags); constructions++; } },
        console: { log() { } },
        fetch: async (_url: string, init?: { body?: string; }) => ({ json: async () => ({ translation: [JSON.parse(init?.body ?? "{}").text] }) })
    });
    for (let i = 0; i < 3; i++) {
        const result = await translator.translate("󱤀󱤁");
        assert.equal(result.src, "tp");
        assert.equal(result.text, "a b");
    }
    assert.equal(constructions, 1);
});

test("TranslatePlus notifies both mounted copies and only current subscribers after awaiting", async () => {
    const cleanups: Array<() => void> = [];
    const values: unknown[] = [];
    let resolveTranslation: (value: unknown) => void = () => {};
    let setterIndex = 0;
    const accessory = loadPlugin<typeof import("../src/equicordplugins/translatePlus/utils/accessory.tsx")>("equicordplugins/translatePlus/utils/accessory.tsx", {
        "@equicordplugins/translatePlus/misc/languages": { languages: {} },
        "@equicordplugins/translatePlus/misc/types": { cl() { } },
        "@webpack/common": {
            useState: () => { const index = setterIndex++; return [undefined, (value: unknown) => values.push([index, value])]; },
            useEffect: (effect: () => () => void) => cleanups.push(effect())
        },
        "./icon": {},
        "./translator": { translate: () => new Promise(resolve => { resolveTranslation = resolve; }) }
    });
    const message = { id: "1", content: "hello" } as Parameters<typeof accessory.Accessory>[0]["message"];
    accessory.Accessory({ message });
    accessory.Accessory({ message });
    const request = accessory.handleTranslate(message);
    resolveTranslation({ src: "en", text: "bonjour" });
    await request;
    assert.equal(values.length, 2);
    values.length = 0;
    const afterUnmount = accessory.handleTranslate(message);
    cleanups[0]();
    resolveTranslation({ src: "en", text: "bonjour" });
    await afterUnmount;
    assert.equal(values.length, 1);
    assert.equal((values[0] as [number, unknown])[0], 1);
    cleanups[1]();
    const unmounted = accessory.handleTranslate(message);
    resolveTranslation({ src: "en", text: "bonjour" });
    await unmounted;
    assert.equal(values.length, 1);

    values.length = 0;
    accessory.Accessory({ message });
    const stale = accessory.handleTranslate(message);
    cleanups.at(-1)?.();
    accessory.Accessory({ message: { ...message, content: "edited" } });
    resolveTranslation({ src: "en", text: "obsolete" });
    await stale;
    assert.equal(values.length, 0, "a translation for old content must not update a remounted edited message");
    cleanups.at(-1)?.();
});

for (const path of ["plugins/translate/index.tsx", "testcordplugins/nativeTranslate/index.tsx"]) {
    test(`${path} owns its tooltip timeout through stop`, async () => {
        const timers = new Set<number>();
        const tooltip: boolean[] = [];
        const { default: plugin } = loadPlugin<{ default: { onBeforeMessageSend(channel: string, message: { content: string; }): Promise<void>; stop?(): void; }; }>(path, {
            "@api/ContextMenu": {}, "@utils/constants": { Devs: {}, TestcordDevs: {} }, "@utils/types": identityPlugin,
            "@webpack/common": {}, "./settings": { settings: { store: { autoTranslate: true } } },
            "./TranslateIcon": { setShouldShowTranslateEnabledTooltip: (value: boolean) => tooltip.push(value) },
            "./TranslationAccessory": { clearTranslations() { } },
            "./utils": { translate: async () => ({ text: "TRANSLATED." }) }
        }, {
            setTimeout: () => { timers.add(1); return 1; }, clearTimeout: (id: number) => timers.delete(id)
        });
        const message = { content: "hello" };
        await plugin.onBeforeMessageSend("channel", message);
        assert.equal(timers.size, 1);
        plugin.stop?.();
        assert.equal(timers.size, 0);
        assert.deepEqual(tooltip, [true, false]);
        assert.equal(message.content, path.startsWith("plugins") ? "TRANSLATED." : "translated");
    });
}

test("ID Translater reuses its regex, resets global state, and invalidates changed ranges", () => {
    const store = { translateUserIds: true, translateChannelIds: false, translateRoleIds: false, translateMessageIds: false, minIdLength: 17, maxIdLength: 19, translateOwnMessages: true };
    let regexConstructions = 0;
    const { default: plugin } = loadPlugin<{ default: { modifyIncomingMessage(message: unknown): string; }; }>("testcordplugins/idTranslater/index.tsx", {
        "@api/Settings": { definePluginSettings: () => ({ store }) }, "@utils/constants": { TestcordDevs: {} }, "@utils/types": identityPlugin,
        "@webpack/common": { UserStore: { getCurrentUser: () => ({ id: "self" }), getUser: () => ({}) } }
    }, { RegExp: class extends RegExp { constructor(pattern: string, flags: string) { super(pattern, flags); regexConstructions++; } } });
    for (let i = 0; i < 10; i++) assert.equal(plugin.modifyIncomingMessage({ content: "12345678901234567", author: { id: "other" } }), "<@12345678901234567>");
    assert.equal(regexConstructions, 1);
    store.minIdLength = 18;
    assert.equal(plugin.modifyIncomingMessage({ content: "12345678901234567", author: { id: "other" } }), "12345678901234567");
    assert.equal(regexConstructions, 2);
});

test("TranslatePremium parses tracked IDs once and skips unrelated message menu searches", () => {
    let splits = 0;
    let value = "one, two";
    let lookups = 0;
    const patches = new Map<string, (children: unknown[], props: unknown) => void>();
    const store = {
        get trackedUsers() { return { split(separator: string) { splits++; return value.split(separator); } }; },
        targetLanguage: "en"
    };
    const { default: plugin } = loadPlugin<{ default: { start(): void; flux: { MESSAGE_CREATE(payload: unknown): void; }; }; }>("testcordplugins/TranslatePremium/index.tsx", {
        "@api/Settings": { definePluginSettings: () => ({ store }) }, "@utils/constants": { TestcordDevs: {} }, "@utils/types": identityPlugin,
        "@api/ContextMenu": { addContextMenuPatch: (name: string, patch: (children: unknown[], props: unknown) => void) => patches.set(name, patch), findGroupChildrenByChildId: () => { lookups++; return []; } },
        "@webpack/common": {}
    });
    const trackedValue = store.trackedUsers;
    Object.defineProperty(store, "trackedUsers", { configurable: true, value: trackedValue, writable: true });
    for (let i = 0; i < 10; i++) plugin.flux.MESSAGE_CREATE({ message: { id: `${i}`, content: "hello", author: { id: "not-tracked" } } });
    assert.equal(splits, 1);
    plugin.start();
    patches.get("message")?.([], { message: { id: "unknown" } });
    assert.equal(lookups, 0);
});

test("AITranslate disabled send skips content normalization", async () => {
    const { default: plugin } = loadPlugin<{ default: { onBeforeMessageSend(channel: string, message: { content: string; }): Promise<unknown>; }; }>("testcordplugins/aiTranslate.desktop/index.tsx", {
        "@api/ChatButtons": {}, "@components/ErrorBoundary": { wrap: (value: unknown) => value },
        "@utils/constants": { TestcordDevs: {} }, "@utils/css": { classNameFactory: () => () => "" }, "@utils/types": identityPlugin,
        "@webpack/common": {}, "./settings": { settings: { store: { autoTranslate: false, targetLanguage: "English" } } },
        "./helpers": { shouldTranslateOutgoingContent: () => { throw new Error("disabled plugin normalized content"); } }, "./utils": {}
    });
    assert.equal(await plugin.onBeforeMessageSend("channel", { content: "hello" }), undefined);
});
