// Run from the repo root: node src/userplugins/PrettyNotifications.desktop/mock-check.cjs
// Executes the actual port in a VM; no Electron, network, account, or real DATA_DIR access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const ts = require("typescript");
const root = __dirname;
function load(file, mocks = {}, globals = {}) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    const code = ts.transpileModule(source, { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React
    }, fileName: file }).outputText;
    const exports = {};
    const context = { exports, URL, console, setTimeout, clearTimeout, process, ...globals };
    context.require = name => {
        if (name in mocks) return mocks[name];
        if (name.startsWith("./")) return load(name.slice(2) + ".ts", mocks, globals);
        throw Error("Unmocked import: " + name);
    };
    vm.runInNewContext(code, context, { filename: file });
    return exports;
}
const page = load("toastPage.ts");
const shared = load("shared.ts");
assert.equal(shared.safeImage("https://evil.example/a.png"), undefined);
assert.equal(shared.safeImage("file:///secret"), undefined);
assert.equal(shared.safeImage("https://cdn.discordapp.com/a.png"), "https://cdn.discordapp.com/a.png");
new vm.Script(page.TOAST_PRELOAD);
new vm.Script(page.TOAST_HTML.match(/<script>([\s\S]*)<\/script>/)[1]);
const app = new EventEmitter(), ipcMain = new EventEmitter(), windows = [], writes = [];
const timers = new Map(); let timerId = 0; let failNextLoad = false;
class Contents extends EventEmitter {
    constructor() { super(); this.mainFrame = { url: "https://discord.com/channels/@me" }; this.sent = []; }
    isDestroyed() { return false; }
    getURL() { return this.mainFrame.url; }
    send(...args) { this.sent.push(args); }
    focus() {}
    setWindowOpenHandler(fn) { this.openHandler = fn; }
}
class Window extends EventEmitter {
    constructor(options) { super(); this.options = options; this.webContents = new Contents(); windows.push(this); }
    static fromWebContents(contents) { return contents === owner ? main : null; }
    isDestroyed() { return !!this.destroyed; }
    isVisible() { return !!this.visible; }
    isMinimized() { return false; }
    getBounds() { return { x: 0, y: 0, width: 1000, height: 800 }; }
    setBounds(bounds) { this.bounds = bounds; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(ignore) { this.ignoring = ignore; }
    setFocusable(active) { this.focusable = active; }
    focus() {}
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    destroy() { this.destroyed = true; this.emit("closed"); }
    loadURL(url) {
        this.url = url;
        if (failNextLoad) { failNextLoad = false; return Promise.reject(new Error("mock load failure")); }
        return Promise.resolve();
    }
}
const owner = new Contents(), main = new Window({}); windows.length = 0;
const event = { sender: owner, senderFrame: owner.mainFrame };
const area = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
const native = load("native.ts", {
    "@main/utils/constants": { DATA_DIR: "/mock/TestCord/dev" },
    electron: { app, ipcMain, BrowserWindow: Window, screen: {
        getDisplayMatching: () => area, getPrimaryDisplay: () => area,
        getDisplayNearestPoint: () => area, getCursorScreenPoint: () => ({ x: 0, y: 0 })
    } },
    fs: { mkdirSync() {}, writeFileSync: (...args) => writes.push(args) }, path
}, { setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout: id => timers.delete(id) });
const labels = Object.fromEntries(["open", "close", "reply", "placeholder", "send", "sending", "sent", "failed"].map(x => [x, x]));
const toast = { id: "m1", title: "Sender", body: "Hello", labels, duration: 6000, canReply: true };
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    assert.equal(native.start(event), true);
    assert.equal(writes[0][0], "/mock/TestCord/dev/PrettyNotifications/toast-preload.js");
    assert.equal(writes[0][1], page.TOAST_PRELOAD);
    assert.equal(app.listenerCount("before-quit"), 1);
    assert.equal(await native.show({ ...event, sender: new Contents() }, toast, {}), false);
    const shown = native.show(event, toast, { maxVisible: 999, corner: "top-left" });
    const w = windows[0], fromToast = { sender: w.webContents, senderFrame: w.webContents.mainFrame };
    assert.equal(w.options.alwaysOnTop, true);
    assert.equal(w.options.focusable, false);
    assert.equal(w.options.webPreferences.sandbox, true);
    assert.equal(w.options.webPreferences.nodeIntegration, false);
    assert.equal(w.options.webPreferences.partition.startsWith("persist:"), false);
    ipcMain.emit(page.MSG_CHANNEL, event, { type: "ready" });
    assert.equal(w.webContents.sent.length, 0, "reject another sender");
    assert.equal(await Promise.race([shown, new Promise(r => setTimeout(() => r("timeout"), 50))]), "timeout", "waits for the toast page");
    ipcMain.emit(page.MSG_CHANNEL, fromToast, { type: "ready" });
    assert.equal(await shown, true);
    assert.equal(w.webContents.sent[0][1].maxVisible, 6);
    assert.equal(w.bounds.x, 0);
    const pending = native.nextAction(event);
    ipcMain.emit(page.MSG_CHANNEL, fromToast, { type: "action", action: { kind: "reply", id: "m1", text: "a".repeat(5000) } });
    assert.equal((await pending).text.length, 4000);
    ipcMain.emit(page.MSG_CHANNEL, fromToast, { type: "typing", active: true });
    assert.equal(w.focusable, true);
    ipcMain.emit(page.MSG_CHANNEL, fromToast, { type: "empty" });
    assert.equal(w.visible, false);
    assert([...timers.values()].some(t => t.ms === 60000));
    const cancelled = native.nextAction(event);
    native.stop(event);
    assert.equal(await cancelled, null);
    assert.equal(w.destroyed, true);
    assert.equal(app.listenerCount("before-quit"), 0);
    assert.equal(ipcMain.listenerCount(page.MSG_CHANNEL), 0);
    assert.equal(native.start(event), true);
    owner.emit("did-start-navigation", {}, "https://discord.com", false, true);
    assert.equal(app.listenerCount("before-quit"), 0);

