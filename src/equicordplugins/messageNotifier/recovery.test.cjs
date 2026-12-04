/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const crypto = require("node:crypto");

// Transpile and execute production modules, replacing only host APIs (no Discord/browser/network).
function source(filename, mocks = {}, globals = {}, cache = new Map()) {
    const full = path.resolve(__dirname, filename);
    if (cache.has(full)) return cache.get(full);
    const module = { exports: {} };
    cache.set(full, module.exports);
    const raw = readFileSync(full, "utf8");
    const input = process.env.VIP_TEST_MUTATION === "roles" && full.endsWith("/rules.ts") ? raw.replace("facts.authorRoleIds.includes(id)", "facts.mentionedRoleIds.includes(id)") : raw;
    const { code } = transformSync(input, { loader: full.endsWith("tsx") ? "tsx" : "ts", format: "cjs", target: "es2022" });
    const context = vm.createContext({ ...globals, module, exports: module.exports, URL, crypto, console, require(name) {
        if (name in mocks) return mocks[name];
        if (name.startsWith(".")) {
            let relative = path.resolve(path.dirname(full), name);
            if (!existsSync(relative)) relative += existsSync(`${relative}.ts`) ? ".ts" : ".tsx";
            return source(relative, mocks, globals, cache);
        }
        throw new Error(`Unexpected host import ${name}`);
    } });
    vm.runInContext(code, context, { filename: full });
    cache.set(full, module.exports);
    return module.exports;
}
const plain = value => JSON.parse(JSON.stringify(value));
const rules = source("rules.ts");
const { NotificationSession, DEDUPE_TTL_MS, MAX_CACHE_ENTRIES, MAX_RESOURCES } = source("session.ts");
const facts = { authorId: "10", channelId: "20", guildId: "30", categoryId: "40", channelKind: "guild", authorRoleIds: ["50"], mentionedRoleIds: ["60"], mentionTypes: ["role", "user"], content: "Hello Urgent world" };
const normal = { dnd: false, streamerMode: false, muted: false, noMessages: false, selectedChannel: false };
const profile = { name: "vip", toast: true, cooldownMs: 100, cooldownKey: "channel" };
const row = { id: "first", conditions: { userIds: ["99", "10"], keywords: ["urgent"] } };
const yes = () => true;
const adapters = { native: yes, toast: yes, sound: yes };

test("invalid JSON, primitives, invalid schemas and missing references fail closed", () => {
    for (const value of [null, 123, {}, "{", "null", "3", "true", '"x"', "{}", "[null]", "[3]", '[{"id":"x","conditions":null}]']) assert.equal(rules.parseRules(value).ok, false, String(value));
    for (const change of [{ conditions: {} }, { conditions: { userIds: "10" } }, { conditions: { roleIds: ["not-an-id"] } }, { conditions: { mentionTypes: ["bad"] } }, { enabled: "yes" }, { conditionMode: "xor" }, { extra: true }, { id: "legacy-users" }]) assert.equal(rules.parseRules(JSON.stringify([{ ...row, ...change }])).ok, false, JSON.stringify(change));
    for (const value of ["null", "[null]", "[3]", "{}", '[{"name":"x","native":"true"}]', '[{"name":"x","volume":101}]', '[{"name":"x","volume":null}]', '[{"name":"x","cooldownMs":-1}]', '[{"name":"x","cooldownMs":3600001}]', '[{"name":"x","toast":false}]', '[{"name":"x","sound":"javascript:alert(1)"}]', '[{"name":"x","sound":"https://u:p@example.com/a"}]']) assert.equal(rules.parseProfiles(value).ok, false, value);
    assert.equal(rules.parseConfiguration(JSON.stringify([row, row]), "").ok, false);
    assert.equal(rules.parseConfiguration("", '[{"name":"x"},{"name":"x"}]').ok, false);
    assert.equal(rules.parseConfiguration(JSON.stringify([{ ...row, profile: "missing" }]), "").ok, false);
    assert.equal(rules.parseRules(JSON.stringify(Array.from({ length: 101 }, () => row))).ok, false);
    assert.equal(rules.parseRules(" ".repeat(262145) + "[]").ok, false);
    assert.equal(rules.parseProfiles('[{"name":"x","native":true,"toast":false,"sound":"message1","volume":0}]').ok, true);
    assert.equal(rules.parseProfiles('[{"name":"x","sound":"https://example.com/audio.mp3"}]').ok, true);
    assert.deepEqual(plain(rules.parseConfiguration("", "").value), { rules: [], profiles: [plain(rules.DEFAULT_PROFILE)] });
});

