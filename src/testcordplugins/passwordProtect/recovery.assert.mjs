/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { transformSync } = require("esbuild");
let stored = {};
let failRead = false;
let failWrite = false;
let selected = "a";
const timers = new Map();
const events = new Map();
let nextTimer = 0;
const config = { idleSeconds: 5, idleChannels: { a: true } };
const context = vm.createContext({
    console, crypto: webcrypto, TextEncoder, URL, setTimeout: fn => { const id = ++nextTimer; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id),
    document: { addEventListener: (name, fn) => events.set(name, fn), removeEventListener: (name, fn) => { if (events.get(name) === fn) events.delete(name); } }
});
const cache = new Map();
const common = {
    SelectedChannelStore: { getChannelId: () => selected },
    React: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    Text: "Text", Button: Object.assign(() => {}, { Looks: { LINK: "link" } })
};
const mocks = {
    "@api/DataStore": { get: async () => { if (failRead) throw Error("fixture read failure"); return structuredClone(stored); }, set: async (_key, value) => { if (failWrite) throw Error("fixture write failure"); stored = structuredClone(value); } },
    "@webpack/common": common,
    "@webpack": { findCssClassesLazy: () => ({ chatContent: "fixture-chat" }) },
    "@components/ErrorBoundary": { default: "ErrorBoundary" }
};
function load(file) {
    if (cache.has(file)) return cache.get(file);
    const exports = {};
    cache.set(file, exports);
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const code = transformSync(source, { loader: file.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "React.createElement" }).code;
    const localRequire = id => {
        if (id === "./accessModal") return { openAccessModal() {} };
        if (id.endsWith(".css")) return {};
        if (id === "./settings" || id === "../settings") return { settings: { store: config }, isIdleLockEnabled: id => config.idleChannels[id] === true };
        if (mocks[id]) return mocks[id];
        if (id.startsWith(".")) {
            const url = new URL(id + ".ts", new URL(file, import.meta.url));
            return load(url.href);
        }
        throw Error(`Unexpected host import ${id}`);
    };
    const module = { exports };
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context)(localRequire, module, exports);
    cache.set(file, module.exports);
    return module.exports;
}
const data = load("./data.ts");
failRead = true;
await data.initData();
assert.equal(data.isLocked("a"), true);
assert.match(data.getLoadError(), /Nothing|No passwords/);
await assert.rejects(data.setPassword("a", "secret"));
assert.deepEqual(stored, {});
failRead = false;
await data.initData();
data.selectChannel("a", true);
await data.setPassword("a", "secret");
assert.match(stored.a, /^pbkdf2\$/);
assert.equal(JSON.stringify(stored).includes("secret"), false);
assert.equal(await data.unlockChannel("a", "wrong"), false);
assert.equal(data.isLocked("a"), true);
assert.equal(await data.unlockChannel("a", "secret"), true);
assert.equal(data.isLocked("a"), false);
data.selectChannel("b", true);
assert.equal(data.isLocked("a"), true);
data.selectChannel("a", true);
assert.equal(await data.unlockChannel("a", "secret"), true);
data.selectChannel("b", false);
assert.equal(data.isLocked("a"), false);
data.lockChannel("a");
assert.equal(data.isLocked("a"), true);
selected = "a";
data.selectChannel("a", true);
await data.unlockChannel("a", "secret");
const idle = load("./idleLock.ts");
idle.startIdleWatcher();
assert.equal(timers.size, 1);
assert.equal(events.size, 5);
events.get("pointermove")();
assert.equal(timers.size, 1);
const fire = [...timers.entries()][0];
timers.delete(fire[0]); fire[1]();
assert.equal(data.isLocked("a"), true);
await data.unlockChannel("a", "secret");
assert.equal(timers.size, 1);
config.idleChannels.a = false;
idle.resetIdleTimer();
assert.equal(timers.size, 0);
config.idleChannels.a = true;
idle.resetIdleTimer();
idle.stopIdleWatcher();
assert.equal(timers.size, 0);
assert.equal(events.size, 0);
failWrite = true;
await assert.rejects(data.removePassword("a", "secret"));
assert.equal(data.isPasswordProtected("a"), true);
failWrite = false;
await assert.rejects(data.removePassword("a", "wrong"));
assert.equal(data.isPasswordProtected("a"), true);
data.clearAccess();
assert.equal(data.isLocked("a"), true);
const { sha256, verifyPassword } = load("./utils.ts");
assert.equal(await verifyPassword("legacy", await sha256("legacy")), true);
assert.equal(await verifyPassword("x", "unsupported$v9"), false);
assert.equal(await verifyPassword("", await sha256("")), false);
const overlay = load("./components/overlay.tsx");
assert.equal(overlay.lockBackgroundStyle("javascript:alert(1)", 24).backgroundImage, undefined);
assert.equal(overlay.lockBackgroundStyle("https://example.com/a.png", 100).filter, "blur(40px)");
const screen = overlay.LockScreen({ channelId: "a", loading: false, error: "", backgroundImage: "", blur: 24, onUnlock() {}, onRetry() {}, onLeave() {} });
assert.equal(screen.props["aria-label"], "Password protected chat");
assert.match(JSON.stringify(screen), /Unlock Chat/);
assert.match(JSON.stringify(screen), /Leave Chat/);
await data.removePassword("a", "secret");
assert.equal(data.isPasswordProtected("a"), false);
console.log("PasswordProtect real-source checks passed: read/write failure preservation, PBKDF2 + legacy verification, wrong-password denial, leave/manual/idle relock, opt-in reset, stop cleanup, overlay fixture.");
