/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { cloneWithDescriptors } from "./cloneWithDescriptors";

test("a clone keeps non-enumerable own methods so isProvisional still works", () => {
    // Mirrors Discord: hasFlag lives only on the INSTANCE as a non-enumerable
    // property, isProvisional lives on the prototype and calls this.hasFlag.
    class Flagged {
        id = "";
        get isProvisional(): boolean { return (this as any).hasFlag(2); }
    }
    const user = new Flagged();
    user.id = "1";
    Object.defineProperty(user, "hasFlag", { value: (flag: number) => flag === 2, enumerable: false });

    const clone = cloneWithDescriptors(user, { id: "2", username: "x" }) as Flagged & { username: string; };
    assert.equal(clone.id, "2");
    assert.equal(clone.username, "x");
    assert.equal(clone.isProvisional, true, "isProvisional must still find hasFlag");
    assert.equal(Object.keys(clone).includes("hasFlag"), false, "hasFlag stays non-enumerable");
    assert.equal(Object.getPrototypeOf(clone), Flagged.prototype);

    const spread = Object.assign(Object.create(Object.getPrototypeOf(user)), user);
    assert.equal(typeof (spread as any).hasFlag, "undefined", "Object.assign is what dropped it");
});
