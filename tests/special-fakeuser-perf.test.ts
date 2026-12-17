/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";
import ts from "typescript";

const root = new URL("../src/testcordplugins/FakeUserSwitcher/", import.meta.url);
function extract(file: string, names: string[]) {
    const source = readFileSync(new URL(file, root), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text));
    assert.equal(declarations.length, names.length);
    return declarations.map(node => node.getText(ast).replace(/^export /, "")).join("\n");
}

function evaluate(source: string, globals: Record<string, unknown>) {
    return runInNewContext(transformSync(source, { loader: "ts", target: "es2023" }).code, globals);
}

test("Guild preloads fetch each distinct target once without scanning saved users per guild", () => {
    const users = [{ id: "target", name: "First" }, { id: "target", name: "Second", isManual: true }, { id: "manual", isManual: true }];
    let scans = 0;
    Object.defineProperty(users, "find", { value: () => { scans++; throw new Error("Unexpected linear scan"); } });
    const loaded: string[] = [];
    evaluate(`${extract("data.ts", ["preLoadGuildTargets"])}\npreLoadGuildTargets();`, {
        getGuildIdentities: () => ({ a: "target", b: "target", c: "manual", d: "missing", e: "" }),
        getSavedUsers: () => users,
        isManualSavedIdentity: (user: { isManual?: boolean; }) => !!user.isManual,
        loadTarget: (id: string) => { loaded.push(id); return Promise.resolve(); },
        logger: { warn: (...args: unknown[]) => assert.fail(String(args)) },
    });
    assert.deepEqual(loaded, ["target"]);
    assert.equal(scans, 0);
});

test("Normalized avatar decorations keep hook dependencies stable without retaining inputs strongly", () => {
    evaluate(`const normalizedDecorations = new WeakMap();
        ${extract("cosmetics.ts", ["normalizeAvatarDecoration"])}
        const decoration = { asset: "a_asset" };
        const first = normalizeAvatarDecoration(decoration);
        assert.equal(normalizeAvatarDecoration(decoration), first);
        assert.deepEqual(first, { asset: "a_asset", skuId: "a_asset", animated: true });
        decoration.asset = "static";
        const changed = normalizeAvatarDecoration(decoration);
        assert.notEqual(changed, first);
        assert.equal(changed.asset, "static");
        assert.equal(changed.animated, false);
        assert.equal(normalizeAvatarDecoration(decoration), changed);
        decoration.asset = "";
        assert.equal(normalizeAvatarDecoration(decoration), undefined);
        assert.equal(normalizeAvatarDecoration(null), undefined);
    `, { assert, isObject: (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value) });
    const source = readFileSync(new URL("cosmetics.ts", root), "utf8");
    assert.match(source, /const normalizedDecorations = new WeakMap</);
});

test("Wrapped users invalidate across absent targets, profile replacement and Nitro edits", () => {
    const plain = { fakeNitroMonths: 0 };
    const base = { id: "me", name: "Real", isUnclaimed: () => true };
    const globals = {
        settings: { plain },
        isCurrentUser: (id: string) => id === "me",
        getActiveTargetForGuild: () => null,
        CLAIM_OVERRIDES: { claimed: true },
        mergeUser: (user: object, overrides: object) => ({ ...user, ...overrides }),
        buildOverrides: (active: { user: { name: string; }; profile: { bio: string; }; }) => ({ name: active.user.name, bio: active.profile.bio }),
        cloneWithPremium: (user: object, months: number) => ({ ...user, months }),
        assert, base, plain,
    };
    evaluate(`let wrappedUsers = new WeakMap(); let cachedManualWrap = null;
        ${extract("index.tsx", ["wrapUser", "wrapUserForManualId"])}
        const user = { name: "Fake" };
        const first = { user, profile: { bio: "First" }, isManual: true };
        const wrapped = wrapUser(base, first);
        assert.equal(wrapped.name, "Fake");
        assert.equal(wrapUser(base, first), wrapped);
        const restored = wrapUser(base, null);
        assert.equal(restored.name, "Real");
        assert.equal(restored.claimed, true);
        const second = { user, profile: { bio: "Second" }, isManual: true };
        assert.equal(wrapUser(base, second).bio, "Second");
        plain.fakeNitroMonths = 1;
        assert.equal(wrapUser(base, second).months, 1);
        plain.fakeNitroMonths = 2;
        assert.equal(wrapUser(base, second).months, 2);
        const manual = wrapUserForManualId(base, "manual", second);
        assert.equal(manual.months, 2);
        assert.equal(wrapUserForManualId(base, "manual", second), manual);
        plain.fakeNitroMonths = 3;
        assert.equal(wrapUserForManualId(base, "manual", second).months, 3);
    `, globals);
});
