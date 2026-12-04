/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Actual-source helper exercised with plain objects only. No Discord, no network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const { test } = require("node:test");

const loaded = { exports: {} };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, "serverOverrides.ts"), "utf8"), { loader: "ts", format: "cjs" }).code, {
    module: loaded, exports: loaded.exports, console, Object, Array, Set, Map, JSON, Error
});
const { isServerOwnedBy, parseServerOverrides, ServerFeatureOverrides, serverOverrideFeatures } = loaded.exports;

test("override parsing rejects malformed input and unknown enum values", () => {
    // Objects from the vm context have a different realm's prototypes, so compare
    // through JSON rather than deepStrictEqual.
    assert.equal(JSON.stringify(parseServerOverrides("not json")), "{}");
    assert.equal(JSON.stringify(parseServerOverrides(null)), "{}");
    assert.equal(JSON.stringify(parseServerOverrides("[1,2]")), "{}");
    const parsed = parseServerOverrides(JSON.stringify({ a: "verified", b: "bogus", c: "both", "": "partner" }));
    assert.deepEqual(Object.keys(parsed), ["a", "c"]);
    assert.equal(parsed.a, "verified");
    assert.deepEqual([...serverOverrideFeatures("bogus")], []);
    assert.deepEqual([...serverOverrideFeatures("both")], ["VERIFIED", "PARTNERED"]);
});

test("ownership requires two non-empty equal ids", () => {
    assert.equal(isServerOwnedBy("1", "1"), true);
    assert.equal(isServerOwnedBy("1", "2"), false);
    assert.equal(isServerOwnedBy("", ""), false);
    assert.equal(isServerOwnedBy(undefined, "1"), false);
    assert.equal(isServerOwnedBy("1", null), false);
});

test("restores a replaced array reference and preserves external appends", () => {
    const target = { features: ["EXISTING"] };
    const original = target.features;
    const h = new ServerFeatureOverrides();
    h.apply(target, ["VERIFIED"]);
    assert.notEqual(target.features, original, "array must be replaced, not mutated in place");
    assert.deepEqual([...target.features], ["EXISTING", "VERIFIED"]);

    target.features.push("OTHER_PLUGIN"); // another consumer appends after us
    h.restoreAll();
    assert.equal(target.features, original, "exact original reference restored");
    assert.deepEqual([...original], ["EXISTING", "OTHER_PLUGIN"]);
});

test("restores an own-property descriptor that did not previously exist", () => {
    const proto = { features: ["INHERITED"] };
    const target = Object.create(proto);
    const h = new ServerFeatureOverrides();
    h.apply(target, ["PARTNERED"]);
    assert.deepEqual([...target.features], ["INHERITED", "PARTNERED"]);
    h.restoreAll();
    assert.equal(Object.hasOwn(target, "features"), false, "inherited property left inherited");
    assert.deepEqual([...target.features], ["INHERITED"]);
});

test("already-present features are not tracked, duplicates and frozen targets are safe", () => {
    const target = { features: ["VERIFIED"] };
    const h = new ServerFeatureOverrides();
    h.apply(target, ["VERIFIED"]);
    h.apply(target, ["VERIFIED", "VERIFIED"]);
    assert.deepEqual([...target.features], ["VERIFIED"]);
    h.restoreAll();
    assert.deepEqual([...target.features], ["VERIFIED"]);

    const frozen = Object.freeze({ features: Object.freeze(["X"]) });
    h.apply(frozen, ["PARTNERED"]);
    assert.deepEqual([...frozen.features], ["X"]);
    h.apply(null, ["VERIFIED"]);
    h.apply({ features: "not-a-list" }, ["VERIFIED"]);
});

test("Set targets are mutated in place and cleaned back out", () => {
    const set = new Set(["REAL"]);
    const target = { features: set };
    const h = new ServerFeatureOverrides();
    h.apply(target, ["VERIFIED", "REAL"]);
    assert.equal(target.features, set, "Set is not replaced");
    assert.deepEqual([...set].sort(), ["REAL", "VERIFIED"]);
    h.restoreAll();
    assert.deepEqual([...set], ["REAL"]);
});

test("restoreAll drains its restorers so a second call is a no-op", () => {
    const target = { features: [] };
    const h = new ServerFeatureOverrides();
    h.apply(target, ["VERIFIED"]);
    h.restoreAll();
    const after = target.features;
    h.restoreAll();
    assert.equal(target.features, after);
});
