/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const path = require("node:path");
const assert = require("node:assert/strict");
const ts = require("typescript");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../../../..");
const aliases = {
    "@webpack": path.join(root, "src/webpack/webpack.ts"),
    "@utils/dependencies": path.join(root, "src/utils/dependencies/index.ts")
};
function transform(source, file) {
    const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: "VencordCreateElement" }, fileName: file });
    return output.outputText.replace(/\.\/([\w-]+)\.css\?managed/g, "./$1.css");
}

const calls = [];
const pages = new Map();
const session = {
    setPermissionCheckHandler: fn => calls.push(["permission-check", fn()]),
    setPermissionRequestHandler: handler => handler(null, "camera", allowed => { assert.equal(allowed, false); calls.push(["permission-request", allowed]); }),
    setDevicePermissionHandler: fn => calls.push(["device", fn()]),
    getUserAgent: () => "Mozilla/5.0 Electron/40.0 discord/1.0",
    setUserAgent() {}, clearStorageData: async () => {}, clearCache: async () => {},
    on() {}, fromPartition(key) { assert.match(key, /^testcord-side-browser-/); return this; }
};
class WebContentsView {
    constructor({ webPreferences }) {
        this.session = webPreferences.session; this.events = new Map(); this.url = ""; this.visible = false;
        this.webContents = {
            session: this.session, navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
            getURL: () => this.url, getTitle: () => "Test", isLoadingMainFrame: () => false, isDestroyed: () => false,
            isFocused: () => this.visible, close() {}, focus() {}, reload() {}, stop() {}, setWindowOpenHandler: fn => this.windowOpen = fn,
            events: this.events,
            on: (name, fn) => this.events.set(name, fn), removeListener() {}, loadURL: async url => { this.url = url; },
            capturePage: async () => ({ isEmpty: () => true, toJPEG: () => Buffer.alloc(0) })
        };
    }
    setVisible(v) { this.visible = v; }
    setBounds(bounds) { this.bounds = bounds; }
    setBackgroundColor() {}
}
class BrowserWindow {
    static fromWebContents(contents) { return contents.window ?? null; }
    constructor(id = 1) {
        this.id = id; this.children = []; this.events = new Map(); this.visible = true;
        this.webContents = { id, window: this, mainFrame: null, isDestroyed: () => false, on() {}, removeListener() {}, getZoomFactor: () => 1, focus() {} };
        this.webContents.mainFrame = { origin: "https://discord.com", parent: null };
        this.contentView = { addChildView: v => this.children.push(v), removeChildView: v => this.children.splice(this.children.indexOf(v), 1) };
    }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    isFocused() { return true; }
    getContentBounds() { return { width: 1200, height: 800 }; }
    on(name, fn) { this.events.set(name, fn); }
    removeListener() {}
}
BrowserWindow.getAllWindows = () => [];
const external = [];
const electron = {
    BrowserWindow, WebContentsView, clipboard: { writeText() {} }, Menu: { buildFromTemplate: items => ({ popup() {}, items }) },
    session, shell: { openExternal: async url => { external.push(url); } }
};
const modules = {
    electron,
    crypto: require("node:crypto"),
    "./links": require(path.join(__dirname, "links.ts"))
};
function loadNative() {
    const source = require("node:fs").readFileSync(path.join(__dirname, "native.ts"), "utf8");
    const module = { exports: {} };
    vm.runInNewContext(transform(source, path.join(__dirname, "native.ts")), {
        exports: module.exports,
        module,
        require: name => Object.hasOwn(modules, name) ? modules[name] : require(name),
        URL, Buffer, console, process, setImmediate, setTimeout, clearTimeout, setInterval, clearInterval
    }, { filename: path.join(__dirname, "native.ts") });
    return module.exports;
}
const native = loadNative();
const event = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });

async function main() {
    const win = new BrowserWindow(1);
    const other = new BrowserWindow(2);
    assert.equal(native.open(event(win), 101, "https://example.com/start"), true);
    await new Promise(resolve => setImmediate(resolve));
    const view = win.children[0];
    assert.ok(view);
    await native.sync(event(win), 101, { x: 600, y: 40, width: 500, height: 700, viewportWidth: 1200 }, true);
    assert.equal(view.visible, false, "page stays hidden before main-frame load is complete");
    view.webContents.events.get("did-finish-load")();
    const state = await native.sync(event(win), 101, { x: 600, y: 40, width: 500, height: 700, viewportWidth: 1200 }, true);
    assert.equal(view.visible, true);
    assert.equal(state.loaded, true);
    assert.equal(view.bounds.width, 500);
    assert.equal(native.open(event(win), 101, "https://example.org/next"), true);
    assert.equal(native.open(event(win), 202, "https://example.net/other"), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(win.children.length, 1);
    assert.equal(other.children.length, 0, "no native view attaches to another window");

    const badEvent = { ...event(win), senderFrame: { origin: "https://evil.example", parent: null } };
    assert.equal(native.open(badEvent, 303, "https://example.com"), false);
    assert.equal(await native.openExternal(event(win), 202, "javascript:alert(1)"), false);
    await native.go(event(win), 202, "forward");
    await native.close(event(win), 202);
    assert.equal(win.children.length, 0);
    assert.equal(await native.sync(event(win), 202, {}, true), null);
    console.log("Side Browser native IPC simulation: PASS (isolation, ownership, navigation, close)");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
