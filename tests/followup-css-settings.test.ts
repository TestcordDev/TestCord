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

function loadSettings(eagerLoad: boolean) {
    const source = readFileSync(new URL("../src/plugins/betterSettings/index.tsx", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/export /g, "")
        .replace("default definePlugin(", "globalThis.plugin = definePlugin(");
    const preloads: string[] = [];
    let afterRender: (() => void) | undefined;
    let cancellations = 0;
    const sandbox = {
        definePlugin: (plugin: object) => plugin,
        definePluginSettings: () => ({ store: { eagerLoad, organizeMenu: false } }),
        extractAndLoadChunksLazy: ([marker]: string[]) => () => { preloads.push(marker); return Promise.resolve(); },
        DefaultExtractAndLoadChunksRegex: /chunk/,
        findCssClassesLazy: () => ({}), classNameFactory: () => () => "",
        runAfterFirstRender: (callback: () => void) => { afterRender = callback; return () => { afterRender = undefined; cancellations++; }; },
        loadUserSettingsModal: () => { preloads.push("user"); return Promise.resolve(); },
        Plugins: {}, CoreSettings: { customEntries: [] }, registerSchema: () => () => {}, registerKeybind: () => () => {},
        enableStyle() {}, disableStyle() {}, fullHeightStyle: {},
        Logger: class { error() {} }, Devs: { Kyuuhachi: {} }, OptionType: { BOOLEAN: 0 },
        MainSettingsIcon: {}, PencilSparkleIcon: {}, TestCordIcon: {}, UserIcon: {}, CreditCardIcon: {}, AppsIcon: {}, GameControllerIcon: {}, HammerAndChiselIcon: {}, AchievementsIcon: {},
        SettingsHub: () => null,
        plugin: undefined as unknown as { start(): void; stop(): void; }
    };
    vm.runInNewContext(transformSync(source, { loader: "tsx", target: "es2022" }).code, sandbox);
    return { plugin: sandbox.plugin, preloads, render: () => afterRender?.(), cancellations: () => cancellations };
}

test("opted-in BetterSettings preloading waits for first render and stop cancels pending work", async () => {
    const h = loadSettings(true);
    h.plugin.start();
    assert.equal(h.preloads.length, 0, "five chunk requests must not compete with Discord's first render");
    h.render();
    await Promise.resolve();
    assert.equal(h.preloads.length, 5, "preloading remains enabled after first render");
    h.plugin.stop();
    const stopped = loadSettings(true);
    stopped.plugin.start();
    stopped.plugin.stop();
    stopped.render();
    assert.equal(stopped.preloads.length, 0);
    assert.equal(stopped.cancellations(), 1);
    const lazy = loadSettings(false);
    lazy.plugin.start();
    lazy.render();
    assert.equal(lazy.preloads.length, 0);
    lazy.plugin.stop();
});
