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

function loadDmReadReceipt() {
    let messageStoreEmits = 0;
    const savedData = new Map<string, Set<string>>();
    const source = readFileSync(new URL("../src/testcordplugins/dmReadReceipt/index.tsx", import.meta.url), "utf8")
        .replace(/^import .*\r?\n/gm, "")
        .replace("export default definePlugin(", "const plugin = definePlugin(");

    const input = `${source}\nglobalThis.testApi = { fromRecipient, remember, load, subscribeReceipts, plugin, settings };`;
    const { code } = esbuild.transformSync(input, { loader: "tsx", jsxFactory: "React.createElement", target: "esnext" });

    const sandbox: Record<string, any> = {
        console,
        Map,
        Set,
        Number,
        Object,
        Array,
        Promise,
        DataStore: {
            createStore: () => ({}),
            get: async (key: string) => savedData.get(key),
            set: async (key: string, val: Set<string>) => { savedData.set(key, new Set(val)); },
            clear: async () => { savedData.clear(); }
        },
        definePluginSettings: (def: Record<string, any>) => {
            const store = Object.fromEntries(Object.entries(def).map(([k, v]) => [k, v.default]));
            return { def, store, use: () => store };
        },
        ErrorBoundary: { wrap: (fn: any) => fn },
        TestcordDevs: { Sharp: { name: "Sharp", id: 0n } },
        makeLazy: (fn: () => any) => {
            let val: any;
            return () => (val ??= fn());
        },
        Logger: class { warn() { } },
        definePlugin: (p: any) => p,
        OptionType: { BOOLEAN: 3 },
        proxyLazyWebpack: (fn: () => any) => fn(),
        lodash: {
            debounce: (fn: any) => Object.assign((...args: any[]) => fn(...args), { flush() { }, cancel() { } })
        },
        ChannelStore: {
            getChannel: (id: string) => id === "dm-1" ? { id, isDM: () => true, getRecipientId: () => "bob" } : null
        },
        MessageStore: {
            getMessages: () => ({ get: () => ({ author: { id: "me" }, reactions: [] }), last: () => null }),
            emitChange: () => { messageStoreEmits++; }
        },
        UserStore: { getCurrentUser: () => ({ id: "me" }) },
        TypingStore: { isTyping: () => false },
        SnowflakeUtils: { compare: (a: string, b: string) => Number(BigInt(a) - BigInt(b)) },
        React: { createElement: () => null, useSyncExternalStore: (_sub: any, snap: () => any) => snap() },
        useEffect: () => { },
        useStateFromStores: (_stores: any, fn: () => any) => fn()
    };

    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    return { api: sandbox.testApi, getMessageStoreEmits: () => messageStoreEmits, savedData };
}

test("DmReadReceipt detects normal and super reactions from the recipient without false negatives", () => {
    const { api } = loadDmReadReceipt();

    assert.equal(api.fromRecipient({ count: 1, burst_count: 0, me: false, me_burst: false }), true);
    assert.equal(api.fromRecipient({ count: 1, burst_count: 0, me: true, me_burst: false }), false);
    assert.equal(api.fromRecipient({ count: 0, burst_count: 1, me: false, me_burst: false }), true);
    assert.equal(api.fromRecipient({ count: 1, burst_count: 1, me: false, me_burst: true }), true);
    assert.equal(api.fromRecipient({ count: 1, burst_count: 1, me: true, me_burst: false }), true);
    assert.equal(api.fromRecipient({ count: 1, burst_count: 1, me: true, me_burst: true }), false);
});

test("DmReadReceipt notifies local subscribers instead of broadcasting MessageStore.emitChange", async () => {
    const { api, getMessageStoreEmits, savedData } = loadDmReadReceipt();
    savedData.set("me", new Set(["100"]));

    let localNotifies = 0;
    const unsub = api.subscribeReceipts(() => { localNotifies++; });

    await api.load();
    assert.equal(localNotifies, 1);
    assert.equal(getMessageStoreEmits(), 0);

    api.plugin.flux.MESSAGE_REACTION_ADD({
        channelId: "dm-1",
        messageId: "200",
        messageAuthorId: "me",
        userId: "bob"
    });
    assert.equal(localNotifies, 2);
    assert.equal(getMessageStoreEmits(), 0);

    unsub();
});