    // Closing before the page's ready IPC must settle show(false) and clear its timer.
    assert.equal(native.start(event), true);
    const closedBeforeReady = native.show(event, toast, {});
    const closedWindow = windows.at(-1);
    assert([...timers.values()].some(t => t.ms === 8000));
    closedWindow.destroy();
    assert.equal(await closedBeforeReady, false);
    assert.equal([...timers.values()].some(t => t.ms === 8000), false);

    // A failed data URL load also destroys the window and settles show(false).
    failNextLoad = true;
    const loadFailed = native.show(event, toast, {});
    const failedWindow = windows.at(-1);
    assert.equal(await loadFailed, false);
    assert.equal(failedWindow.destroyed, true);
    assert.equal([...timers.values()].some(t => t.ms === 8000), false);
    native.stop(event);

    // A harmony getter is patched by the real replacement, not a writable-export-only mock.
    let notificationModule, fallbackCalls = [], nativeCalls = [], actionResolve;
    const sentReplies = [], replyResults = [], navigations = [];
    const original = (...args) => { fallbackCalls.push(args); return Promise.resolve("discord"); };
    const helpers = {
        start: async () => true, stop: async () => { actionResolve?.(null); },
        show: async (...args) => { nativeCalls.push(args); return true; }, dismiss: async () => {},
        nextAction: () => new Promise(resolve => actionResolve = resolve), replyResult: async (...args) => replyResults.push(args),
        clear: async () => {}, cancelWait: async () => {}
    };
    const stores = {
        ChannelStore: { getChannel: () => ({ id: "c1", type: 1 }) },
        UserStore: { getUser: () => ({ id: "u1", username: "Sender" }) },
        LocaleStore: { locale: "en-US" }
    };
    const common = { Button: {}, React: {} };
    const wp = { filters: { byProps: (...props) => ({ props }), byCode: () => ({ code: true }) },
        find: filter => {
            if (filter.code) return destination => navigations.push(destination);
            if (filter.props?.includes("showNotification")) return notificationModule;
            if (filter.props?.includes("sendMessage")) return { sendMessage: async (...args) => sentReplies.push(args) };
            if (filter.props?.includes("parse")) return { parse: (_channel, content) => ({ content, tts: false }) };
            return { shouldDisplayNotifications: () => true };
        },
        findStore: name => stores[name] };
    const plugin = load("index.tsx", {
        "@api/Settings": { definePluginSettings: def => ({ def, store: Object.fromEntries(Object.entries(def).map(([k, v]) => [k, v.default ?? v.options?.find(x => x.default)?.value])) }) },
        "@utils/Logger": { Logger: class { error() {} } },
        "@utils/types": { __esModule: true, default: p => p, OptionType: { SELECT: 1, NUMBER: 2, BOOLEAN: 3 } },
        "@webpack": wp, "@webpack/common": common
    }, { VencordNative: { pluginHelpers: { "Pretty Notifications": helpers } }, navigator: { language: "en-US" },
        document: { documentElement: { classList: { contains: () => false } } } }).default;
    assert.equal(plugin.name, "Pretty Notifications");
    const replacement = plugin.patches[0].replacement;
    const match = new RegExp(replacement.match.source.replace(/\\i/g, "(?:[A-Za-z_$][\\w$]*)"));
    const factory = '({showNotification:()=>notify,playNotificationSound:()=>sound,requestPermission:()=>permission})';
    const patched = factory.replace(match, replacement.replace.replaceAll("$self", "plugin"));
    assert.notEqual(factory, patched, "real export hook matches harmony module");
    const getters = vm.runInNewContext(patched, { plugin, notify: original, sound: () => {}, permission: () => {} });
    notificationModule = {};
    for (const [key, get] of Object.entries(getters)) Object.defineProperty(notificationModule, key, { get });
    plugin.start(); await tick();
    const tracking = { notif_type: "MESSAGE_CREATE", channel_id: "c1", message_id: "m1", notif_user_id: "u1" };
    const result = await notificationModule.showNotification("https://cdn.discordapp.com/a", "Sender", "Body", tracking, {});
    await tick();
    assert.equal(nativeCalls.length, 1);
    assert.equal(nativeCalls[0][0].canReply, true);
    assert.equal(fallbackCalls.length, 0);
    const replyId = nativeCalls[0][0].id;
    actionResolve({ kind: "reply", id: replyId, text: "Reply from mock" }); await tick();
    assert.equal(sentReplies[0][0], "c1");
    assert.equal(sentReplies[0][1].content, "Reply from mock");
    assert.equal(sentReplies[0][3].messageReference.message_id, "m1");
    assert.equal(replyResults[0][1], true);
    await notificationModule.showNotification("", "Sender", "Another", tracking, {}); await tick();
    actionResolve({ kind: "click", id: nativeCalls[1][0].id }); await tick();
    assert.equal(navigations[0], "/channels/@me/c1/m1");
    await notificationModule.showNotification("", "Call", "", {}, { actions: [{ id: "answer" }] });
    assert.equal(fallbackCalls.length, 1, "button notifications fall back");
    result.notification.close();
    helpers.show = async () => false;
    await notificationModule.showNotification("", "Sender", "Body", tracking, {}); await tick();
    assert.equal(fallbackCalls.length, 2, "failed native window falls back");
    plugin.stop(); await tick();
    await notificationModule.showNotification("", "Disabled", "", {}, {});
    assert.equal(fallbackCalls.length, 3, "disabled source wrapper is pass-through");
    console.log("PASS Pretty Notifications: actual renderer harmony export hook, native window/IPC, payload validation, fallback, lifecycle cleanup, preload and toast script syntax (mock/VM only)");
})().catch(error => { console.error(error); process.exitCode = 1; });
