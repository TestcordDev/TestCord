/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { type StatusSession, transitionStatus } from "./statusSession";
const empty: StatusSession = { saved: null, applied: null, active: false };

test("game and voice activation share one restoration session", () => {
    const entered = transitionStatus(empty, "online", true, "dnd");
    assert.equal(entered.status, "dnd");
    assert.equal(entered.state.saved, "online");
    const stillActive = transitionStatus(entered.state, "dnd", true, "dnd");
    assert.equal(stillActive.status, null);
    assert.equal(stillActive.state.saved, "online");
    assert.equal(transitionStatus(stillActive.state, "dnd", false, "dnd").status, "online");
});

test("manual override and initially invisible presence are never overwritten", () => {
    const entered = transitionStatus(empty, "online", true, "dnd");
    const manual = transitionStatus(entered.state, "idle", true, "dnd");
    assert.equal(manual.status, null);
    assert.equal(transitionStatus(manual.state, "idle", false, "dnd").status, null);
    assert.equal(transitionStatus(empty, "invisible", true, "dnd").status, null);
    assert.equal(transitionStatus(empty, "dnd", true, "dnd").state.saved, null);
});
