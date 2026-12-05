/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
async function load(entry, fixture, stubs) {
    const bundle = (await build({ entryPoints: [join(here, entry)], bundle: true, write: false, format: "cjs", platform: "node", plugins: [{ name: "fixtures", setup(b) {
        b.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: "fixture" } : undefined);
        b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: stubs[args.path], loader: "js" }));
    } }] })).outputFiles[0].text;
    const module = { exports: {} };
    runInNewContext(bundle, { fixture, module, exports: module.exports, structuredClone, TextEncoder, VencordNative: { pluginHelpers: { E2EEPrivateChat: fixture.native } } });
    return module.exports;
}
function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
}
const empty = name => ({ conversations: [{ channelId: name }], invites: {}, pairings: [], accepted: {}, receipts: {} });
const storage = { "@api/DataStore": "export const get=key=>fixture.get(key);export const set=(key,value)=>fixture.set(key,value);" };

test("an old account load cannot replace or persist the new account's conversations", async () => {
    const a = deferred(), b = deferred();
    const writes = [];
    const api = await load("store.ts", { get: key => key.endsWith(":a") ? a.promise : b.promise, set: (key, value) => writes.push({ key, value }) }, storage);
    const first = api.loadStore("a");
    await Promise.resolve();
    const second = api.loadStore("b");
    await Promise.resolve();
    b.resolve(empty("b-chat")); await second;
    a.resolve(empty("a-chat")); await first;
    assert.equal(api.allConversations()[0]?.channelId, "b-chat");
    await api.saveStore();
    assert.equal(writes[0].key, "e2eeChat-v2:b");
    assert.equal(writes[0].value.conversations[0].channelId, "b-chat");
});

test("stop invalidates a pending load and clears the old account immediately", async () => {
    const pending = deferred();
    const api = await load("store.ts", { get: () => pending.promise, set: () => {} }, storage);
    const loading = api.loadStore("a");
    await Promise.resolve();
    api.clearStore();
    pending.resolve(empty("a-chat")); await loading;
    assert.equal(api.allConversations().length, 0);
    await assert.rejects(api.saveStore());
});

test("an interrupted provider contact open cannot write into the next account", async () => {
    const opening = deferred();
    const fixture = { user: { id: "111111111111111111" }, persisted: [], opened: [],
        open: () => opening.promise };
    const api = await load("controller.ts", fixture, {
        "@api/Notifications": "export const showNotification=()=>{};",
        "@webpack/common": "export const UserStore={getCurrentUser:()=>fixture.user,getUser:()=>undefined};",
        "./backend": `export const openLocalConversation=()=>fixture.open();
            export const providerStatus=()=>({connected:true});export const stopAll=()=>{};
            export const pollProviders=async()=>({});export const providerContacts=()=>[];
            export const providerHistory=async()=>({messages:[]});export const sendProviderMessage=async()=>({ok:true});`,
        "./store": `export const loadStore=async()=>{};export const clearStore=()=>{};
            export const conversationByProvider=()=>undefined;export const allConversations=()=>[];
            export const appendMessage=()=>{};export const clearHistory=async()=>{};
            export const conversationByChannel=()=>undefined;export const messagesFor=()=>[];
            export const replaceMessages=()=>{};export const saveStore=async()=>{};
            export const upsertConversation=async c=>fixture.persisted.push(c);`,
        "./ChatView": "export const showChat=id=>fixture.opened.push(id);",
        "./invitations": "export const handleControl=()=>{};",
    });
    api.configureController(() => ({ localRetentionHours: 0 }));
    await api.initStore();
    const pending = api.openContact(2, "7", "Old contact");
    api.stopController(); fixture.user = { id: "222222222222222222" };
    await api.initStore();
    opening.resolve({ conversationId: "7" });
    await pending.catch(() => {});
    assert.equal(fixture.persisted.length, 0, "old contact was persisted under the new account");
});

const common = { "@webpack/common": "export const UserStore={getCurrentUser:()=>fixture.user};" };
const options = { pythonPath: "python3", simplexBinary: "libsimplex.so", simplexName: "test", cwtchLibrary: "/usr/lib/cwtch/libCwtch.so", torPath: "tor" };
function nativeFixture() {
    return { user: { id: "111111111111111111" }, native: {
        start: async () => ({ ok: true }), stop: async () => {},
        call: async action => action === "contacts" ? { contacts: [] } : { connected: true },
    } };
}
test("stopping while connect is pending cannot repopulate provider status", async () => {
    const fixture = nativeFixture(), connecting = deferred();
    fixture.native.call = async action => action === "connect" ? connecting.promise : { connected: true, contacts: [] };
    const api = await load("backend.ts", fixture, common);
    const start = api.startProvider("simplex", options);
    await Promise.resolve(); await Promise.resolve();
    await api.stopAll(); connecting.resolve({ connected: true });
    await start.catch(() => {});
    assert.equal(api.providerStatus("simplex"), undefined);
});
test("a changed bridge configuration invalidates other cached provider sessions", async () => {
    const fixture = nativeFixture();
    const api = await load("backend.ts", fixture, common);
    await api.startProvider("simplex", options);
    await api.startProvider("cwtch", { ...options, torPath: "/usr/local/bin/tor" });
    assert.notEqual(api.providerStatus("simplex")?.connected, true);
    assert.equal(api.providerStatus("cwtch")?.connected, true);
});
