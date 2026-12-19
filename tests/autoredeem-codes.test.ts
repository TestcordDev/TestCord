/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createMessageCodeState, parseGiftCodesFromContent } from "../src/testcordplugins/autoRedeem/giftCodes.ts";

const msg = (id: string, content?: string, giftCodes?: unknown) => ({ id, content, giftCodes });

test("isCurrentCode is exact when a message stops advertising a code", () => {
    const state = createMessageCodeState();
    assert.deepEqual(state.sync(msg("m1", "https://discord.gift/AAAAAAAAAAAAAAAA"), { emit: false }), ["AAAAAAAAAAAAAAAA"]);
    assert.equal(state.isCurrentCode("AAAAAAAAAAAAAAAA"), true);

    // A later edit drops the link: the code must stop counting as current.
    state.sync(msg("m2", "nobody home", ["BBBBBBBBBBBBBBBB"]), { emit: false });
    state.sync(msg("m1", "no link any more"), { emit: false });
    assert.equal(state.isCurrentCode("AAAAAAAAAAAAAAAA"), false);
    assert.equal(state.isCurrentCode("BBBBBBBBBBBBBBBB"), true);

    state.remove("m2");
    assert.equal(state.isCurrentCode("BBBBBBBBBBBBBBBB"), false);
});

test("isCurrentCode does not degrade as the tracked history grows", () => {
    const state = createMessageCodeState();
    const codeFor = (i: number) => "C" + String(i).padStart(15, "0");
    const started = performance.now();
    for (let i = 0; i < 5_000; i++) state.sync(msg(`m${i}`, `https://discord.gift/${codeFor(i)}`), { emit: false });
    const seeded = performance.now() - started;

    const probe = performance.now();
    let hits = 0;
    for (let i = 0; i < 2_000; i++) if (state.isCurrentCode(codeFor(4_999))) hits++;
    const probed = performance.now() - probe;
    assert.equal(hits, 2_000);

    // Linear scans over every record made this O(records) per call (150ms+ spikes on live
    // clients once a few hundred gifts had been seen). Keep the per-call cost flat.
    assert.ok(probed < Math.max(seeded, 50),
        `2000 lookups took ${probed.toFixed(1)}ms after seeding 5000 records in ${seeded.toFixed(1)}ms`);
});

test("gift links still extract from discord.gift and discord.com/gift URLs", () => {
    const codes = parseGiftCodesFromContent(
        "take https://discord.gift/AbCdEfGhIjKlMnOp and https://discord.com/gifts/QrStUvWxYz012345"
    );
    assert.deepEqual(codes, ["AbCdEfGhIjKlMnOp", "QrStUvWxYz012345"]);
    assert.deepEqual(parseGiftCodesFromContent("http://evil.example/gift/AbCdEfGhIjKlMnOp"), []);
});

// The two failures that made AutoRedeem lose every race: rejected responses resolved instead
// of throwing, and the request body did not match what Discord's own client sends.
const pluginSource = readFileSync(new URL("../src/testcordplugins/autoRedeem/index.tsx", import.meta.url), "utf8");

test("redeem requests match the client's shape and reject on failure", () => {
    const url = "`/entitlements/gift-codes/${code}/redeem`";
    const parts = pluginSource.split(url);
    assert.equal(parts.length - 1, 2, "expected the plain and captcha retry redeem calls");
    for (const part of parts.slice(1)) {
        const post = part.slice(0, 900);
        assert.match(post, /oldFormErrors: true/, "form errors must be parsed");
        assert.match(post, /rejectWithError: true/, "a rejected response must reject, not resolve");
        assert.doesNotMatch(post, /body: channelId \?/, "no conditional body");
        assert.match(post, /channel_id: [^,]* \?\? null/, "channel_id must always be present (null when unknown)");
        assert.match(post, /gateway_checkout_context: null/, "checkout context field expected by the endpoint");
    }
});

test("a fresh code never waits behind the human-paced serial delay", () => {
    assert.match(pluginSource, /if \(!fast && !candidate\.immediate && running === 0\)/);
});
