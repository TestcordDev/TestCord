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

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const stripImports = (source: string) => source.replace(/^import .*;\r?\n/gm, "");

function typingHarness() {
    const selectedStore = {};
    const typingStore = { getTypingUsers: () => ({}) };
    let selectedChannel = "first";
    const subscriptions: Array<{ stores: object[]; select: () => unknown; deps: unknown[]; }> = [];
    const context = vm.createContext({
        definePlugin: (plugin: object) => plugin,
        definePluginSettings: () => ({ store: { includeCurrentChannel: true, includeMutedChannels: true } }),
        OptionType: { BOOLEAN: 1, SELECT: 2 },
        Devs: {},
        findComponentByCodeLazy: () => null,
        TypingStore: typingStore,
        SelectedChannelStore: Object.assign(selectedStore, { getChannelId: () => selectedChannel }),
        UserStore: { getCurrentUser: () => ({ id: "self" }) },
        areArraysTheSame: () => true,
        useStateFromStores: (stores: object[], select: () => unknown, deps: unknown[]) => {
            subscriptions.push({ stores, select, deps });
            return select();
        }
    });
    vm.runInContext(transformSync(stripImports(read("plugins/typingIndicator/index.tsx")).replace("export default definePlugin(", "globalThis.plugin = definePlugin("), { loader: "tsx" }).code, context);
    vm.runInContext("TypingIndicator({channelId:'target',guildId:'guild'})", context);
    const subscription = subscriptions.find(s => s.stores.includes(selectedStore));
    if (!subscription) throw new Error("missing SelectedChannelStore subscription");
    return { subscription, select: (id: string) => { selectedChannel = id; return subscription.select(); } };
}

test("typing indicators only invalidate when their own selected state changes", () => {
    const h = typingHarness();
    assert.equal(h.select("first"), h.select("second"));
    assert.equal(h.select("target"), true);
    assert.equal(h.select("third"), false);
    assert.deepEqual(Array.from(h.subscription.deps), ["target"]);
});

class Element {
    parentReads = 0;
    constructor(readonly parent: Element | null) {}
    get parentElement() { this.parentReads++; return this.parent; }
    getAttribute() { return null; }
    matches() { return false; }
    style = { backgroundImage: "" };
}

function ancestorHarness() {
    const context = vm.createContext({ HTMLElement: Element });
    vm.runInContext(transformSync(stripImports(read("equicordplugins/dragify/targets.ts")), { loader: "ts", format: "cjs" }).code, Object.assign(context, { module: { exports: {} } }));
    return (elements: Element[]) => vm.runInContext("collectAncestors(elements)", Object.assign(context, { elements })) as Element[];
}

test("drag target ancestry visits each node once for a full composed path", () => {
    const ancestors: Element[] = [];
    for (let i = 0; i < 100; i++) ancestors.unshift(new Element(ancestors[0] ?? null));
    const result = ancestorHarness()(ancestors);
    assert.deepEqual(Array.from(result), ancestors);
    assert.equal(ancestors.reduce((sum, el) => sum + el.parentReads, 0), ancestors.length);
});

test("drag ancestry keeps composed-path order across separate roots and shared ancestors", () => {
    const root = new Element(null);
    const child = new Element(root);
    const sibling = new Element(root);
    const shadowRootChild = new Element(null);
    const result = ancestorHarness()([child, sibling, shadowRootChild, root]);
    assert.deepEqual(Array.from(result), [child, root, sibling, shadowRootChild]);
});