test("condition groups ALL/ANY, list OR, keyword modes, enabled/order and real author roles", () => {
    assert.equal(rules.matchesRule(facts, row), true);
    assert.equal(rules.matchesRule({ ...facts, authorId: "11" }, row), false);
    assert.equal(rules.matchesRule({ ...facts, authorId: "11" }, { ...row, conditionMode: "any" }), true);
    assert.equal(rules.matchesRule(facts, { ...row, enabled: false }), false);
    assert.equal(rules.matchesRule(facts, { id: "empty", conditions: {} }), false);
    for (const [key, value] of [["guildIds", "30"], ["categoryIds", "40"], ["channelIds", "20"], ["channelKinds", "guild"], ["roleIds", "50"], ["mentionedRoleIds", "60"], ["mentionTypes", "user"]]) assert.equal(rules.matchesRule(facts, { id: key, conditions: { [key]: [value] } }), true, key);
    assert.equal(rules.matchesRule(facts, { id: "roles", conditions: { roleIds: ["60"] } }), false);
    assert.equal(rules.matchesRule(facts, { id: "mentions", conditions: { mentionedRoleIds: ["50"] } }), false);
    assert.equal(rules.matchesRule(facts, { id: "words", conditions: { keywords: ["URGENT", "hello"], keywordMode: "all" } }), true);
    assert.equal(rules.matchesRule(facts, { id: "words", conditions: { keywords: ["URGENT"], caseSensitive: true } }), false);
    assert.equal(rules.matchesRule(facts, { id: "words", conditions: { keywords: ["urgent", "absent"], keywordMode: "all" } }), false);
    assert.equal(rules.findFirstMatch(facts, [row, { ...row, id: "second" }]).id, "first");
    assert.equal(rules.findFirstMatch(facts, [{ ...row, enabled: false }, { ...row, id: "second" }]).id, "second");
    assert.equal(rules.resolveProfile([profile], "missing"), null);
    assert.equal(rules.resolveProfile([profile], undefined).name, "vip");
    assert.equal(rules.legacyRule("10, bad, 11").conditions.userIds.join(","), "10,11");
    assert.deepEqual([1, 3, 0].map(rules.channelKindOf), ["dm", "groupDm", "guild"]);
});

test("all five gates require their own explicit override", () => {
    for (const [gate, override] of [["dnd", "allowDnd"], ["streamerMode", "allowStreamer"], ["muted", "allowMuted"], ["noMessages", "allowNoMessages"], ["selectedChannel", "allowSelectedChannel"]]) {
        const state = { ...normal, [gate]: true };
        assert.equal(rules.gateAllows(profile, state), false, gate);
        assert.equal(rules.gateAllows({ ...profile, [override]: true }, state), true, gate);
        assert.equal(rules.gateAllows({ ...profile, [override]: false }, state), false, gate);
    }
    assert.equal(rules.gateAllows({ ...profile, allowDnd: true }, { ...normal, dnd: true, muted: true }), false);
});

test("cooldown keys isolate channel/rule/author/profile and avoid delimiter collisions", () => {
    for (const [mode, changedFacts, expectedSame] of [["channel", { channelId: "21" }, false], ["rule", { channelId: "21" }, true], ["author", { authorId: "11" }, false], ["profile", { channelId: "21", authorId: "11" }, true]]) {
        const p = { ...profile, cooldownKey: mode };
        assert.equal(rules.cooldownKeyFor(p, row, facts) === rules.cooldownKeyFor(p, row, { ...facts, ...changedFacts }), expectedSame);
    }
    assert.notEqual(rules.cooldownKeyFor(profile, row, facts), rules.cooldownKeyFor({ ...profile, name: "other" }, row, facts));
});

