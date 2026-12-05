/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const ALICE = "111111111111111111", BOB = "222222222222222222", OTHER = "333333333333333333";
const CHANNEL = "444444444444444444", GUILD = "555555555555555555";
const ADDRESS = "abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx";
const OTHER_ADDRESS = "bcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwxy";
const stubs = {
    "@utils/discord": "export const sendMessage=(channelId,body)=>fixture.discord(channelId,body)",
    "@webpack/common": `export const UserStore={getCurrentUser:()=>fixture.user};
        export const ChannelStore={getChannel:()=>fixture.channel};
        export const GuildStore={getGuild:()=>({})};
        export const GuildMemberStore={getMember:()=>fixture.member?{}:undefined};
        export const PermissionStore={can:()=>true};
        export const RestAPI={del:async request=>{if(fixture.failDelete)throw Error('delete failed');fixture.deleted.push(request.url);}};
        export const Constants={Endpoints:{MESSAGE:(channel,id)=>channel+'/'+id}};`,
    "./backend": `export const openPublicConversation=async()=>({conversationId:'7'});
        export const providerAddress=async()=>fixture.addressGate?fixture.addressGate():({address:fixture.address});
        export const providerStatus=()=>({connected:true});
        export const providerContacts=()=>[{conversationId:'7',name:'external contact'}];
        export const refreshContacts=async()=>[];
        export const providerHistory=async()=>({messages:fixture.history});
        export const sendProviderMessage=async(p,c,text)=>{fixture.controls.push({p,c,text});return {ok:!fixture.failProvider};};`,
    "./controller": `export const controllerSettings=()=>({autoDeleteHours:fixture.delayHours,invitationTtlMinutes:60,localRetentionHours:0});
        export const contactName=()=> 'external contact';
        export const isAccountCurrent=()=>fixture.active;
        export const openContact=async(...args)=>{fixture.opened.push(args);};`,
    "./store": `export const state=()=>fixture.data;
        export const saveStore=async()=>{if(fixture.failStorage)throw Error('write failed');};
        export const upsertConversation=async()=>{};`,
};
const bundle = (await build({ entryPoints: [join(here, "invitations.ts")], bundle: true, write: false, format: "cjs", platform: "node", plugins: [{ name: "fixtures", setup(b) {
    b.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: "fixture" } : undefined);
    b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: stubs[args.path], loader: "js" }));
} }] })).outputFiles[0].text;
function client(id = ALICE) {
    const fixture = {
        user: { id }, channel: { id: CHANNEL, type: 3, recipients: [ALICE, BOB, OTHER] },
        member: true, active: true, address: id === ALICE ? ADDRESS : OTHER_ADDRESS,
        data: { invites: {}, pairings: [], accepted: {}, receipts: {}, conversations: [] },
        messages: [], controls: [], opened: [], history: [], deleted: [], delayHours: 0, failProvider: false, failStorage: false, failDelete: false,
        discord(channelId, body) {
            if (fixture.failDiscord) throw Error("Discord send failed");
            const message = { id: String(fixture.messages.length + 1), channel_id: channelId, content: body.content, author: { ...fixture.user, username: "test" }, timestamp: new Date() };
            fixture.messages.push(message);
            return { body: message };
        },
    };
    const module = { exports: {} };
    runInNewContext(bundle, { fixture, module, exports: module.exports, TextEncoder, TextDecoder, crypto: webcrypto, btoa, atob, console });
    return { ...fixture, fixture, api: module.exports };
}

async function pair() {
    const a = client(ALICE), b = client(BOB);
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    await b.api.accept(a.messages[0], 3);
    await a.api.handleReceipt(b.messages[0]);
    await a.api.handleControl(3, "7", b.controls[0].text);
    await b.api.handleControl(3, "7", a.controls[0].text);
    return { a, b };
}

test("invitation and acceptance bind both peers without putting chat text or proof in Discord", async () => {
    const { a, b } = await pair();
    assert.equal(a.opened.length, 1);
    assert.equal(b.opened.length, 1);
    assert.equal(a.opened[0][3], BOB);
    assert.equal(b.opened[0][3], ALICE);
    const { proof } = JSON.parse(b.controls[0].text.slice("e2e-control:".length));
    assert.equal(b.messages[0].content.includes(proof), false);
    assert.match(a.messages[0].content, /^e2einv:3-dm-/);
});

test("a consumed proof cannot associate the same Discord identity with another provider contact", async () => {
    const { a, b } = await pair();
    await a.api.handleControl(3, "99", b.controls[0].text);
    assert.equal(a.opened.length, 1, "replayed proof rebound the identity to another external contact");
});

test("server receipt is rejected once the recipient is no longer an eligible server member", async () => {
    const a = client(ALICE), b = client(BOB);
    for (const c of [a, b]) c.fixture.channel = { id: CHANNEL, type: 0, guild_id: GUILD, recipients: [] };
    await a.api.publish(CHANNEL, "server", GUILD, [3]);
    await b.api.accept(a.messages[0], 3);
    a.fixture.member = false;
    await a.api.handleReceipt(b.messages[0]);
    await a.api.handleControl(3, "7", b.controls[0].text);
    assert.equal(a.opened.length, 0, "server membership was not revalidated");
});

test("duplicate receipt and proof replay keep one verified binding", async () => {
    const { a, b } = await pair();
    await a.api.handleReceipt(b.messages[0]);
    await a.api.handleControl(3, "99", b.controls[0].text);
    await a.api.handleControl(3, "7", b.controls[0].text);
    assert.equal(a.opened.length, 1);
});

