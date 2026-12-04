/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { transformSync } = require("esbuild");
const saved = new Map();
const timers = new Map();
let timerId = 0;
const load = (relative, mocks = {}, globals = {}) => {
    const file = fileURLToPath(new URL(relative, import.meta.url));
    const module = { exports: {} };
    const source = transformSync(readFileSync(file, "utf8"), { loader: file.endsWith("tsx") ? "tsx" : "ts", format: "cjs", target: "es2022" }).code;
    vm.runInNewContext(source, {
        module, exports: module.exports,
        require(id) {
            if (id in mocks) return mocks[id];
            if (id === "@api/DataStore") return { get: async key => structuredClone(saved.get(key)), set: async (key, value) => { saved.set(key, structuredClone(value)); } };
            if (id === "@utils/Logger") return { Logger: class { error() {} } };
            throw new Error(`Missing fixture import ${id} in ${relative}`);
        },
        structuredClone, console, Date,
        setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
        clearTimeout(id) { timers.delete(id); },
        ...globals
    }, { filename: file });
    return module.exports;
};
const store = load("./store.ts");
await store.bindAccount("100", 5);
store.saveWatchTargets(["200"]);
await store.setUserPolicy("200", { log: true, notify: false });
store.saveProfileBaseline("200", "profile", { bio: "first" }, []);
store.observePresence("200", "offline", 1000);
assert.equal(store.observePresence("200", "online", 6000).offlineDurationMs, 5000);
store.observePresence("200", "idle", 8000);
assert.equal(store.observePresence("200", "offline", 10000).onlineDurationMs, 4000);
store.addVoiceDuration("200", 4000);
store.finishPresence(11000);
assert.deepEqual(JSON.parse(JSON.stringify(store.getObservedDurations("200"))), { offline: 6000, online: 2000, idle: 2000, voice: 4000 });
for (let i = 0; i < 8; i++) await store.recordEvent({ id: String(i), userId: "200", timestamp: i, type: "status" }, 5);
assert.equal(store.getEvents().length, 5);
await store.flushEvents();
await store.bindAccount("101", 5);
assert.equal(store.getEvents().length, 0);
assert.equal(store.getWatchTargets().length, 0);
assert.equal(store.getProfileBaseline("200", "profile"), undefined);
await store.bindAccount("100", 5);
assert.equal(store.getEvents().length, 5);
assert.equal(store.getWatchTargets()[0], "200");
assert.equal(store.getUserPolicy("200").notify, false);
assert.equal(store.getProfileBaseline("200", "profile").bio, "first");
await store.clearEvents("200");
assert.equal(store.getEvents().length, 0);
assert.equal(store.getUserHistory("200"), undefined);
await store.bindAccount();
assert.equal(store.isReady(), false);
assert.equal(store.getEvents().length, 0);
await store.bindAccount("102", 20);
store.saveWatchTargets(["200", "201"]);
await store.setUserPolicy("200", { log: true, categories: { typing: false, status: true }, notifyCategories: { status: true, messages: false }, maxEvents: 2, pinned: true, cleanupOnRemove: true, quiet: { start: 1380, end: 420 } });
assert.equal(store.loggingEnabled("200", "typing", true), false);
assert.equal(store.loggingEnabled("200", "status", false), true);
assert.equal(store.notificationEnabled("200", "message", true), false);
assert.equal(store.notificationEnabled("200", "status", false, undefined, new Date(2026, 0, 1, 23, 30)), false);
assert.equal(store.notificationEnabled("200", "status", false, undefined, new Date(2026, 0, 2, 6, 59)), false);
assert.equal(store.notificationEnabled("200", "status", false, undefined, new Date(2026, 0, 2, 7, 0)), true);
assert.equal(store.inQuietHours({ start: 600, end: 600 }, new Date(2026, 0, 1, 10)), false);
assert.equal(store.parseQuietTime("24:00"), undefined);
assert.equal(store.parseQuietTime("23:59"), 1439);
await assert.rejects(store.setUserPolicy("200", { maxEvents: -1 }));
await assert.rejects(store.setUserPolicy("200", { quiet: { start: NaN, end: 300 } }));
for (let i = 0; i < 5; i++) {
    await store.recordEvent({ id: `a${i}`, userId: "200", timestamp: i, type: "status" }, 20);
    await store.recordEvent({ id: `b${i}`, userId: "201", timestamp: i, type: "status" }, 20);
}
assert.equal(store.getEvents().filter(row => row.userId === "200").length, 2);
assert.equal(store.getEvents().filter(row => row.userId === "201").length, 5);
await store.flushEvents();
await store.bindAccount("103");
await store.bindAccount("102", 20);
assert.equal(store.getUserPolicy("200").pinned, true);
await store.removeWatchTarget("200");
assert.equal(store.getEvents().filter(row => row.userId === "200").length, 0);
assert.equal(store.getEvents().filter(row => row.userId === "201").length, 5);
assert.equal(store.getUserPolicy("200").pinned, undefined);
await store.bindAccount();
console.log("PASS actual UserRadar policies: category inheritance, independent notify/log, midnight quiet hours, per-user cap, pinned persistence, validation and opt-in cleanup isolation.");
let account = "110";
const presence = { "210": "offline" };
const users = { "210": { id: "210", username: "friend", globalName: "Friend", bio: "old", getAvatarURL: () => "avatar" } };
const profile = { userId: "210", bio: "old" };
let clock = 1000;
const notifications = [];
const optionTypes = { STRING: "string", BOOLEAN: "boolean", NUMBER: "number" };
const common = {
    UserStore: { getCurrentUser: () => ({ id: account }), getUser: id => users[id] },
    UserProfileStore: { getUserProfile: () => profile },
    PresenceStore: { getStatus: id => presence[id], getState: () => ({ statuses: presence }), getActivities: () => [], addChangeListener() {}, removeChangeListener() {} },
    IconUtils: { getUserAvatarURL: () => "avatar" },
    ChannelStore: { getChannel: () => undefined }, GuildStore: { getGuild: () => undefined }, VoiceStateStore: { getVoiceStatesForChannel: () => ({}) }, SettingsRouter: {}, Menu: {}
};
const surveillance = load("./index.tsx", {
    "@api/ContextMenu": {},
    "@api/Notifications": { showNotification: value => notifications.push(value) },
    "@api/Settings": { definePluginSettings(def) { return { store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) }; } },
    "@components/Icons": {},
    "@plugins/_core/settings": { default: { customEntries: [{ key: "surveillance" }] } },
    "@utils/constants": { TestcordDevs: { x2b: {} }, EquicordDevs: { omaw: {} } },
    "@utils/misc": { removeFromArray() {} }, "@utils/text": { formatDurationMs: String },
    "@utils/types": { default: value => value, OptionType: optionTypes },
    "@vencord/discord-types/enums": { ActivityType: {} },
    "@webpack/common": common, "./store": store
}, { Date: class extends Date { static now() { return clock; } } });
await store.bindAccount(account, 100);
surveillance.addTarget("210");
assert.equal(store.getProfileBaseline("210", "user").username, "friend");
assert.equal(store.getProfileBaseline("210", "profile").bio, "old");
await store.setUserPolicy("210", { categories: { messages: true, typing: false }, notify: true });
surveillance.settings.store.logMessages = false;
surveillance.default.flux.MESSAGE_CREATE({ message: { id: "message1", channel_id: "300", author: users["210"], content: "hello", attachments: [] } });
assert.equal(store.getEvents()[0].type, "message");
const beforeTyping = store.getEvents().length;
surveillance.default.flux.TYPING_START({ userId: "210", channelId: "300" });
assert.equal(store.getEvents().length, beforeTyping);
surveillance.default.flux.USER_PROFILE_FETCH_SUCCESS({ userProfile: { userId: "210", bio: "new" } });
assert.equal(store.getProfileBaseline("210", "profile").bio, "new");
assert.ok(store.getEvents().some(event => event.type === "profile_update"));
surveillance.default.flux.VOICE_STATE_UPDATES({ voiceStates: [{ userId: "210", channelId: "400" }] });
clock = 6000;
surveillance.default.flux.VOICE_STATE_UPDATES({ voiceStates: [{ userId: "210", oldChannelId: "400" }] });
assert.equal(store.getEvents()[0].metadata.durationMs, 5000);
assert.equal(store.getObservedDurations("210").voice, 5000);
const beforeSwitch = store.getEvents().length;
account = "111";
surveillance.default.flux.MESSAGE_CREATE({ message: { id: "message2", channel_id: "300", author: users["210"], content: "other account", attachments: [] } });
assert.equal(store.getEvents().length, beforeSwitch);
await store.bindAccount();
console.log("PASS actual Surveillance gateway handlers: cached profile baseline, category override of disabled global switch, typing opt-out, received-profile diff, voice duration and account-change guard.");
const history = load("../stalker/statusHistory.ts");
assert.equal(history.formatStatusTemplate("$user $statusOld → $status", "a$&", "idle", "online"), "a$& idle → online");
assert.equal(history.statusDelivery("auto", false, false, "online"), "disabled");
assert.equal(history.statusDelivery("toast", false, true, "dnd"), "muted-dnd");
assert.equal(history.statusDelivery("desktop", true, false, "dnd"), "desktop");
await history.bindStatusHistory("100");
history.saveStatusTargets(["200"]);
for (let i = 0; i < 5; i++) history.recordStatus({ timestamp: i, userId: "200", from: "idle", to: "online", body: "test" }, 3);
await history.flushStatusHistory();
assert.equal(history.getStatusHistory().length, 3);
await history.bindStatusHistory("101");
assert.equal(history.getStatusHistory().length, 0);
assert.equal(history.getStatusTargets().length, 0);
await history.bindStatusHistory("100");
assert.equal(history.getStatusHistory().length, 3);
assert.equal(history.getStatusTargets()[0], "200");
const statuses = { "100": "online", "200": "offline" };
const delivered = [];
const settings = { store: { notifyGoOnline: false, notifyOffline: true, notifyOnline: true, notifyDnd: true, notifyIdle: false, muteOnDND: true, enableStatusHistory: true, statusHistoryLimit: 3 } };
let mode = "toast";
const status = load("../stalker/status.ts", {
    "@api/Notifications": { showNotification: value => delivered.push(["auto", value.body]) },
    "@webpack/common": {
        UserStore: { getCurrentUser: () => ({ id: "100" }), getUser: id => ({ id, username: "friend", getAvatarURL: () => "avatar" }) },
        PresenceStore: { getStatus: id => statuses[id], addChangeListener() {}, removeChangeListener() {} },
        Toasts: { genId: () => "1", Type: { MESSAGE: "message" }, show: value => delivered.push(["toast", value.message]) },
        ChannelStore: { getDMFromUserId: () => undefined }, NavigationRouter: {}
    },
    ".": { targets: ["200"], settings, getStatusPreference: () => ({ mode, template: "$user is $status" }), logStalkerEvent() {} },
    "./statusHistory": history
});
status.init();
statuses["200"] = "online";
status.statusChange();
assert.equal(delivered[0][0], "toast");
assert.equal(delivered[0][1], "friend is online");
statuses["100"] = "dnd";
statuses["200"] = "idle";
status.statusChange();
assert.equal(delivered.length, 1);
assert.equal(history.getStatusHistory()[0].delivery, "muted-dnd");
statuses["100"] = "online";
statuses["200"] = "dnd";
mode = "desktop";
status.statusChange();
assert.equal(delivered.length, 2);
assert.equal(history.getStatusHistory()[0].delivery, "toast");
await history.bindStatusHistory();
statuses["200"] = "offline";
status.statusChange();
assert.equal(delivered.length, 2);
status.deinit();
console.log("PASS actual Stalker status handler: mode selection, template escaping, DND suppression without history loss, permission-safe desktop fallback, history cap/round-trip and logout cleanup.");
console.log("PASS actual Surveillance store: policies, baseline round-trip, observed online/offline/voice durations, cap, account separation and cleanup.");