test("dedup TTL, cooldown expiry, sweep and bounded caches/resources", async () => {
    const session = new NotificationSession(); session.start("a");
    assert.deepEqual(plain(await session.deliver("1", "key", profile, adapters, 0)), { toast: true });
    assert.deepEqual(plain(await session.deliver("1", "key", profile, adapters, 1)), {});
    assert.deepEqual(plain(await session.deliver("2", "key", profile, adapters, 99)), {});
    assert.deepEqual(plain(await session.deliver("2", "key", profile, adapters, 100)), { toast: true });
    assert.deepEqual(plain(await session.deliver("1", "other", profile, adapters, DEDUPE_TTL_MS - 1)), {});
    assert.deepEqual(plain(await session.deliver("1", "other", profile, adapters, DEDUPE_TTL_MS)), { toast: true });
    session.sweep(DEDUPE_TTL_MS * 3); assert.equal(session.size.seen + session.size.cooldowns, 0);
    for (let i = 0; i < MAX_CACHE_ENTRIES + 25; i++) await session.deliver(String(i), String(i), profile, adapters, 0);
    assert.equal(session.size.seen, MAX_CACHE_ENTRIES); assert.equal(session.size.cooldowns, MAX_CACHE_ENTRIES);
    let cleaned = 0;
    for (let i = 0; i < MAX_RESOURCES + 3; i++) session.track(() => cleaned++, 0);
    assert.equal(session.size.resources, MAX_RESOURCES); assert.equal(cleaned, 3);
    session.sweep(DEDUPE_TTL_MS); assert.equal(session.size.resources, 0); assert.equal(cleaned, MAX_RESOURCES + 3);
    session.stop();
});

test("requested deliveries are independent; failed attempts dedup but do not spend cooldown", async () => {
    for (const [p, expected] of [[{ native: true, toast: false }, ["native"]], [{ toast: true }, ["toast"]], [{ toast: false, sound: "message1" }, ["sound"]], [{ native: true, toast: true, sound: "message1" }, ["native", "toast", "sound"]], [{ toast: false, sound: "message1", volume: 0 }, []]]) {
        const session = new NotificationSession(); session.start("a"); const calls = [];
        await session.deliver("m", "k", { ...profile, ...p }, Object.fromEntries(["native", "toast", "sound"].map(mode => [mode, () => { calls.push(mode); return true; }])), 0);
        assert.deepEqual(calls, expected); session.stop();
    }
    const session = new NotificationSession(); session.start("a");
    const failed = { native: () => { throw Error("permission"); }, toast: () => false, sound: () => Promise.reject(Error("audio")) };
    assert.deepEqual(plain(await session.deliver("m", "k", { ...profile, native: true, sound: "message1" }, failed, 0)), { native: false, toast: false, sound: false });
    assert.equal(session.size.cooldowns, 0);
    assert.deepEqual(plain(await session.deliver("m", "k", profile, adapters, 1)), {});
    assert.deepEqual(plain(await session.deliver("new", "k", { ...profile, native: true }, { ...adapters, native: () => false }, 1)), { native: false, toast: true });
    assert.equal(session.size.cooldowns, 1); session.stop();
});

test("pending reservations, stop/logout/account generations discard late work and callbacks", async () => {
    for (const reset of [s => s.stop(), s => s.logout(), s => s.syncAccount("b")]) {
        const session = new NotificationSession(); session.start("a"); let resolve; const calls = [];
        const staleClick = session.guard("a", () => calls.push("click"));
        let cleanup = 0; session.track(() => cleanup++, 0);
        const first = session.deliver("m", "k", { ...profile, native: true }, { ...adapters, native: () => new Promise(r => { resolve = r; }), toast: () => calls.push("toast") }, 0);
        assert.deepEqual(plain(await session.deliver("other", "k", profile, adapters, 1)), {});
        assert.deepEqual(plain(await session.deliver("m", "different", profile, adapters, 1)), {});
        reset(session); assert.equal(cleanup, 1); staleClick();
        resolve(true); await first;
        assert.deepEqual(calls, []); assert.equal(session.size.pending + session.size.seen + session.size.cooldowns, 0);
        session.start("b"); assert.deepEqual(plain(await session.deliver("m", "k", profile, adapters, 2)), { toast: true }); session.stop();
    }
});

