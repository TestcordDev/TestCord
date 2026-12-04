/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { shouldCollapseEmptySearch, wrapDirectMessageToolbar } from "./toolbarBehavior";

const extensions = { key: "vc-channel-toolbar-buttons" };
const call = { key: "call" };
const pins = { key: "pins" };
const toolbar = [extensions, call, pins];

test("packs the exact native 1:1 DM actions while keeping HeaderBarAPI's host inline", () => {
    const popout = { key: "dm-popout" };
    const result = wrapDirectMessageToolbar(toolbar, { isDM: () => true }, items => {
        assert.equal(items.length, 2);
        assert.equal(items[0], call);
        assert.equal(items[1], pins);
        return popout;
    });
    assert.deepEqual(result, [extensions, popout]);
    assert.equal(result?.[0], extensions);
    assert.deepEqual(toolbar, [extensions, call, pins]);
});

test("passes group DMs, guild channels and missing channels through by identity", () => {
    for (const type of ["group DM", "guild channel", undefined]) {
        const channel = type ? { type, isDM: () => false } : undefined;
        assert.equal(wrapDirectMessageToolbar(toolbar, channel, () => assert.fail("wrapped a non-DM toolbar")), toolbar);
    }
});

test("collapses an empty native search only after focus leaves its search box", () => {
    assert.equal(shouldCollapseEmptySearch("\u200B\n", false), true);
    assert.equal(shouldCollapseEmptySearch("from: user", false), false);
    assert.equal(shouldCollapseEmptySearch("", true), false);
});
