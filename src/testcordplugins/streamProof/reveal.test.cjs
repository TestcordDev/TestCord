/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { test } = require("node:test");

test("hold reveal resets on key release, focus loss and stop", () => {
    const docEvents = new Map(), windowEvents = new Map(), classes = new Set();
    const target = events => ({ addEventListener: (key, fn) => events.set(key, fn), removeEventListener: key => events.delete(key) });
    const document = { ...target(docEvents), body: { classList: {
        add: key => classes.add(key), remove: (...keys) => keys.forEach(key => classes.delete(key)),
        toggle: (key, enabled) => enabled ? classes.add(key) : classes.delete(key)
    } }, querySelectorAll: () => [] };
    const nativeSettings = def => ({ store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(x => x.default)?.value])), use() {} });
    const mocks = {
        "./styles.css?managed": "streamproof-style", "@api/ChatButtons": {},
        "@api/HeaderBar": { removeHeaderBarButton() {}, removeChannelToolbarButton() {} },
        "@api/Settings": { definePluginSettings: nativeSettings },
        "@utils/constants": { EquicordDevs: { TheArmagan: {} } },
        "@utils/types": { __esModule: true, default: value => value, OptionType: {} },
        "@webpack": { findByPropsLazy: () => ({}) }, "@webpack/common": {}
    };
    let source = fs.readFileSync(require("node:path").join(__dirname, "index.tsx"), "utf8");
    if (process.env.STREAMPROOF_RED === "1") source = source.replace('window.addEventListener("blur", revealKeyReset);', "");
    const module = { exports: {} };
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText, {
        module, exports: module.exports, require(name) { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; },
        IS_DISCORD_DESKTOP: false, document, window: target(windowEvents), console
    });
    const plugin = module.exports.default;
    plugin.start();
    const reveal = "stream-proof-reveal-all";
    docEvents.get("keydown")({ code: "Insert" }); assert.equal(classes.has(reveal), true);
    docEvents.get("keyup")({ code: "Insert" }); assert.equal(classes.has(reveal), false);
    docEvents.get("keydown")({ code: "Insert" });
    assert.equal(typeof windowEvents.get("blur"), "function", "focus loss must reset held reveal");
    windowEvents.get("blur")(); assert.equal(classes.has(reveal), false);
    docEvents.get("keydown")({ code: "Insert" }); plugin.stop();
    assert.equal(classes.has(reveal), false); assert.equal(docEvents.size, 0); assert.equal(windowEvents.size, 0);
});