function fakeReact() {
    const state = []; let cursor = 0;
    return {
        createElement(type, props, ...children) { return { type, props: { ...props, children } }; },
        useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial; return [state[index], value => { state[index] = typeof value === "function" ? value(state[index]) : value; }]; },
        render(component, props) { cursor = 0; return component(props); }
    };
}
function nodes(tree) {
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    if (!tree || typeof tree !== "object") return [];
    return [tree, ...nodes(tree.props?.children)];
}
function label(node) { return nodes(node.props?.children).length ? "" : (node.props?.children ?? []).flat(Infinity).filter(x => typeof x === "string").join(""); }
function hosts() {
    const react = fakeReact();
    const common = { React: react, useState: react.useState, TextInput: "TextInput", TextArea: "TextArea", Select: "Select", showToast() {}, Toasts: { Type: { MESSAGE: "message" } } };
    const mocks = { "@webpack/common": common, "@components/Button": { Button: "Button" }, "@components/FormSwitch": { FormSwitch: "FormSwitch" }, "@components/Paragraph": { Paragraph: "Paragraph" }, "@components/Heading": { Heading: "Heading" }, "@utils/Logger": { Logger: class { warn() {} } } };
    return { react, common, mocks };
}

test("native settings controls edit/save validated rules atomically and repair invalid JSON", () => {
    const { react, mocks } = hosts(); const { ConfigEditor } = source("editor.tsx", mocks);
    const saved = []; const props = { rulesRaw: JSON.stringify([row]), profilesRaw: "", onSave: (...args) => saved.push(args) };
    let tree = react.render(ConfigEditor, props);
    assert.ok(nodes(tree).some(n => n.type === "FormSwitch" && n.props.title === "Native desktop notification"));
    const conditionField = nodes(tree).find(n => typeof n.type === "function" && n.props.label?.startsWith("Author role IDs")); assert.ok(conditionField);
    conditionField.props.onChange(["50"]);
    tree = react.render(ConfigEditor, props); nodes(tree).find(n => n.type === "Button" && label(n) === "Save rules and profiles").props.onClick();
    assert.equal(saved.length, 1); assert.deepEqual(JSON.parse(saved[0][0])[0].conditions.roleIds, ["50"]);
    tree = react.render(ConfigEditor, props);
    const add = nodes(tree).find(n => n.type === "Button" && label(n) === "Add rule"); add.props.onClick();
    tree = react.render(ConfigEditor, props); nodes(tree).find(n => n.type === "Button" && label(n) === "Save rules and profiles").props.onClick();
    assert.equal(saved.length, 1);
    tree = react.render(ConfigEditor, props); assert.ok(nodes(tree).some(n => n.props?.role === "alert"));
    const second = hosts(); const Editor2 = source("editor.tsx", second.mocks).ConfigEditor;
    const invalid = { rulesRaw: "null", profilesRaw: "", onSave: () => assert.fail("invalid settings saved") };
    tree = second.react.render(Editor2, invalid); assert.ok(nodes(tree).some(n => n.props?.role === "alert"));
    assert.equal(nodes(tree).some(n => n.type === "Button" && label(n) === "Save rules and profiles"), false);
    const json = nodes(tree).filter(n => n.type === "TextArea"); json[0].props.onChange(JSON.stringify([row]));
    tree = second.react.render(Editor2, invalid); nodes(tree).find(n => n.type === "Button" && label(n) === "Load JSON into editor").props.onClick();
    tree = second.react.render(Editor2, invalid); assert.ok(nodes(tree).some(n => n.type === "Button" && label(n) === "Save rules and profiles"));
});

function deliveryHost() {
    const h = hosts(); const timeouts = new Map(); let timer = 0; const natives = [], sounds = [], toasts = [];
    class Native {
        static permission = "granted";
        static requestPermission() { assert.fail("permission request"); }
        constructor(title, options) { this.title = title; this.options = options; natives.push(this); }
        close() { this.closed = true; }
    }
    h.common.showToast = (...args) => toasts.push(args);
    h.mocks["@api/AudioPlayer"] = { createAudioPlayer(sound, options) { const player = { sound, options, play() { this.played = true; }, delete() { this.deleted = true; } }; sounds.push(player); return player; } };
    const globals = { Notification: Native, setTimeout: (fn, delay) => { const id = ++timer; timeouts.set(id, { fn, delay }); return id; }, clearTimeout: id => timeouts.delete(id) };
    const module = source("delivery.tsx", h.mocks, globals);
    return { ...h, ...module, Native, natives, sounds, toasts, timeouts };
}

