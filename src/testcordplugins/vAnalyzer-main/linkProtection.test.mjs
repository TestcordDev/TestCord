/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { transformSync } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const listeners = new Map();
const modals = [];
const opened = [];
const requests = [];
const stored = new Map([["vAnalyzer_antiScamDomains", ["Cached.Example."]]]);
const config = { warnOnLinkClick: true, enableBlocklists: true, enableFmhyBlocklist: false, useBuiltinWhitelist: true, customWhitelist: "", customBlocklist: "" };
class Element {
    closest() { return this.anchor ?? null; }
}
class Anchor extends Element {
    constructor(href) { super(); this.href = href; this.protocol = new URL(href).protocol; this.anchor = this; }
}
const modules = new Map();
let online = true;
const sandbox = {
    console, URL, AbortController, AbortSignal, TextDecoder, TextEncoder, Response, setTimeout, clearTimeout,
    Element, HTMLAnchorElement: Anchor, Node: class {},
    document: {
        addEventListener(type, listener, capture) { assert.equal(capture, true); assert.ok(!listeners.has(type)); listeners.set(type, listener); },
        removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); }
    },
    VencordNative: { native: { openExternal: href => opened.push(href) } },
    fetch: async (url, options) => {
        requests.push({ url, options });
        if (!online) throw new Error("fixture offline");
        return new Response("WWW.Bad.Example.\n sub.listed.example \ninvalid/path\ncom\nBÜCHER.example\n");
    }
};
const context = vm.createContext(sandbox);
const jsx = (type, props, ...children) => ({ type, props: { ...props, children } });
function load(path) {
    if (modules.has(path)) return modules.get(path).exports;
    const module = { exports: {} };
    modules.set(path, module);
    const require = spec => {
        if (spec.endsWith(".css")) return {};
        if (spec === "@utils/types") return { __esModule: true, default: value => value };
        if (spec === "@utils/Logger") return { Logger: class { warn() {} error() {} } };
        if (spec === "@utils/css") return { classNameFactory: () => () => "" };
        if (spec === "@api/DataStore") return { get: async key => stored.get(key), set: async (key, value) => stored.set(key, value) };
        if (spec === "@utils/modal") return {
            openModal: (render, options) => { modals.push({ node: render({ onClose() {} }), options }); return String(modals.length); },
            closeModal: key => modals[Number(key) - 1].options.onCloseCallback()
        };
        if (spec === "@webpack/common") return { React: { createElement: jsx }, ConfirmModal: "ConfirmModal" };
        if (spec === "./settings") return { settings: { store: config } };
        if (spec === "./autoAnalyze") return { clearAutoAnalyzeState() {} };
        if (spec.startsWith(".") && ["./utils", "./threatStore", "./urlFilter", "./linkProtection"].includes(spec)) return load(resolve(dirname(path), `${spec}.ts`));
        return {};
    };
    const code = transformSync(readFileSync(path, "utf8"), { loader: path.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsx: "transform", jsxFactory: "React.createElement" }).code;
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename: path })(require, module, module.exports);
    return module.exports;
}
const plugin = load(resolve(root, "index.tsx")).default;
const protection = load(resolve(root, "linkProtection.ts"));
const threats = load(resolve(root, "threatStore.ts"));
const utils = load(resolve(root, "utils.ts"));
const filters = load(resolve(root, "urlFilter.ts"));
const tick = () => new Promise(resolve => setImmediate(resolve));
function click(href, type = "click", button = 0) {
    const event = { target: new Anchor(href), type, button, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    listeners.get(type)?.(event);
    return event;
}
await plugin.start();
await tick();
assert.equal(listeners.size, 2);
assert.equal(requests.length, 1);
assert.equal(requests[0].options.credentials, "omit");
assert.equal(utils.extractDomain("https://WWW.BAD.EXAMPLE.:443/a"), "bad.example");
assert.equal(utils.extractDomain("https://BÜCHER.example"), "xn--bcher-kva.example");
assert.equal(utils.extractDomain("not a host"), "");
for (const href of ["https://notbad.example", "https://bad.example.safe.example", "https://safe.example/bad.example", "https://bad.example@safe.example", "https://a.com"]) {
    assert.equal(click(href).prevented, false, href);
}
for (const href of ["https://WWW.BAD.EXAMPLE./a", "https://child.bad.example", "https://sub.listed.example", "https://BÜCHER.example"]) {
    const event = click(href);
    assert.ok(event.prevented && event.stopped);
    assert.equal(opened.length, 0, "no navigation before confirmation");
    const modal = modals.at(-1);
    assert.equal(modal.node.props.confirmText, "Open Anyway");
    modal.node.props.onCancel();
    await tick();
    assert.equal(opened.length, 0);
}
click("https://bad.example/confirmed");
const confirm = modals.at(-1);
const modalCount = modals.length;
click("https://bad.example/confirmed");
assert.equal(modals.length, modalCount, "duplicate clicks cannot stack or bypass");
assert.equal(opened.length, 0);
confirm.node.props.onConfirm();
confirm.options.onCloseCallback();
await tick();
assert.deepEqual(opened, ["https://bad.example/confirmed"]);
click("https://bad.example/closed", "auxclick", 1);
modals.at(-1).options.onCloseCallback();
await tick();
assert.equal(opened.length, 1);
threats.flagDomain("WWW.FLAGGED.EXAMPLE.", "suspicious", "fixture");
assert.ok(protection.getLinkThreat("https://a.flagged.example"));
assert.equal(protection.getLinkThreat("https://notflagged.example"), null);
await filters.setCustomBlocklist(["Blocked.Example."]);
assert.ok(click("https://child.blocked.example").prevented);
modals.at(-1).node.props.onCancel();
click("https://bad.example/stopped");
const stopped = modals.at(-1);
plugin.stop();
stopped.node.props.onConfirm();
await tick();
assert.equal(opened.length, 1);
assert.equal(listeners.size, 0);
assert.equal(requests[0].options.signal.aborted, true);
assert.equal(protection.getLinkThreat("https://bad.example"), null);
assert.equal(threats.getThreat("https://flagged.example"), null);
online = false;
await plugin.start();
await tick();
assert.ok(click("https://bad.example/from-cache").prevented);
plugin.flux.LOGOUT.call(plugin);
await tick();
assert.equal(listeners.size, 0);
assert.equal(opened.length, 1);
assert.equal(requests.length, 2, "clicks must not send analysis requests");
console.log("PASS VAnalyzer real-source click/auxclick blocking, confirm/cancel/close, cache, domain boundaries and stop/logout cleanup; 0 pre-confirm navigations or click requests");
