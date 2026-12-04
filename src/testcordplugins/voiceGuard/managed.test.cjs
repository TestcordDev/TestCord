/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Executes the real helper and owner with only fake stores and REST.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const { test } = require("node:test");
const bits = { VIEW_CHANNEL: 1n, CONNECT: 2n, MUTE_MEMBERS: 4n, DEAFEN_MEMBERS: 8n, ADMINISTRATOR: 16n };
function fixture() {
    const requests = [], toasts = [];
    const state = { now: 10000, actor: "actor", snapshot: "actor", enabled: true, permissionStore: true, fail: null, send: null };
    const guild = { id: "guild", ownerId: "owner" };
    const channel = { id: "voice", guild_id: "guild", type: 2, permissionOverwrites: {} };
    const roles = { guild: { id: "guild", guildId: "guild", position: 0, permissions: 3n }, mod: { id: "mod", guildId: "guild", position: 10, permissions: 12n }, member: { id: "member", guildId: "guild", position: 1, permissions: 0n } };
    const members = { actor: { guildId: "guild", userId: "actor", roles: ["mod"] }, target: { guildId: "guild", userId: "target", roles: ["member"] } };
    const voice = { channelId: "voice", mute: true, deaf: true, selfMute: true, selfDeaf: true };
    const element = (type, props) => ({ type, props });
    const host = {
        AuthenticationStore: { getId: () => state.actor },
        UserStore: { getCurrentUser: () => ({ id: state.actor }), takeSnapshot: () => ({ data: { users: [{ id: state.snapshot }] } }) },
        GuildStore: { getGuild: id => id === "guild" ? guild : null },
        GuildMemberStore: { getTrueMember: (id, userId) => id === "guild" ? members[userId] : null },
        GuildRoleStore: { getRole: (id, roleId) => id === "guild" ? roles[roleId] : null },
        ChannelStore: { getChannel: id => id === "voice" ? channel : null },
        VoiceStateStore: { getVoiceStateForUser: id => id === "target" ? voice : null },
        PermissionStore: { can: () => state.permissionStore }, PermissionsBits: bits,
        Constants: { Endpoints: { GUILD_MEMBER: (g, u) => `/guilds/${g}/members/${u}` } },
        Menu: { MenuItem: "item", MenuCheckboxItem: "checkbox" },
        RestAPI: { patch: async request => { requests.push(request); if (state.fail) throw state.fail; return state.send ? await state.send() : { ok: true, status: 204 }; } },
        showToast: text => toasts.push(text), Toasts: { Type: { FAILURE: "failure" } },
        SelectedChannelStore: { getVoiceChannelId: () => "voice" }
    };
    const load = (filename, mocks) => {
        const module = { exports: {} };
        vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, filename), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic", jsxImportSource: "test" }).code, {
            module, exports: module.exports, require(name) { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; },
            Date: { now: () => state.now, parse: Date.parse }, console, setTimeout: () => assert.fail("Managed controls must not poll"), clearTimeout() {}
        });
        return module.exports;
    };
    const runtime = { "test/jsx-runtime": { jsx: element, jsxs: element }, "@webpack/common": host };
    const managed = load("managed.tsx", runtime);
    const engine = load("implementation.tsx", {
        ...runtime, "./style.css": {}, "./managed": managed,
        "@api/index": { DataStore: { get: async () => null } },
        "@api/Settings": { definePluginSettings: def => ({ store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) }) },
        "@utils/constants": { TestcordDevs: {} }, "@utils/Logger": { Logger: class { error() {} } },
        "@utils/testcordI18n": { isArabicMode: () => false, t: (_, english) => english },
        "@utils/types": { __esModule: true, default: value => value, OptionType: {} }
    }).default;
    const menu = (id = "target") => {
        const rows = [];
        managed.managedVoiceContextMenu(rows, { user: { id }, guildId: "guild" });
        return rows[0]?.props.children ?? [];
    };
    const action = (rows, id) => rows.find(row => row.props.id === id)?.props.action;
    const tick = async () => { await new Promise(resolve => setImmediate(resolve)); };
    const emit = () => managed.handleManagedVoiceStates([{ userId: "target", channelId: "voice", guildId: "guild" }]);
    managed.startManagedVoice(() => state.enabled);
    return { state, guild, channel, roles, members, voice, managed, engine, menu, action, requests, toasts, emit, tick };
}

test("raw permissions, hierarchy and authenticated identity fail closed despite a spoofed can()", () => {
    for (const invalidate of [h => { h.roles.mod.permissions = 0n; }, h => { h.roles.mod.position = 1; }, h => { h.guild.ownerId = "target"; }, h => { h.state.snapshot = "cosmetic-self"; }, h => { delete h.members.target; }, h => { h.state.permissionStore = false; }]) {
        const h = fixture(); invalidate(h);
        assert.equal(h.menu().length, 0); assert.equal(h.requests.length, 0);
    }
});

test("managed action changes only authorized server fields and retains local mute/deafen", async () => {
    const h = fixture(); const rows = h.menu();
    h.action(rows, "voiceguard-managed-unmute")(); await h.tick();
    assert.equal(h.requests.length, 1); assert.equal(JSON.stringify(h.requests[0].body), '{"mute":false}');
    assert.equal(h.requests[0].rejectWithError, true); assert.equal(h.requests[0].retries, 0);
    assert.equal(h.voice.selfMute, true); assert.equal(h.voice.selfDeaf, true);
    h.state.enabled = false; h.state.now += 30000; h.emit(); await h.tick();
    assert.equal(h.requests.length, 1);
});

test("forbidden requests remove the target rather than repeat", async () => {
    const h = fixture(); h.state.fail = { status: 403 };
    h.action(h.menu(), "voiceguard-managed-unmute")(); await h.tick();
    h.state.now += 100000; h.emit(); await h.tick();
    assert.equal(h.requests.length, 1); assert.ok(h.toasts.some(text => /stopped/.test(text)));
});

test("server retry delay is honored without polling or changing self mute", async () => {
    const h = fixture(); h.state.fail = { status: 429, body: { retry_after: 20 } };
    h.action(h.menu(), "voiceguard-managed-unmute")(); await h.tick();
    h.state.now += 19000; h.emit(); await h.tick(); assert.equal(h.requests.length, 1);
    h.state.now += 1000; h.state.fail = null; h.emit(); await h.tick(); assert.equal(h.requests.length, 2);
});

test("owner logout clears managed members and old menus cannot rearm after reconnect", async () => {
    const h = fixture(); h.engine.settings.store.managedMembers = true; await h.engine.start();
    const oldRows = h.menu(); const oldAction = h.action(oldRows, "voiceguard-managed-unmute");
    oldAction(); await h.tick(); assert.equal(h.requests.length, 1);
    h.engine.flux.LOGOUT?.(); h.engine.flux.CONNECTION_OPEN?.(); h.state.now += 30000;
    h.emit(); await h.tick(); assert.equal(h.requests.length, 1, "logout must clear the previous session's targets");
    oldAction(); await h.tick(); assert.equal(h.requests.length, 1, "closed-session menu cannot rearm");
    h.engine.stop();
});