test("real delivery adapter: permission denial/unsupported, no global preference, native click/close/error and audio failure cleanup", async () => {
    const h = deliveryHost(); const session = new NotificationSession(); session.start("a"); let clicks = 0;
    const alert = { account: "a", title: "Title", body: "Body", jump: () => clicks++ };
    const adapter = h.deliveryAdapters(alert, profile, session);
    h.Native.permission = "denied"; assert.equal(await adapter.native(), false); assert.equal(h.natives.length, 0);
    h.Native.permission = "default"; assert.equal(await adapter.native(), false);
    h.Native.permission = "granted";
    const result = adapter.native(); h.natives[0].onshow(); assert.equal(await result, true);
    assert.equal(h.natives[0].options.silent, true); assert.equal(session.size.resources, 1); h.natives[0].onclick(); assert.equal(clicks, 1); assert.equal(h.natives[0].closed, true);
    const failed = adapter.native(); h.natives[1].onerror(); assert.equal(await failed, false); assert.equal(h.natives[1].closed, true);
    const closed = adapter.native(); h.natives[2].onclose(); assert.equal(await closed, false);
    adapter.toast(); assert.equal(h.toasts.length, 1); assert.equal(h.toasts[0][1], "message");
    const sound = h.deliveryAdapters(alert, { ...profile, sound: "message1", volume: 42 }, session).sound();
    assert.equal(h.sounds[0].options.volume, 42); assert.equal(h.sounds[0].played, true); h.sounds[0].options.onError(); assert.equal(await sound, false); assert.equal(h.sounds[0].deleted, true);
    const soundOk = h.deliveryAdapters(alert, { ...profile, sound: "message1" }, session).sound(); h.sounds[1].options.onEnded(); assert.equal(await soundOk, true); assert.equal(h.sounds[1].deleted, true);
    h.mocks["@api/AudioPlayer"] = { createAudioPlayer() { throw Error("player missing"); } };
    const throwSound = source("delivery.tsx", h.mocks, { setTimeout: () => 1, clearTimeout() {} }); assert.equal(await throwSound.deliveryAdapters(alert, { ...profile, sound: "message1" }, session).sound(), false);
    const throwNative = source("delivery.tsx", h.mocks, { Notification: class { static permission = "granted"; constructor() { throw Error("native missing"); } }, setTimeout: () => 1, clearTimeout() {} }); await assert.rejects(throwNative.deliveryAdapters(alert, profile, session).native(), /native missing/);
    const live = adapter.native(); const oldClick = h.natives[3].onclick; const oldShow = h.natives[3].onshow; session.syncAccount("b"); oldClick(); oldShow(); assert.equal(await live, false); assert.equal(clicks, 1); assert.equal(h.natives[3].closed, true); assert.equal(h.timeouts.size, 0);
    const unsupported = source("delivery.tsx", h.mocks, { setTimeout() {}, clearTimeout() {} }); assert.equal(await unsupported.deliveryAdapters(alert, profile, session).native(), false); session.stop();
});

test("real delivery timeouts and stop cancel pending native/audio resources", async () => {
    const h = deliveryHost(); const session = new NotificationSession(); session.start("a");
    const adapter = h.deliveryAdapters({ account: "a", title: "T", body: "B", jump() {} }, { ...profile, sound: "message1" }, session);
    const native = adapter.native(); [...h.timeouts.values()].find(t => t.delay === 5000).fn(); assert.equal(await native, false);
    const sound = adapter.sound(); [...h.timeouts.values()].find(t => t.delay === 30000).fn(); assert.equal(await sound, false); assert.equal(h.sounds[0].deleted, true);
    const pendingNative = adapter.native(); const pendingSound = adapter.sound(); session.stop();
    assert.equal(await pendingNative, false); assert.equal(await pendingSound, false); assert.equal(h.timeouts.size, 0); assert.equal(session.size.resources, 0);
});

