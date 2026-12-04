/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInvite, canAccept, findInvites, isExpired, isPublicAddress, parseInvite } from "./protocol";

const UID = "123456789012345678";
const FROM = "222333444555666777";
const GUILD = "987654321098765432";
const CHANNEL = "333444555666777888";
const NOW = 1_700_000_000_000;

const mk = (extra: Partial<Parameters<typeof buildInvite>[0]> = {}, now = NOW) =>
    buildInvite({ providers: [2], scope: "dm", target: UID, from: FROM, channelId: CHANNEL, ttlMinutes: 60, ...extra }, now);

test("round-trips a dm invite with providers and metadata", () => {
    const raw = mk({ providers: [2, 3, 2], autoDeleteSeconds: 3600 });
    assert.match(raw, /^e2einv:2,3-dm-/);
    const parsed = parseInvite(raw);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.invite.providers, [2, 3]);
    assert.equal(parsed.invite.target, UID);
    assert.equal(parsed.invite.from, FROM);
    assert.equal(parsed.invite.channelId, CHANNEL);
    assert.equal(parsed.invite.autoDeleteSeconds, 3600);
    assert.equal(parsed.invite.expiresAt, NOW + 3600 * 1000);
});

test("legacy four-field invitation stays readable with no author", () => {
    const parsed = parseInvite(`e2einv:2-dm-${UID}-0`);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.invite.version, 0);
    assert.equal(parsed.invite.from, undefined);
    assert.equal(parsed.invite.expiresAt, 0);
});

test("only public provider addresses may be advertised", () => {
    const onion = "abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx";
    assert.equal(onion.length, 56);
    assert.equal(isPublicAddress(3, onion), true);
    assert.equal(isPublicAddress(3, `${onion}.onion`), true);
    assert.equal(isPublicAddress(2, "https://smp28.simplex.im/a#AbCdEfGhIjKlMnOp"), true);
    assert.equal(isPublicAddress(2, "simplex:/contact#/?v=6-8&smp=smp%3A%2F%2Fabc"), true);
    assert.equal(isPublicAddress(2, "https://smp4.simplex.im/i#STLBHdyGzaggH4ObR5W7V_XMRzZcv9yi"), false);
    assert.equal(isPublicAddress(2, "https://user:pass@smp4.simplex.im/a#abc"), false);
    assert.equal(isPublicAddress(2, "https://evil.example.com/a#abc"), false);
    assert.equal(isPublicAddress(3, "not-an-onion"), false);
});

test("rejects smuggling a non-public handle into the bundle", () => {
    assert.throws(() => mk({ peers: [{ code: 2, handle: "https://smp4.simplex.im/i#secretcapability" }] }), /public contact addresses/);
});

test("rejects a newer or malformed payload without throwing", () => {
    for (const raw of [
        "hello", "e2einv:", `e2einv:2-chan-${UID}-0`,
        `e2einv:2-dm-${UID}-2`, `e2einv:0-dm-${UID}-0`, "e2einv:2-dm-abc-0",
        `e2einv:2-dm-${UID}-0~2.${FROM}.${CHANNEL}.1.abc.0`,
        `e2einv:2-dm-${UID}-0~1.${FROM}.${CHANNEL}.1.${"a".repeat(24)}.0~%%%`,
        `e2einv:2-dm-${UID}-0~1.${FROM}.${CHANNEL}.1.${"a".repeat(24)}.0~e30`,
    ]) {
        assert.equal(parseInvite(raw).ok, false, raw);
    }
});

const ctx = (extra: Partial<Parameters<typeof canAccept>[1]> = {}) => ({
    userId: UID, authorId: FROM, channelId: CHANNEL, guildId: null,
    privateChannel: true, recipientIds: [FROM], member: false, sentAt: NOW, ...extra,
});

test("dm invitations only accept for the named recipient in the real DM", () => {
    const parsed = parseInvite(mk());
    if (!parsed.ok) throw new Error("parse failed");
    assert.equal(canAccept(parsed.invite, ctx(), NOW + 1000).ok, true);
    assert.equal(canAccept(parsed.invite, ctx({ userId: "111111111111111111" }), NOW).ok, false);
    assert.equal(canAccept(parsed.invite, ctx({ privateChannel: false }), NOW).ok, false);
    assert.equal(canAccept(parsed.invite, ctx({ channelId: "999999999999999999" }), NOW).ok, false);
    assert.equal(canAccept(parsed.invite, ctx({ authorId: "999999999999999999" }), NOW).ok, false);
});

test("servers require eligible membership of the exact guild", () => {
    const parsed = parseInvite(mk({ scope: "server", target: GUILD }));
    if (!parsed.ok) throw new Error("parse failed");
    const base = ctx({ privateChannel: false, guildId: GUILD, member: true });
    assert.equal(canAccept(parsed.invite, base, NOW).ok, true);
    assert.equal(canAccept(parsed.invite, { ...base, guildId: "1" }, NOW).ok, false);
    assert.equal(canAccept(parsed.invite, { ...base, member: false }, NOW).ok, false);
    assert.equal(canAccept(parsed.invite, { ...base, privateChannel: true }, NOW).ok, false);
});

test("expiry uses the invitation timestamp, not acceptance time", () => {
    const parsed = parseInvite(mk({ ttlMinutes: 10 }));
    if (!parsed.ok) throw new Error("parse failed");
    assert.equal(isExpired(parsed.invite, NOW + 9 * 60_000), false);
    assert.equal(isExpired(parsed.invite, NOW + 11 * 60_000), true);
    assert.equal(canAccept(parsed.invite, ctx(), NOW + 11 * 60_000).ok, false);
    assert.equal(isExpired({ ...parsed.invite, expiresAt: 0 }, NOW + 10 ** 12), false);
});

test("finds invites in prose and caps how many are parsed", () => {
    const raw = mk();
    assert.deepEqual(findInvites(`hey\n${raw}\nthanks`), [raw]);
    assert.deepEqual(findInvites("nothing here"), []);
    assert.equal(findInvites(Array(8).fill(raw).join(" ")).length, 4);
});
