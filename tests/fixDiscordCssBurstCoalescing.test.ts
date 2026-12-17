/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";

import { rewriteDiscordSelector } from "../src/utils/css";

type FakeRule = { selectorText: string; cssText: string; cssRules?: FakeRule[]; };

function rule(selectorText: string, body = ""): FakeRule {
    return { selectorText, cssText: `${selectorText} { ${body} }` };
}

function sheetWith(initialRules: FakeRule[]) {
    const rules = initialRules;
    let scans = 0;
    const sheet = {
        ownerNode: null as unknown,
        get cssRules() {
            scans++;
            return rules;
        },
        deleteRule(index: number) {
            rules.splice(index, 1);
        }
    };
    return { sheet, rules, scans: () => scans };
}

test("style reload bursts scan each sheet once without caching away later rules", () => {
    const timers = new Map<number, () => void>();
    let nextTimer = 1;
    let mutationCallback: ((mutations: any[]) => void) | undefined;
    let disconnected = false;

    class FakeHTMLStyleElement {
        readonly nodeType = 1;
        readonly tagName = "STYLE";
        dataset: Record<string, string> = {};
        constructor(readonly sheet: any, readonly id = "") {
            sheet.ownerNode = this;
        }
        matches(selector: string) {
            return selector === "style";
        }
    }

    const sandbox = {
        rewriteDiscordSelector,
        document: { styleSheets: [], head: {}, querySelector: () => null },
        Devs: { Ven: {} },
        StartAt: { DOMContentLoaded: 0 },
        IS_DEV: false,
        performance: { now: () => 0 },
        Logger: class { debug() { } info() { } },
        definePlugin: (plugin: any) => plugin,
        Node: { ELEMENT_NODE: 1 },
        HTMLStyleElement: FakeHTMLStyleElement,
        HTMLLinkElement: class { },
        MutationObserver: class {
            constructor(callback: (mutations: any[]) => void) {
                mutationCallback = callback;
            }
            observe() { }
            disconnect() { disconnected = true; }
        },
        setTimeout(callback: () => void) {
            const id = nextTimer++;
            timers.set(id, callback);
            return id;
        },
        clearTimeout(id: number) {
            timers.delete(id);
        },
        plugin: undefined as any
    };

    const source = readFileSync(new URL("../src/plugins/_core/fixDiscordCss.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
    vm.createContext(sandbox);
    vm.runInContext(esbuild.transformSync(source, { loader: "ts", target: "es2022" }).code, sandbox);
    sandbox.plugin.start();
    const mutate = (target: object, addedNodes: object[] = []) =>
        mutationCallback!([{ type: "childList", target, addedNodes }]);
    const flushTimers = () => {
        const pending = [...timers.values()];
        timers.clear();
        pending.forEach(callback => callback());
    };

    const expensive = rule(".chat:has(.typing)", "contain: layout;");
    const appRegion = rule(".titlebar:has(.overlay)", "app-region: drag;");
    const first = sheetWith([expensive, appRegion]);
    const style = new FakeHTMLStyleElement(first.sheet);
    for (let i = 0; i < 12; i++) mutate(style);
    flushTimers();
    assert.equal(first.scans(), 1, "identical mutations should produce one trailing CSSOM scan");
    assert.equal(first.rules.includes(expensive), false);
    assert.equal(first.rules.includes(appRegion), true, "window dragging rules must survive");

    mutate(style);
    first.rules.push(expensive);
    for (let i = 0; i < 11; i++) mutate(style);
    flushTimers();
    assert.equal(first.scans(), 2, "only the later burst should rescan the existing sheet");
    assert.equal(first.rules.includes(expensive), false, "rules reintroduced during a burst must be stripped");

    const secondExpensive = rule("body:has(.modal)");
    const secondAppRegion = rule(".titlebar:has(.menu)", "app-region: no-drag;");
    const second = sheetWith([secondExpensive, secondAppRegion]);
    const newStyle = new FakeHTMLStyleElement(second.sheet);
    for (let i = 0; i < 8; i++) mutate(sandbox.document.head, [newStyle]);
    flushTimers();
    assert.equal(second.scans(), 1, "duplicate node notifications should scan a new sheet once");
    assert.equal(second.rules.includes(secondExpensive), false);
    assert.equal(second.rules.includes(secondAppRegion), true);

    const merged = sheetWith([rule(".already-rewritten")]);
    const mergedStyle = new FakeHTMLStyleElement(merged.sheet, "vc-merged-discord-css-lazy-2");
    mergedStyle.dataset.vcHasStripped = "1";
    mutate(sandbox.document.head, [mergedStyle]);
    mutate(mergedStyle);
    flushTimers();
    assert.equal(merged.scans(), 0, "raw-normalized batches must not allocate CSSOM rules again");

    sandbox.plugin.stop();
    assert.equal(disconnected, true);
    assert.equal(timers.size, 0, "stop must cancel a queued scan");
});
