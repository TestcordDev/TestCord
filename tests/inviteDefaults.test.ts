/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

import { canonicalizeMatch, canonicalizeReplace, wrapFactorySource } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

const path = new URL("../src/testcordplugins/inviteDefaults/index.tsx", import.meta.url);
const source = ts.createSourceFile(path.pathname, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let patch: Patch;
function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "patches") {
        [patch] = vm.runInNewContext(node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
}
visit(source);

function apply(input: string, replacements = [patch.replacement].flat()) {
    for (const replacement of replacements) {
        const match = canonicalizeMatch(replacement.match);
        assert.ok(typeof match !== "string");
        assert.equal([...input.matchAll(new RegExp(match.source, "g"))].length, 1, String(match));
        assert.equal(typeof replacement.replace, "string");
        input = input.replace(match, canonicalizeReplace(replacement.replace as string, "plugin"));
    }
    return input;
}

// Compact initializer from Canary 690774 module 137811, plus the older supported form.
for (const [age, temporary] of [
    ["ev??G??et", "eI??!1"],
    ["null!=(a=null!=ev?ev:G)?a:et.value", "null!=eI&&eI"]
]) {
    test(`InviteDefaults preserves configured values for ${age}`, () => {
        const input = `({maxAge:${age},savedMaxAge:1,maxUses:null!=ex&&0!==ex?ex:e3.value,temporary:${temporary},networkError:void 0})`;
        const patched = apply(input);
        for (const store of [
            { inviteDuration: 0, maxUses: 0, temporaryMembership: false },
            { inviteDuration: 3600, maxUses: 5, temporaryMembership: true }
        ]) {
            const result = vm.runInNewContext(patched, { plugin: { settings: { store } } });
            assert.equal(result.maxAge, store.inviteDuration);
            assert.equal(result.maxUses, store.maxUses);
            assert.equal(result.temporary, store.temporaryMembership);
            assert.equal(result.savedMaxAge, 1);
            assert.equal(result.networkError, undefined);
        }
    });
}

test("InviteDefaults applies all replacements to the captured full factory", { skip: !process.env.DISCORD_PATCH_MODULE_DIR }, () => {
    const directory = process.env.DISCORD_PATCH_MODULE_DIR;
    const raw = readFileSync(`${directory}/mod-137811.js`, "utf8");
    assert.ok(raw.includes(patch.find as string));
    assert.doesNotThrow(() => new vm.Script(wrapFactorySource(apply(raw))));

    const live = JSON.parse(readFileSync(`${directory}/live-before.json`, "utf8"));
    const oldMatches = live.plugins.InviteDefaults.patches[0].replacement.map(({ match }: { match: string; }) => {
        const regex = canonicalizeMatch(new RegExp(match.slice(1, -1)));
        return [...raw.matchAll(new RegExp(regex.source, "g"))].length;
    });
    assert.deepEqual(oldMatches, [0, 1, 0], "Captured running patches reproduce both noEffect failures");
    const symbols = live.modules["137811"].symbols;
    const cumulative = symbols.find((symbol: { key: string; }) => symbol.key === "Symbol(WebpackPatcher.patchedSource)").value;
    assert.ok(cumulative.includes('Vencord.Plugins.plugins["InviteDefaults"].settings.store.maxUses'));
    // maxUses already applied in the running client; repair only the two misses.
    const replacements = [patch.replacement].flat();
    assert.doesNotThrow(() => new vm.Script(wrapFactorySource(apply(cumulative, [replacements[0], replacements[2]]))));
});
