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

import { SettingsStore } from "./SettingsStore";

function pluginSettings(store: SettingsStore<{ plugins: Record<string, { enabled: boolean; value: number; }>; }>) {
    const source = readFileSync(new URL("../api/Settings.ts", import.meta.url), "utf8");
    const start = source.indexOf("export function definePluginSettings<");
    const end = source.indexOf("\ntype UseSettings<", start);
    assert.ok(start !== -1 && end > start);
    const module = { exports: {} as { definePluginSettings(definition: object): { pluginName: string; store: { value: number; }; plain: { value: number; } | undefined; }; } };
    vm.runInNewContext(transformSync(source.slice(start, end), { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports,
        SettingsStore: store, PlainSettings: store.plain, Settings: store.store
    });
    const settings = module.exports.definePluginSettings({});
    settings.pluginName = "Example";
    return settings;
}

test("plugin settings caches preserve identity and invalidate on replacement, deletion and migration", () => {
    const store = new SettingsStore<{ plugins: Record<string, { enabled: boolean; value: number; }>; }>({ plugins: { Example: { enabled: true, value: 1 } } });
    const settings = pluginSettings(store);
    const first = settings.store;
    assert.equal(first, settings.store);
    assert.equal(settings.plain, store.plain.plugins.Example);
    const version = store.structureVersion;
    settings.store.value = 2;
    assert.equal(settings.plain?.value, 2);
    assert.equal(store.structureVersion, version);

    store.store.plugins.Example = { enabled: true, value: 3 };
    assert.notEqual(settings.store, first);
    assert.equal(settings.store.value, 3);
    assert.equal(settings.plain, store.plain.plugins.Example);
    delete store.store.plugins.Example;
    assert.equal(settings.plain, undefined);

    store.plain.plugins.Example = { enabled: true, value: 4 };
    store.markAsChanged();
    assert.equal(settings.store.value, 4);
    assert.equal(settings.plain, store.plain.plugins.Example);
});

test("version-gated lazy resolution retries only after new modules without losing safe unresolved traps", () => {
    const source = readFileSync(new URL("../utils/lazy.ts", import.meta.url), "utf8");
    const module = { exports: {} as { proxyLazy<T>(factory: () => T, attempts: number, isChild: boolean, getVersion: () => number): T; } };
    vm.runInNewContext(transformSync(source, { loader: "ts", format: "cjs" }).code, { module, exports: module.exports });
    let version = 1;
    let calls = 0;
    let resolved: { value: number; } | undefined = undefined;
    const proxy = module.exports.proxyLazy(() => { calls++; return resolved; }, 5, true, () => version);
    assert.equal(proxy?.value, undefined);
    assert.equal(proxy?.value, undefined);
    assert.equal(calls, 1);
    resolved = { value: 42 };
    version++;
    assert.equal(proxy?.value, 42);
    assert.equal(proxy?.value, 42);
    assert.equal(calls, 2);
});