function pluginHost() {
    const h = hosts(); let current = { id: "1" }; const gates = { ...normal }; let canView = true; let roles = ["50"]; let member;
    const sent = []; const intervals = new Map(); let timer = 0;
    const channel = { id: "20", guild_id: "30", parent_id: "40", type: 0, name: "general" };
    const channels = { "20": channel, "40": { id: "40", type: 4 } };
    let selectedStatus;
    const common = Object.assign(h.common, {
        UserSettingsProtoStore: { get settings() { return { status: { status: selectedStatus === undefined ? null : { value: selectedStatus } } }; } },
        ChannelStore: { getChannel: id => channels[id] }, GuildMemberStore: { getMember: () => ({ roles }) }, GuildStore: { getGuild: () => ({ name: "Guild" }) },
        NavigationRouter: { transitionTo: path => sent.push({ jump: path }) }, PermissionsBits: { VIEW_CHANNEL: 1n }, PermissionStore: { can: () => canView },
        PresenceStore: { getStatus: () => gates.dnd ? "dnd" : "online" }, RelationshipStore: { isBlocked: () => false, getNickname: () => "Author" }, SelectedChannelStore: { getChannelId: () => gates.selectedChannel ? "20" : "other" },
        StreamerModeStore: { get enabled() { return gates.streamerMode; } }, UserGuildSettingsStore: { isGuildOrCategoryOrChannelMuted: () => gates.muted, isChannelMuted: () => gates.muted, resolvedMessageNotifications: () => gates.noMessages ? 2 : 0 },
        UserStore: { getCurrentUser: () => current }
    });
    let settings;
    h.mocks["@api/Settings"] = { definePluginSettings(def) {
        settings = { def, store: new Proxy({}, { get: (target, key) => key in target ? target[key] : def[key]?.default, set(target, key, value) { target[key] = value; return true; } }), use: () => settings.store }; return settings;
    } };
    h.mocks["@components/ErrorBoundary"] = { __esModule: true, default: { wrap: c => c } };
    h.mocks["@utils/constants"] = { EquicordDevs: { cassie: {}, mochienya: {} } };
    h.mocks["@utils/types"] = { __esModule: true, default: p => p, OptionType: { STRING: "string", COMPONENT: "component" } };
    h.mocks["@vencord/discord-types/enums"] = { MessageType: { DEFAULT: 0, REPLY: 19 }, UserNotificationSetting: { NO_MESSAGES: 2 } };
    h.mocks["./delivery"] = { deliveryAdapters(alert, p) { return Object.fromEntries(["native", "toast", "sound"].map(mode => [mode, () => { sent.push({ mode, alert, profile: p }); return true; }])); } };
    h.mocks["./editor"] = { ConfigEditor: "ConfigEditor" };
    const plugin = source("index.ts", h.mocks, { setInterval: fn => { const id = ++timer; intervals.set(id, fn); return id; }, clearInterval: id => intervals.delete(id) }).default;
    const event = (id = "m", change = {}) => ({ message: { id, channel_id: "20", author: { id: "10", username: "Author" }, type: 0, content: "urgent", member, mention_roles: ["60"], mentions: [], ...change } });
    return { ...h, plugin, common, gates, settings, sent, intervals, channel, channels, event, setStatus: value => { selectedStatus = value; }, setAccount: value => { current = value; }, setRoles: value => { roles = value; }, setMember: value => { member = value; }, setView: value => { canView = value; } };
}

