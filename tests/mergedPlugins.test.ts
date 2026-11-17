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

import { featureSettingKey, featureToggleKey, isMergedFeatureEnabled, migrateMergedPluginSettings } from "../src/utils/mergedPluginSettings.ts";

function harness() {
    const configurations: Record<string, Record<string, unknown>> = {
        Current: { enabled: true, delay: 20 },
        Original: { enabled: true, delay: 5 }
    };
    const started: string[] = [];
    const stopped: string[] = [];
    const subscribed: string[] = [];
    const usedFilters: readonly string[][] = [];
    const OptionType = { STRING: 0, NUMBER: 1, BOOLEAN: 3, SELECT: 4, COMPONENT: 6 };
    function definePluginSettings(def: Record<string, Record<string, unknown>>) {
        const result = {
            pluginName: "",
            def,
            get store() {
                const target = configurations[result.pluginName] ??= {};
                return new Proxy(target, {
                    get(target, key) {
                        if (typeof key === "string" && !(key in target) && def[key]) {
                            const option = def[key];
                            const choices = option.options as { default?: boolean; value: unknown }[] | undefined;
                            target[key] = option.default ?? choices?.find(choice => choice.default)?.value;
                        }
                        return Reflect.get(target, key);
                    }
                });
            },
            get plain() { return this.store; },
            use(filter: readonly string[]) {
                (usedFilters as string[][]).push(filter as string[]);
                return this.store;
            }
        };
        return result;
    }
    const currentSettings = definePluginSettings({ delay: { type: OptionType.NUMBER, default: 20, description: "Delay." } });
    currentSettings.pluginName = "Current";
    const originalSettings = definePluginSettings({ delay: { type: OptionType.NUMBER, default: 5, description: "Delay." } });
    originalSettings.pluginName = "Original";
    const current = {
        name: "Current", id: "Current", description: "Current.", authors: [], settings: currentSettings,
        commands: [{ name: "current-command" }],
        chatBarButton: {},
        patches: [{ find: "stable", replacement: { match: /stable/, replace: "$self.run()" } }]
    };
    const original = {
        name: "Original", id: "Original", description: "Original.", authors: [], settings: originalSettings,
        contextMenus: {}, userAreaButton: {},
        patches: [{ find: "other", replacement: { match: /other/, replace: () => "$self.original()" } }]
    };
    const sandbox = {
        IS_REPORTER: false, Object, Map, Set, structuredClone,
        featureSettingKey, featureToggleKey, isMergedFeatureEnabled, migrateMergedPluginSettings,
        definePluginSettings, OptionType,
        SettingsStore: { plain: { plugins: configurations }, markAsChanged() {} },
        Logger: class { error(message: string) { throw new Error(message); } },
        ErrorBoundary: { wrap: (component: unknown) => component },
        FluxDispatcher: {},
        startPlugin(plugin: { name: string; started?: boolean }) { started.push(plugin.name); plugin.started = true; return true; },
        stopPlugin(plugin: { name: string; started?: boolean }) { stopped.push(plugin.name); plugin.started = false; },
        subscribePluginFluxEvents(plugin: { name: string }) { subscribed.push(plugin.name); }
    };
    const source = readFileSync(new URL("../src/utils/mergedPlugins.tsx", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export function mergePluginFeatures", "function mergePluginFeatures");
    vm.createContext(sandbox);
    vm.runInContext(transformSync(`${source}\nglobalThis.merge = mergePluginFeatures;`, { loader: "tsx" }).code, sandbox);
    const merge = (sandbox as typeof sandbox & { merge: (name: string, features: unknown[]) => {
        start(): void; stop(): void; settings: typeof currentSettings; dependencies: string[]; aliases: string[];
        patches: { predicate(): boolean; replacement: { replace: string | (() => string) }[] }[];
    } }).merge;
    const plugin = merge("Current", [{ key: "current", plugin: current }, { key: "original", plugin: original }]);
    return { plugin, configurations, currentSettings, originalSettings, started, stopped, subscribed, usedFilters };
}

test("Merged settings proxies preserve independent reads, writes, defaults and settings hooks", () => {
    const h = harness();
    assert.equal(h.currentSettings.store.delay, 20);
    assert.equal(h.originalSettings.store.delay, 5);
    h.originalSettings.store.delay = 12;
    assert.equal(h.configurations.Current.original_delay, 12);
    assert.equal(h.configurations.Current.delay, 20);
    assert.equal(h.configurations.Original.delay, 5);
    assert.equal(h.originalSettings.plain.delay, 12);
    assert.deepEqual(Object.keys(h.originalSettings.store), ["delay"]);
    assert.equal("delay" in h.originalSettings.store, true);
    h.originalSettings.use(["delay"]);
    h.originalSettings.use(["delay"]);
    assert.deepEqual([...h.usedFilters[0]], ["original_delay"]);
    assert.equal(h.usedFilters[0], h.usedFilters[1]);
    const option = h.plugin.settings.def.original_delay;
    assert.equal((option.hidden as () => boolean)(), false);
    h.configurations.Current.mergeBehavior = "current";
    assert.equal((option.hidden as () => boolean)(), true);
});

test("Custom setup starts both saved feature sets and shuts them down in reverse order", () => {
    const h = harness();
    h.plugin.start();
    assert.deepEqual(h.started, ["Current", "Original"]);
    assert.deepEqual(h.subscribed, ["Current", "Original"]);
    h.plugin.stop();
    assert.deepEqual(h.stopped, ["Original", "Current"]);
});

test("Selecting an old behavior starts only that implementation and patches target its own object", () => {
    const h = harness();
    h.configurations.Current.mergeBehavior = "original";
    h.plugin.start();
    assert.deepEqual(h.started, ["Original"]);
    assert.equal(h.plugin.patches[0].predicate(), false);
    assert.equal(h.plugin.patches[1].predicate(), true);
    assert.equal(h.plugin.patches[0].replacement[0].replace, '$self.implementations["current"].run()');
    assert.equal((h.plugin.patches[1].replacement[0].replace as () => string)(), '$self.implementations["original"].original()');
    h.plugin.stop();
    assert.deepEqual(h.stopped, ["Original"]);
});

test("Merged plugin enables all required APIs and exposes old names as aliases, not additional plugins", () => {
    const h = harness();
    assert.deepEqual([...h.plugin.dependencies].sort(), ["ChatInputButtonAPI", "CommandsAPI", "ContextMenuAPI", "UserAreaAPI"].sort());
    assert.deepEqual([...h.plugin.aliases], ["Original"]);
});
