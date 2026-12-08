/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { shouldHideDmSidebar, shouldToggleDmSidebar } from "./dmSidebar";

test("DM shortcut is opt-in, private-only, and leaves editing and modified combos alone", () => {
    const event = { code: "KeyB", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, repeat: false, defaultPrevented: false };
    assert.equal(shouldToggleDmSidebar(event, true, true, false), true);
    assert.equal(shouldToggleDmSidebar({ ...event, ctrlKey: false, metaKey: true }, true, true, false), true);
    assert.equal(shouldToggleDmSidebar(event, false, true, false), false);
    assert.equal(shouldToggleDmSidebar(event, true, false, false), false);
    assert.equal(shouldToggleDmSidebar(event, true, true, true), false);
    for (const key of ["repeat", "shiftKey", "altKey", "defaultPrevented"] as const) {
        assert.equal(shouldToggleDmSidebar({ ...event, [key]: true }, true, true, false), false);
    }
});

test("full hiding never changes guild sidebars or an expanded private sidebar", () => {
    assert.equal(shouldHideDmSidebar(true, true, true), true);
    assert.equal(shouldHideDmSidebar(false, true, true), false);
    assert.equal(shouldHideDmSidebar(true, false, true), false);
    assert.equal(shouldHideDmSidebar(true, true, false), false);
});