test("proof verification rechecks server membership after receipt", async () => {
    const a = client(ALICE), b = client(BOB);
    for (const c of [a, b]) c.fixture.channel = { id: CHANNEL, type: 0, guild_id: GUILD, recipients: [] };
    await a.api.publish(CHANNEL, "server", GUILD, [3]);
    await b.api.accept(a.messages[0], 3);
    await a.api.handleReceipt(b.messages[0]);
    a.fixture.member = false;
    await a.api.handleControl(3, "7", b.controls[0].text);
    assert.equal(a.opened.length, 0);
});

test("lost provider acknowledgement can be retried without rebinding or duplicating chats", async () => {
    const a = client(ALICE), b = client(BOB);
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    await b.api.accept(a.messages[0], 3);
    await a.api.handleReceipt(b.messages[0]);
    a.fixture.failProvider = true;
    await a.api.handleControl(3, "7", b.controls[0].text);
    assert.equal(a.opened.length, 0);
    a.fixture.failProvider = false;
    await a.api.handleControl(3, "99", b.controls[0].text);
    assert.equal(a.opened.length, 0);
    await a.api.handleControl(3, "7", b.controls[0].text);
    await b.api.handleControl(3, "7", a.controls.at(-1).text);
    assert.equal(a.opened.length, 1);
    assert.equal(b.opened.length, 1);
});

test("autodeletion deletes the owned Discord invitation only after its persisted deadline", async () => {
    const a = client(ALICE);
    a.fixture.delayHours = 1;
    const start = Date.now();
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    assert.equal(typeof a.api.deleteDueInvitations, "function", "invitation deletion is not implemented");
    await a.api.deleteDueInvitations(start + 1000);
    assert.equal(a.fixture.deleted.length, 0);
    await a.api.deleteDueInvitations(start + 3600_000 + 1000);
    assert.equal(a.fixture.deleted.length, 1);
    assert.equal(a.controls.length, 0, "provider deletion was incorrectly implied");
    await a.api.deleteDueInvitations(start + 7200_000);
    assert.equal(a.fixture.deleted.length, 1);
});

test("gateway confirmation schedules deletion when Discord's send return omits the message id", async () => {
    const a = client(ALICE);
    a.fixture.delayHours = 1;
    const send = a.fixture.discord;
    a.fixture.discord = (...args) => { send(...args); return undefined; };
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    assert.equal(typeof a.api.recordPublishedInvitation, "function");
    await a.api.recordPublishedInvitation(a.messages[0]);
    await a.api.deleteDueInvitations(Date.now() + 3600_000 + 1000);
    assert.equal(a.fixture.deleted.length, 1);
});

test("account switch during address generation cannot publish the prior account's invitation", async () => {
    const a = client(ALICE);
    a.fixture.addressGate = async () => { a.fixture.user = { id: BOB }; return { address: ADDRESS }; };
    await a.api.publish(CHANNEL, "dm", BOB, [3]).catch(() => {});
    assert.equal(a.messages.length, 0);
});

test("account switch during acceptance cannot send the old account's receipt", async () => {
    const a = client(ALICE), b = client(BOB);
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    b.fixture.addressGate = async () => { b.fixture.user = { id: OTHER }; return { address: OTHER_ADDRESS }; };
    await b.api.accept(a.messages[0], 3).catch(() => {});
    assert.equal(b.messages.length, 0);
    assert.equal(b.controls.length, 0);
});

test("recipient acknowledgement rechecks membership before completing a server invitation", async () => {
    const a = client(ALICE), b = client(BOB);
    for (const c of [a, b]) c.fixture.channel = { id: CHANNEL, type: 0, guild_id: GUILD, recipients: [] };
    await a.api.publish(CHANNEL, "server", GUILD, [3]);
    await b.api.accept(a.messages[0], 3);
    await a.api.handleReceipt(b.messages[0]);
    await a.api.handleControl(3, "7", b.controls[0].text);
    b.fixture.member = false;
    await b.api.handleControl(3, "7", a.controls[0].text);
    assert.equal(b.opened.length, 0);
});

test("Discord invitation-send failure rolls back its unpublished pairing state", async () => {
    const a = client(ALICE);
    a.fixture.failDiscord = true;
    await assert.rejects(a.api.publish(CHANNEL, "dm", BOB, [3]));
    assert.equal(Object.keys(a.fixture.data.invites).length, 0);
});

test("a failed provider proof send preserves one pending acceptance for retry", async () => {
    const a = client(ALICE), b = client(BOB);
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    b.fixture.failProvider = true;
    await b.api.accept(a.messages[0], 3).catch(() => {});
    assert.equal(b.fixture.data.pairings.length, 1);
    b.fixture.failProvider = false;
    await b.api.retryPairings();
    assert.equal(b.messages.filter(m => m.content.startsWith("e2einv:accept:")).length, 1);
    assert.equal(b.fixture.data.pairings.length, 1);
});

test("switching accounts after the Discord receipt cannot send proof on the new account", async () => {
    const a = client(ALICE), b = client(BOB);
    await a.api.publish(CHANNEL, "dm", BOB, [3]);
    const send = b.fixture.discord;
    b.fixture.discord = (...args) => { const result = send(...args); b.fixture.user = { id: OTHER }; return result; };
    await b.api.accept(a.messages[0], 3).catch(() => {});
    assert.equal(b.controls.length, 0);
});

test("no private text send interceptor or synthetic Discord channel mutation remains", () => {
    const source = readFileSync(join(here, "index.tsx"), "utf8") + readFileSync(join(here, "controller.ts"), "utf8");
    assert.doesNotMatch(source, /onBeforeMessageSend|type:\s*["'](?:MESSAGE_CREATE|CHANNEL_CREATE|CHANNEL_SELECT)["']/);
});