test("real MESSAGE_CREATE integration: legacy users, author roles, category/thread, all gates, malformed JSON and permission guards", async () => {
    const h = pluginHost(); h.plugin.start(); assert.equal(h.intervals.size, 1); h.settings.store.users = "10";
    const panel = h.settings.def.editor.component();
    assert.equal(panel.props.rulesRaw, ""); assert.equal(panel.props.profilesRaw, "");
    panel.props.onSave("null", "[]"); assert.equal(h.settings.store.rules, "");
    panel.props.onSave(JSON.stringify([row]), JSON.stringify([profile]));
    assert.equal(JSON.parse(h.settings.store.rules)[0].id, row.id); assert.equal(JSON.parse(h.settings.store.profiles)[0].name, profile.name);
    h.settings.store.rules = ""; h.settings.store.profiles = "";
    await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent.length, 1); assert.equal(h.sent[0].mode, "toast");
    await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent.length, 1);
    h.settings.store.rules = "null"; await h.plugin.flux.MESSAGE_CREATE(h.event("bad-json")); assert.equal(h.sent.length, 2);
    h.settings.store.users = ""; await h.plugin.flux.MESSAGE_CREATE(h.event("no-legacy")); assert.equal(h.sent.length, 2);
    h.settings.store.rules = JSON.stringify([{ id: "r", profile: "vip", conditions: { roleIds: ["50"], categoryIds: ["40"] } }]);
    h.settings.store.profiles = JSON.stringify([{ name: "vip", toast: false, native: true }]);
    h.setRoles(["60"]); await h.plugin.flux.MESSAGE_CREATE(h.event("mentions-are-not-author")); assert.equal(h.sent.length, 2);
    h.setRoles(["50"]); await h.plugin.flux.MESSAGE_CREATE(h.event("author")); assert.equal(h.sent.at(-1).mode, "native");
    h.setMember({ roles: ["60"] }); await h.plugin.flux.MESSAGE_CREATE(h.event("gateway-author-roles")); assert.equal(h.sent.length, 3); h.setMember(undefined);
    h.channels["25"] = { id: "25", type: 0, parent_id: "40" }; h.channel.parent_id = "25";
    await h.plugin.flux.MESSAGE_CREATE(h.event("thread")); assert.equal(h.sent.length, 4);
    for (const [gate, override] of [["dnd", "allowDnd"], ["streamerMode", "allowStreamer"], ["muted", "allowMuted"], ["noMessages", "allowNoMessages"], ["selectedChannel", "allowSelectedChannel"]]) {
        h.gates[gate] = true; const count = h.sent.length;
        h.settings.store.profiles = JSON.stringify([{ name: "vip", native: true, toast: false }]);
        await h.plugin.flux.MESSAGE_CREATE(h.event(`blocked-${gate}`)); assert.equal(h.sent.length, count, gate);
        h.settings.store.profiles = JSON.stringify([{ name: "vip", native: true, toast: false, [override]: true }]);
        await h.plugin.flux.MESSAGE_CREATE(h.event(`allowed-${gate}`)); assert.equal(h.sent.length, count + 1, gate);
        if (gate === "streamerMode") { assert.equal(h.sent.at(-1).alert.title, "New VIP message"); assert.equal(h.sent.at(-1).alert.body.includes("Guild"), false); }
        h.gates[gate] = false;
    }
    h.setStatus("dnd"); const protoCount = h.sent.length;
    h.settings.store.profiles = JSON.stringify([{ name: "vip", native: true, toast: false }]);
    await h.plugin.flux.MESSAGE_CREATE(h.event("proto-dnd")); assert.equal(h.sent.length, protoCount); h.setStatus(undefined);
    const count = h.sent.length; h.setView(false); await h.plugin.flux.MESSAGE_CREATE(h.event("permission")); assert.equal(h.sent.length, count);
    h.setView(true); await h.plugin.flux.MESSAGE_CREATE(h.event("self", { author: { id: "1" } })); await h.plugin.flux.MESSAGE_CREATE({ ...h.event("optimistic"), optimistic: true }); await h.plugin.flux.MESSAGE_CREATE(h.event("sending", { state: "SENDING" })); assert.equal(h.sent.length, count);
    h.plugin.stop(); assert.equal(h.intervals.size, 0);
});

test("real plugin stop/logout/account reset and default user profile never inherits custom overrides", async () => {
    const h = pluginHost(); h.settings.store.users = "10"; h.settings.store.profiles = JSON.stringify([{ name: "custom", native: true, toast: false, allowDnd: true }]); h.plugin.start();
    await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent[0].mode, "toast"); const click = h.sent[0].alert.jump;
    h.setAccount({ id: "2" }); h.plugin.flux.CURRENT_USER_UPDATE(); await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent.length, 2);
    click(); assert.equal(h.sent.length, 2);
    h.plugin.flux.LOGOUT(); await h.plugin.flux.MESSAGE_CREATE(h.event("after-logout")); assert.equal(h.sent.length, 2);
    h.setAccount({ id: "3" }); h.plugin.flux.CONNECTION_OPEN(); await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent.length, 3);
    h.plugin.stop(); await h.plugin.flux.MESSAGE_CREATE(h.event("after-stop")); assert.equal(h.sent.length, 3); assert.equal(h.intervals.size, 0);
    h.plugin.start(); await h.plugin.flux.MESSAGE_CREATE(h.event()); assert.equal(h.sent.length, 4);
    h.gates.dnd = true; await h.plugin.flux.MESSAGE_CREATE(h.event("legacy-dnd")); assert.equal(h.sent.length, 4);
    h.plugin.stop();
});
