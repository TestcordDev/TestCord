/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Only synthetic data and clipboard/host stubs. No account or network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const { test } = require("node:test");

function loadPlugin() {
    const state = { lock: undefined, lockRead: null, decrypt: async () => { throw new Error("fixture decrypt failure"); }, verify: null, modal: null };
    const copies = [], toasts = [], logs = [];
    let tokenReads = 0;
    const element = (type, props) => ({ type, props });
    const fakeNative = { decryptSecret: value => state.decrypt(value), verifyLock: () => state.verify() };
    const mocks = {
        "test/jsx-runtime": { jsx: element, jsxs: element },
        "@api/Commands": { ApplicationCommandInputType: { BUILT_IN: 1 }, ApplicationCommandOptionType: {}, sendBotMessage: () => assert.fail("Never expose a token in chat") },
        "@api/HeaderBar": {},
        "@api/index": { DataStore: { get: async key => key === "DXTokenImporter_lock" ? state.lockRead ? await state.lockRead() : state.lock : undefined, set: async () => {} } },
        "@api/PluginManager": { isPluginEnabled: () => false },
        "@api/Settings": { migratePluginSettings() {}, definePluginSettings: def => ({ store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(option => option.default)?.value])) }) },
        "@components/FormSwitch": {},
        "@testcordplugins/tokenLogin": { __esModule: true, default: {} },
        "@utils/constants": { TestcordDevs: {} },
        "@utils/css": { classNameFactory: prefix => key => prefix + key },
        "@utils/discord": { copyWithToast: () => assert.fail("Secret copy must not use logging clipboard helper") },
        "@utils/Logger": { Logger: class { debug(...args) { logs.push(args); } warn(...args) { logs.push(args); } error(...args) { logs.push(args); } } },
        "@utils/misc": { identity: value => value },
        "@utils/modal": { openModal: render => { state.modal = render({ onClose() {} }); } }, "@utils/text": {},
        "@utils/types": { __esModule: true, default: value => value, OptionType: {} },
        "@utils/web": {},
        "@webpack": { findByProps: () => ({ getToken: () => { tokenReads++; return "SYNTHETIC-NOT-A-CREDENTIAL"; } }) },
        "@webpack/common": { useState: value => [value === "" ? "fixture-passphrase" : value, () => {}], Button: { Colors: {} }, UserStore: { getCurrentUser: () => ({ id: "fixture-account" }) }, Menu: { MenuItem: "menu-item" }, showToast: message => toasts.push(message), Toasts: { Type: { FAILURE: "failure", SUCCESS: "success" } } },
        "./common": { TOKEN_REGEX_SOURCE: "SYNTHETIC", isEncryptedPayload: () => false },
        "./style.css?managed": {}
    };
    const module = { exports: {} };
    vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, "index.tsx"), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "test" }).code, {
        module, exports: module.exports,
        require(name) { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; },
        window: { DiscordNative: { clipboard: { copy: value => copies.push(value) } } },
        document: { addEventListener() {}, removeEventListener() {} },
        VencordNative: { pluginHelpers: { DXTokenImporter: fakeNative } },
        console: { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
        setTimeout, clearTimeout, setInterval, clearInterval
    });
    const plugin = module.exports.default;
    const copy = () => plugin.commands.find(command => command.name === "token").execute();
    return { state, plugin, copies, toasts, logs, copy, reads: () => tokenReads };
}

test("corrupt or unreadable local lock refuses token reads and clipboard", async () => {
    for (const lock of ["encrypted-fixture", "", {}, { salt: "", verifier: "" }]) {
        const h = loadPlugin();
        await h.plugin.start(); h.state.lock = lock;
        await h.copy();
        assert.equal(h.reads(), 0, "invalid lock must fail before reading token");
        assert.equal(h.copies.length, 0);
        assert.ok(h.toasts.some(message => /Could not copy/.test(message)));
        h.plugin.stop();
    }
});

test("valid locked copy is denied and absent lock copies locally via the same command/menu owner", async () => {
    const h = loadPlugin(); await h.plugin.start();
    h.state.lock = { salt: "fixture", verifier: "fixture" };
    await h.copy(); assert.equal(h.reads(), 0); assert.equal(h.copies.length, 0);
    h.state.lock = undefined; await h.copy();
    assert.equal(h.copies.length, 1); assert.match(h.toasts.at(-1), /Never share/);
    const menu = []; h.plugin.contextMenus["user-settings-cog-context"](menu);
    assert.equal(menu.length, 1); menu[0].props.action();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.copies.length, 2);
    assert.equal(JSON.stringify(h.logs).includes("SYNTHETIC-NOT-A-CREDENTIAL"), false);
    h.plugin.stop();
});

test("logout cancels a pending token-copy lock read", async () => {
    const h = loadPlugin(); await h.plugin.start();
    let release;
    h.state.lockRead = () => new Promise(resolve => { release = resolve; });
    const pending = h.copy();
    h.plugin.flux?.LOGOUT?.(); release(undefined); await pending;
    assert.equal(h.reads(), 0); assert.equal(h.copies.length, 0);
    h.plugin.stop();
});

test("an unlock verification started before logout cannot unlock the new session", async () => {
    const h = loadPlugin(); await h.plugin.start();
    h.state.lock = { salt: "fixture", verifier: "fixture" };
    h.plugin.handleQuickSwitch({ altKey: true, key: "g", preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(h.state.modal);
    const tree = h.state.modal.type(h.state.modal.props);
    const submit = tree.props.children[1].props.children[1].props.onClick;
    let finish;
    h.state.verify = () => new Promise(resolve => { finish = resolve; });
    const pending = submit();
    await new Promise(resolve => setImmediate(resolve));
    h.plugin.flux.LOGOUT(); finish(true); await pending;
    await h.copy();
    assert.equal(h.reads(), 0, "stale successful verification must not re-unlock after logout");
    assert.equal(h.copies.length, 0);
    h.plugin.stop();
});

test("stopping cancels a pending copy before reading a token", async () => {
    const h = loadPlugin(); await h.plugin.start();
    let release;
    h.state.lockRead = () => new Promise(resolve => { release = resolve; });
    const pending = h.copy(); h.plugin.stop(); release(undefined); await pending;
    assert.equal(h.reads(), 0); assert.equal(h.copies.length, 0);
});
