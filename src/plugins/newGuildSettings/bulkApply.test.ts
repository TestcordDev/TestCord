/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { applyExistingGuilds, notificationFields, waitForRetry } from "./bulkApply";

const defaults = { guild: false, messages: 3, mobilePush: true, everyone: false, role: true, events: false, highlights: true, showAllChannels: false, voiceChannels: false };

test("custom defaults preserve Server default and invert mute-mobile-push, not configured values", () => {
    const fields = notificationFields(defaults);
    assert.equal("message_notifications" in fields, false);
    assert.equal(fields.muted, false);
    assert.equal(fields.mobile_push, false);
    assert.equal(fields.suppress_everyone, false);
    assert.equal(fields.suppress_roles, true);
    assert.equal(fields.notify_highlights, 1);
    assert.equal(notificationFields({ ...defaults, messages: 2 }).message_notifications, 2);
    assert.throws(() => notificationFields({ ...defaults, messages: 17 }));
});

test("429 retries the same guild after the longest server delay and bucket exhaustion paces the next guild", async () => {
    const calls: string[] = [], waits: number[] = [], applied: string[] = [];
    const replies = [
        { status: 429, body: { retry_after: 2 }, headers: { "retry-after": "4", "x-ratelimit-global-reset-after": "6" } },
        { status: 200, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "3" } },
        { status: 403 }
    ];
    const result = await applyExistingGuilds(["1", "2"], async id => { calls.push(id); return replies.shift() ?? {}; },
        id => applied.push(id), new AbortController().signal, () => {}, async ms => { waits.push(ms); });
    assert.deepEqual(calls, ["1", "1", "2"]);
    assert.deepEqual(waits, [6000, 3000]);
    assert.deepEqual(applied, ["1"]);
    assert.deepEqual(result, { ok: 1, failed: 1, cancelled: false });
});

test("cancellation after an in-flight response prevents local commits and subsequent requests", async () => {
    const controller = new AbortController();
    let calls = 0, applied = 0;
    const result = await applyExistingGuilds(["1", "2"], async () => { calls++; controller.abort(); return { status: 200 }; },
        () => { applied++; }, controller.signal, () => {});
    assert.equal(calls, 1);
    assert.equal(applied, 0);
    assert.equal(result.cancelled, true);
});

test("cancellation during rate-limit wait prevents a retry; malformed retry time stops rather than hammers", async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await applyExistingGuilds(["1", "2"], async () => { calls++; throw { status: 429, body: { retry_after: 12 } }; },
        () => assert.fail("must not apply"), controller.signal, () => {}, async () => controller.abort());
    assert.equal(calls, 1);
    assert.equal(result.cancelled, true);
    await assert.rejects(applyExistingGuilds(["1"], async () => ({ status: 429 }), () => {}, new AbortController().signal, () => {}), /valid retry time/);
    const signal = new AbortController();
    const wait = waitForRetry(100_000, signal.signal);
    signal.abort();
    await wait;
});
