/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateExpression } from "./evaluator";

test("palette and calc command share safe arithmetic", () => {
    assert.equal(evaluateExpression("2 + 3 * 4")?.plain, "14");
    assert.equal(evaluateExpression("(2 + 3) * 4")?.plain, "20");
    assert.equal(evaluateExpression("sqrt(81) + 1")?.plain, "10");
    assert.equal(evaluateExpression("10% of 200")?.plain, "20");
    for (const input of ["1/0", "Math.random()", "process.exit(0)", "1;alert(1)", "", "2 +"]) {
        assert.equal(evaluateExpression(input), null, input);
    }
});
