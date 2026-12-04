/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { clearLastMessageCache, formatLastMessageDate, getCachedLastMessage, isProfilePlacementEnabled } from "./messageLookup";

test("profile placement toggles map sidebar and modal independently", () => {
    const sidebarOnly = { sidebar: true, modal: false, popout: false };
    const modalOnly = { sidebar: false, modal: true, popout: false };
    assert.equal(isProfilePlacementEnabled("sidebar", sidebarOnly), true);
    assert.equal(isProfilePlacementEnabled("modal", sidebarOnly), false);
    assert.equal(isProfilePlacementEnabled("sidebar", modalOnly), false);
    assert.equal(isProfilePlacementEnabled("modal", modalOnly), true);
});

test("formatted dates are stable for valid timestamps and safe for invalid values", () => {
    assert.match(formatLastMessageDate("2025-01-02T03:04:00.000Z"), /2025/);
    assert.equal(formatLastMessageDate("not a date"), "Unknown date");
});

test("in-flight searches coalesce and resolved results are cached", async () => {
    clearLastMessageCache();
    let calls = 0;
    let resolve!: (value: { id: string; timestamp: string; } | null) => void;
    const load = () => {
        calls++;
        return new Promise<{ id: string; timestamp: string; } | null>(done => { resolve = done; });
    };
    const first = getCachedLastMessage("guild:channel:user", load, () => 1_000);
    const second = getCachedLastMessage("guild:channel:user", load, () => 1_000);
    await Promise.resolve();
    assert.equal(calls, 1);
    resolve({ id: "message", timestamp: "2025-01-02T03:04:00.000Z" });
    assert.deepEqual(await first, await second);
    assert.equal(await getCachedLastMessage("guild:channel:user", load, () => 1_001), await first);
    assert.equal(calls, 1);
    clearLastMessageCache();
});

test("failed searches are not cached and later attempts can retry", async () => {
    clearLastMessageCache();
    let calls = 0;
    await assert.rejects(getCachedLastMessage("g:c:u", async () => {
        calls++;
        throw new Error("offline fixture");
    }));
    const result = await getCachedLastMessage("g:c:u", async () => {
        calls++;
        return null;
    });
    assert.equal(result, null);
    assert.equal(calls, 2);
    clearLastMessageCache();
});
