/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Run: node src/userplugins/PrivateSearchBrowser.desktop/selfcheck.cjs
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
function load(file, mocks, globals = {}) {
    const source = fs.readFileSync(path.join(__dirname, file), "utf8");
    const exports = {};
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    vm.runInNewContext(code, { exports, URL, console, process, setImmediate, ...globals, require: id => {
        assert.ok(Object.hasOwn(mocks, id), `Unmocked import: ${id}`);
        return mocks[id];
    } }, { filename: file });
    return exports;
}
const shared = load("shared.ts", {});
const options = { searchEngine: "qwant", hardenFingerprinting: true, blockTrackers: true, antiPopups: true };
for (const bad of [null, [], {}, { ...options, searchEngine: "__proto__" }, { ...options, searchEngine: "toString" }, { ...options, blockTrackers: "false" }, { ...options, spoofBrowserInfo: true }, { ...options, unpackedExtensionPath: "/tmp/unsafe" }]) assert.equal(shared.parseOptions(bad), null);
for (const bad of ["http://example.com", "file:///secret", "javascript:alert(1)", "data:text/html,hi", "discord://test", "https://user:pw@example.com", "https://exa\nmple.com"]) assert.equal(shared.safeUrl(bad), null);
assert.equal(shared.safeUrl("https://example.com"), "https://example.com/");
assert.equal(shared.blockedHost("https://x.doubleclick.net/"), true);
assert.equal(shared.blockedHost("https://doubleclick.net.evil.test/"), false);
const sessions = [], windows = [], menus = [];
let failNextLoad = false;
class Contents extends EventEmitter {
    constructor() { super(); this.mainFrame = { origin: "https://discord.com" }; this.url = "https://discord.com/channels/@me"; this.navigationHistory = { canGoBack: () => true, canGoForward: () => true, goBack: () => this.back = true, goForward: () => this.forward = true }; }
    isDestroyed() { return !!this.destroyed; }
    isFocused() { return true; }
    getURL() { return this.url; }
    setWindowOpenHandler(fn) { this.windowOpen = fn; }
    setWebRTCIPHandlingPolicy(policy) { this.webrtc = policy; }
    reload() { this.reloaded = true; }
    stop() { this.stopped = true; }
}
class Window extends EventEmitter {
    constructor(config) { super(); this.config = config; this.webContents = new Contents(); windows.push(this); }
    static fromWebContents(contents) { return windows.find(win => win.webContents === contents) ?? null; }
    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    isFocused() { return true; }
    show() { this.shown = true; }
    focus() {}
    setTitle(title) { this.title = title; }
    setMenu(menu) { this.menu = menu; }
    loadURL(url) { this.webContents.url = url; return failNextLoad ? (failNextLoad = false, Promise.reject(Error("mock offline"))) : Promise.resolve(); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.webContents.destroyed = true; this.webContents.emit("destroyed"); this.emit("closed"); }
}
function makeSession(partition, config) {
    const ses = new EventEmitter();
    Object.assign(ses, { partition, config, calls: [], webRequest: {} });
    for (const name of ["setPermissionCheckHandler", "setPermissionRequestHandler", "setDevicePermissionHandler", "setDisplayMediaRequestHandler"]) ses[name] = fn => ses[name + "Fn"] = fn;
    for (const name of ["onBeforeRequest", "onBeforeSendHeaders", "onHeadersReceived"]) ses.webRequest[name] = (...args) => ses.webRequest[name + "Fn"] = args.at(-1);
    for (const name of ["closeAllConnections", "clearStorageData", "clearCache", "clearAuthCache"]) ses[name] = async () => { ses.calls.push(name); };
    sessions.push(ses);
    return ses;
}
const ownerWindow = new Window({});
const event = { sender: ownerWindow.webContents, senderFrame: ownerWindow.webContents.mainFrame };
const native = load("native.ts", {
    "node:crypto": require("node:crypto"), "./shared": shared,
    electron: { BrowserWindow: Window, Menu: { buildFromTemplate: template => { const menu = { template, popup() {} }; menus.push(menu); return menu; } }, session: { fromPartition: makeSession } }
});
const prevent = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    assert.deepEqual(Object.keys(native).sort(), ["close", "openBrowserLeaks", "openSearchEngine"]);
    assert.equal((await native.openSearchEngine({ ...event, senderFrame: { origin: "https://discord.com" } }, options)).success, false);
    event.senderFrame.origin = "https://evil.test";
    assert.equal((await native.openSearchEngine(event, options)).success, false);
    event.senderFrame.origin = "https://discord.com";
    assert.equal((await native.openSearchEngine(event, { ...options, fingerprintMode: "random" })).success, false);
    assert.equal(sessions.length, 0);
    assert.equal((await native.openSearchEngine(event, options)).success, true);
    const win = windows.at(-1), ses = sessions.at(-1), wc = win.webContents;
    assert.equal(wc.url, shared.ENGINES.qwant.url);
    assert.equal(win.shown, true);
    assert.equal(ses.partition.startsWith("persist:"), false);
    assert.equal(ses.config.cache, false);
    for (const key of ["sandbox", "contextIsolation", "webSecurity", "disableDialogs"]) assert.equal(win.config.webPreferences[key], true);
    for (const key of ["nodeIntegration", "nodeIntegrationInWorker", "nodeIntegrationInSubFrames", "webviewTag", "allowRunningInsecureContent"]) assert.equal(win.config.webPreferences[key], false);
    assert.equal(win.config.webPreferences.preload, undefined);
    assert.equal(wc.webrtc, "disable_non_proxied_udp");
    assert.equal(ses.setPermissionCheckHandlerFn(), false);
    assert.equal(ses.setDevicePermissionHandlerFn(), false);
    ses.setPermissionRequestHandlerFn(null, "media", allowed => assert.equal(allowed, false));
    ses.setDisplayMediaRequestHandlerFn({}, value => assert.equal(Object.keys(value).length, 0));
    const download = prevent(); ses.emit("will-download", download); assert.equal(download.prevented, true);
    for (const url of ["file:///secret", "http://unsafe.test", "https://x.doubleclick.net/a"]) ses.webRequest.onBeforeRequestFn({ url }, value => assert.equal(value.cancel, true));
    ses.webRequest.onBeforeRequestFn({ url: "https://new.test/", resourceType: "mainFrame" }, value => assert.equal(value.cancel, undefined));
    ses.webRequest.onBeforeSendHeadersFn({ url: "https://new.test/", requestHeaders: { rEfErEr: "secret", Cookie: "kept", dnt: "0" } }, value => { assert.equal(value.requestHeaders.rEfErEr, undefined); assert.equal(value.requestHeaders.Cookie, "kept"); assert.equal(value.requestHeaders.DNT, "1"); });
    ses.webRequest.onBeforeSendHeadersFn({ url: "https://other.test/", requestHeaders: { COOKIE: "secret" } }, value => assert.equal(value.requestHeaders.COOKIE, undefined));
    ses.webRequest.onHeadersReceivedFn({ url: "https://other.test/", responseHeaders: { "Set-Cookie": ["secret"] } }, value => { assert.equal(value.responseHeaders["Set-Cookie"], undefined); assert.equal(value.responseHeaders["Referrer-Policy"][0], "no-referrer"); });
    const redirect = prevent(); wc.emit("will-redirect", redirect, "file:///secret", false, true); assert.equal(redirect.prevented, true);
    const frame = Object.assign(prevent(), { url: "javascript:alert(1)", isMainFrame: false }); wc.emit("will-frame-navigate", frame); assert.equal(frame.prevented, true);
    const certificate = prevent(); wc.emit("certificate-error", certificate, "https://bad.test", "bad", {}, allowed => assert.equal(allowed, false));
    const login = prevent(); wc.emit("login", login); assert.equal(login.prevented, true);
    assert.equal(wc.windowOpen({ url: "https://accepted.test/" }).action, "deny"); await tick(); assert.notEqual(wc.url, "https://accepted.test/");
    wc.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
    wc.windowOpen({ url: "https://accepted.test/" }); await tick(); assert.equal(wc.url, "https://accepted.test/");
    wc.emit("before-mouse-event", {}, { type: "mouseDown", button: "left" });
    wc.windowOpen({ url: "https://popads.net/" }); await tick(); assert.equal(wc.url, "https://accepted.test/");
    assert.equal((await native.openBrowserLeaks(event, options)).success, true);
    assert.equal(wc.url, shared.BROWSERLEAKS_URL); assert.equal(windows.length, 2);
    const browse = win.menu.template[0].submenu;
    browse.find(item => item.label === "Home").click(); await tick(); assert.equal(wc.url, shared.ENGINES.qwant.url);
    failNextLoad = true; assert.equal((await native.openSearchEngine(event, options)).success, false);
    await native.close(event);
    assert.equal(win.destroyed, true);
    assert.deepEqual(ses.calls.sort(), ["clearAuthCache", "clearCache", "clearStorageData", "closeAllConnections"]);
    assert.equal(event.sender.listenerCount("did-start-navigation"), 0);
    await native.openSearchEngine(event, options);
    assert.notEqual(sessions.at(-1).partition, ses.partition);
    const replacement = windows.at(-1);
    await native.openSearchEngine(event, { ...options, blockTrackers: false });
    assert.equal(replacement.destroyed, true);
    const last = windows.at(-1);
    event.sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    assert.equal(last.destroyed, true);
    assert.equal(event.sender.listenerCount("destroyed"), 0);
    const pending = [];
    const toasts = [];
    const definitions = [];
    const frontend = load("index.tsx", {
        "./shared": shared,
        "@api/HeaderBar": { HeaderBarButton() {} },
        "@api/Settings": { definePluginSettings: definitions => {
            const store = Object.fromEntries(Object.entries(definitions).map(([key, def]) => [key, def.options?.find(option => option.default)?.value ?? def.default]));
            store.hideFromToolbox = false;
            return { store, use: () => store };
        } },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => component } },
        "@utils/types": { __esModule: true, default: def => (definitions.push(def), def), OptionType: { BOOLEAN: 3, SELECT: 4 } },
        "@webpack/common": { showToast: (...args) => toasts.push(args), Toasts: { Type: { FAILURE: "failure" } } }
    }, { VencordNative: { pluginHelpers: { PrivateSearchBrowser: {
        openSearchEngine: opts => { pending.push(opts); return Promise.resolve({ success: false, error: "mock offline" }); },
        openBrowserLeaks: () => Promise.reject(Error("mock IPC")), close: () => { pending.push("close"); return Promise.resolve(); }
    } } } });
    const plugin = frontend.default;
    assert.equal(plugin.name, "PrivateSearchBrowser");
    plugin.start();
    plugin.toolboxActions["Open Private Search"](); await tick();
    assert.equal(pending[0].searchEngine, "qwant");
    assert.equal(toasts.at(-1)[0], "mock offline");
    assert.equal(toasts.at(-1)[1], "failure");
    plugin.toolboxActions["Open BrowserLeaks Test"](); await tick();
    assert.match(toasts.at(-1)[0], /native helper/);
    plugin.stop(); await tick(); assert.equal(pending.at(-1), "close");
    console.log("PASS PrivateSearchBrowser mock/assert: strict IPC/options, HTTPS guards, isolated session, permissions, headers, popup gestures, navigation, reuse, failures, cleanup, renderer actions/toasts.");
})().catch(error => { console.error(error); process.exitCode = 1; });
