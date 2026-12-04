/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { pickConfiguredStreamRegion } from "./stream-region";

test("configured stream region overrides the fallback; automatic keeps it", () => {
    assert.equal(pickConfiguredStreamRegion("us-east", "fallback"), "us-east");
    assert.equal(pickConfiguredStreamRegion("", "fallback"), "fallback");
    assert.equal(pickConfiguredStreamRegion("   ", "fallback"), "fallback");
    assert.equal(pickConfiguredStreamRegion(undefined, "fallback"), "fallback");
    assert.equal(pickConfiguredStreamRegion("us-east", null), "us-east");
    assert.equal(pickConfiguredStreamRegion("", null), null);
});
