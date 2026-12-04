/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Offline contract checks. No Electron process or network is started.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const root = path.resolve(__dirname, "..");
function load(relative, modules, globals = {}) {
    const file = path.join(root, relative);
    const source = ts.transpileModule(readFileSync(file, "utf8"), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(source, { module, exports: module.exports, require(name) {
        assert.ok(Object.hasOwn(modules, name), `unexpected import ${name} from ${relative}`);
        return modules[name];
    }, console, URL, Buffer, ...globals }, { filename: file });
    return module.exports;
}
const utils = { __esModule: true, default: x => x, OptionType: {} };
function settings(def) {
    const store = Object.fromEntries(Object.entries(def).map(([k, v]) => [k, v.default]));
    return { def, store };
}
function timers() {
    let next = 0;
    const jobs = new Map();
    return { jobs, setTimeout(fn, ms) { jobs.set(++next, { fn, ms }); return next; }, clearTimeout(id) { jobs.delete(id); }, setInterval(fn, ms) { jobs.set(++next, { fn, ms }); return next; }, clearInterval(id) { jobs.delete(id); } };
}

test("staging label restores once, respects external changes and repeated start", () => {
    const window = { GLOBAL_ENV: { RELEASE_CHANNEL: "canary" } };
    const plugin = load("StagingBuild/index.tsx", { "@api/Settings": { definePluginSettings: settings }, "@components/Paragraph": {}, "@utils/constants": { Devs: {} }, "@utils/types": utils }, { window }).default;
    plugin.start(); plugin.start();
    assert.equal(window.GLOBAL_ENV.RELEASE_CHANNEL, "staging");
    plugin.stop(); assert.equal(window.GLOBAL_ENV.RELEASE_CHANNEL, "canary");
    plugin.start(); window.GLOBAL_ENV.RELEASE_CHANNEL = "ptb"; plugin.stop();
    assert.equal(window.GLOBAL_ENV.RELEASE_CHANNEL, "ptb");
});

test("taskbar renderer has no process dependency and ignores a cold-start result after stop", async () => {
    let resolveStart;
    let updates = 0;
    const listeners = new Set();
    const Native = { start: () => new Promise(resolve => { resolveStart = resolve; }), stop: async () => {}, update: async () => {} };
    const plugin = load("TaskbarStatus/index.tsx", {
        "@api/UserSettings": { getUserSettingLazy: () => ({ getSetting: () => "online", updateSetting: async () => { updates++; } }) },
        "@utils/constants": { IS_WINDOWS: true }, "@utils/types": utils,
        "@webpack/common": { UserSettingsProtoStore: { addChangeListener: fn => listeners.add(fn), removeChangeListener: fn => listeners.delete(fn) } }
    }, { IS_DISCORD_DESKTOP: true, VencordNative: { pluginHelpers: { TaskbarStatus: Native } } }).default;
    const started = plugin.start();
    plugin.stop(); resolveStart("idle"); await started;
    assert.equal(updates, 0); assert.equal(listeners.size, 0);
});

test("taskbar native validates owner/status and restores original toolbar", () => {
    const clock = timers();
    class Window extends EventEmitter {
        static fromWebContents(sender) { return sender.owner; }
        constructor() {
            super(); this.calls = [];
            this.webContents = { owner: this, mainFrame: { origin: "https://discord.com" }, isDestroyed: () => false, executeJavaScript: async () => {} };
        }
        isDestroyed() { return false; }
        setThumbarButtons(buttons) { this.calls.push(buttons); return true; }
    }
    const app = new EventEmitter(); let tasks = [];
    app.getPath = () => "/fixture"; app.setUserTasks = items => { tasks = items; };
    const merge = load("TaskbarStatus/merge.ts", {});
    const native = load("TaskbarStatus/native.ts", {
        electron: { app, BrowserWindow: Window }, fs: { existsSync: () => false, mkdirSync() {}, writeFileSync() {} }, path,
        "./icons": { statusIco: () => Buffer.alloc(0), thumbIcon: () => ({}) }, "./merge": merge
    }, { process: { platform: "win32", argv: ["fixture", "--taskbar-status=idle"], execPath: "/fixture/discord.exe" }, ...clock });
    const win = new Window(), other = new Window();
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    const outsider = { sender: other.webContents, senderFrame: other.webContents.mainFrame };
    const original = Window.prototype.setThumbarButtons;
    assert.equal(native.start({ ...event, senderFrame: { origin: "https://evil.example" } }, "online"), null);
    assert.equal(native.start(event, "not-a-status"), null);
    assert.equal(native.start(event, "online"), "idle");
    assert.equal(tasks.length, 4);
    assert.notEqual(Window.prototype.setThumbarButtons, original);
    win.setThumbarButtons(["mute", "deafen"]);
    native.stop(outsider); assert.notEqual(Window.prototype.setThumbarButtons, original);
    const before = win.calls.length; native.update(event, "invalid"); assert.equal(win.calls.length, before);
    native.stop(event); assert.equal(Window.prototype.setThumbarButtons, original);
    assert.equal(win.calls.at(-1).join(","), "mute,deafen"); assert.equal(tasks.length, 0);
});

test("WakaTime native uses fixed HTTPS destination, validates input, and aborts without leaking a key", async () => {
    const clock = timers(); let called = 0; let pending;
    const sender = { id: 1, mainFrame: { origin: "https://discord.com" }, isDestroyed: () => false };
    const event = { sender, senderFrame: sender.mainFrame };
    const native = load("Wakatime/native.ts", {}, { AbortController, ...clock, fetch: async (url, options) => {
        called++; assert.equal(url, "https://api.wakatime.com/api/v1/users/current/heartbeats");
        assert.equal(options.redirect, "error"); assert.equal(options.headers["X-Machine-Name"], "fixture");
        assert.equal(JSON.parse(options.body).entity, "Discord");
        assert.match(options.headers.Authorization, /^Basic /);
        return new Promise((_, reject) => { pending = options.signal; options.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
    } });
    await assert.rejects(native.heartbeat(event, "invalid", "fixture", "test"), /Invalid/);
    await assert.rejects(native.heartbeat(event, "waka_fixture", "bad\nheader", "test"), /line breaks/);
    await assert.rejects(native.heartbeat({ sender, senderFrame: { origin: "https://evil.example" } }, "waka_fixture", "fixture", "test"), /main frame/);
    assert.equal(called, 0);
    const request = native.heartbeat(event, "waka_fixture", "fixture", "test");
    native.cancel(event); assert.equal(pending.aborted, true); await assert.rejects(request, /aborted/);
    assert.equal(clock.jobs.size, 0);
});

test("WakaTime is separately opt-in, serializes requests, handles failures and cancels on stop", async () => {
    const clock = timers(); let calls = 0, cancels = 0, settle;
    const Native = { heartbeat: () => { calls++; return new Promise(resolve => { settle = resolve; }); }, cancel: async () => { cancels++; } };
    const plugin = load("Wakatime/index.tsx", { "@api/Settings": { definePluginSettings: settings }, "@utils/types": utils }, { IS_DISCORD_DESKTOP: true, VencordNative: { pluginHelpers: { Wakatime: Native } }, ...clock }).default;
    plugin.start(); await plugin.sendHeartbeat(); assert.equal(calls, 0);
    plugin.settings.store.sendHeartbeats = true; plugin.settings.store.apiKey = "waka_fixture";
    const first = plugin.sendHeartbeat(); await plugin.sendHeartbeat(); assert.equal(calls, 1);
    settle(); await first; plugin.stop(); assert.equal(cancels, 1); assert.equal(clock.jobs.size, 0);
});

test("WPM typing survives idle without recounting drafts and matches only the sent own-channel content", () => {
    const clock = timers(); let now = 0;
    const events = new Map(), menus = new Map(); let badge;
    const area = { style: { position: "" }, contains: () => false, appendChild: el => { badge = el; } };
    const editor = { textContent: "", getAttribute: key => key === "data-slate-editor" ? "true" : null, closest: () => area };
    const plugin = load("WPMTracker/index.tsx", {
        "@api/ContextMenu": { addContextMenuPatch: (name, fn) => menus.set(name, fn), removeContextMenuPatch: name => menus.delete(name) },
        "@utils/types": utils, "@webpack/common": { FluxDispatcher: { subscribe: (name, fn) => events.set(name, fn), unsubscribe: name => events.delete(name) }, Menu: { MenuItem: "item" }, UserStore: { getCurrentUser: () => ({ id: "self" }) }, SelectedChannelStore: { getChannelId: () => "channel" } }
    }, {
        Date: { now: () => now }, ...clock, React: { createElement: (tag, props) => ({ tag, props }) },
        getComputedStyle: () => ({ position: "static" }),
        document: { addEventListener: (name, fn) => events.set(name, fn), removeEventListener: name => events.delete(name), createElement: () => ({ style: {}, remove() {} }) }
    }).default;
    plugin.start();
    const type = text => { editor.textContent = text; events.get("input")({ target: editor, inputType: "insertText", data: text.at(-1) }); };
    type("a"); now = 1000; type("ab"); assert.equal(badge.textContent, "24 WPM");
    const idle = [...clock.jobs.values()].find(job => job.ms === 3000); idle.fn();
    now = 5000; type("abc"); assert.equal(badge.style.display, "none", "one character after idle cannot recount old draft");
    now = 6000; type("abcd"); assert.equal(badge.textContent, "24 WPM");
    events.get("keydown")({ target: editor, key: "Enter", shiftKey: false, isComposing: false });
    events.get("MESSAGE_CREATE")({ message: { id: "other", channel_id: "other", content: "abcd", author: { id: "self" } } });
    events.get("MESSAGE_CREATE")({ message: { id: "right", channel_id: "channel", content: "abcd", author: { id: "self" } } });
    const children = []; menus.get("message")(children, { message: { id: "right", author: { id: "self" } } });
    assert.equal(children[0].props.label, "Typing Speed: 24 WPM");
    plugin.flux.LOGOUT(); const cleared = []; menus.get("message")(cleared, { message: { id: "right", author: { id: "self" } } }); assert.equal(cleared.length, 0);
    plugin.stop(); assert.equal(events.size, 0); assert.equal(menus.size, 0); assert.equal(area.style.position, "");
});
