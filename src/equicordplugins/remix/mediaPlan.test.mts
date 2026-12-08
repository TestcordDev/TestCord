/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";

import { claimUpload, createUploadDecision, planImageExport, planTrimRange } from "./mediaPlan";

type Fixture = { name: string; type: string; };
const file = (name: string, type = "image/png"): Fixture => ({ name, type });
const target = file("edit.png");
const other = file("other.png");
const action = { type: "UPLOAD_ATTACHMENT_ADD_FILES", draftType: 1, files: [target, other] };
const claimed = claimUpload<Fixture>(action, 1, value => value.type.startsWith("image/"), new Set());
assert.equal(claimed?.target, target);
assert.deepEqual(claimed?.files, [target, other]);
assert.equal(claimUpload<Fixture>({ ...action, draftType: 2 }, 1, () => true, new Set()), null);

const delivered: unknown[][] = [];
let cleanups = 0;
const decision = createUploadDecision(claimed!, files => { delivered.push(files); }, () => cleanups++);
assert.equal(decision.cancel(), true);
assert.equal(decision.sendOriginal(), false);
assert.equal(delivered.length, 0);
assert.equal(cleanups, 1);
const failedDelivery = createUploadDecision(claimed!, files => {
    if (delivered.length === 0) {
        delivered.push([]); // record the failed attempt so the fallback can succeed
        throw new Error("dispatch failed");
    }
    delivered.push(files);
}, () => cleanups++);
assert.equal(failedDelivery.sendEdited(file("replacement.png")), true);
assert.deepEqual(delivered, [[], [target, other]]);
assert.equal(cleanups, 2);

assert.deepEqual(planTrimRange(10, -1, 2.01, 30), { start: 0, end: 2.01, startFrame: 0, endFrame: 61 });
assert.throws(() => planTrimRange(10, 5, 5));
assert.deepEqual(planImageExport(100, 50, 200, undefined, "contain", "image/webp", 0.8, 12), {
    width: 200, height: 50, layout: "contain", format: "image/webp", quality: 0.8, censorBlock: 12
});
assert.throws(() => planImageExport(0, 50, undefined, undefined, "stretch", "image/png", 1, 8));
console.log("mediaPlan: upload claim/cancel/failure, trim ranges, and export validation passed");
