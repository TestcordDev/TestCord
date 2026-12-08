/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";

const file = new URL("../src/plugins/showMeYourName/index.tsx", import.meta.url);
const source = ts.createSourceFile(file.pathname, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function isHookCall(call: ts.CallExpression): boolean {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return /^use[A-Z]/.test(callee.text) || callee.text === "wrapEmojis";

    if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "wrapEmojis") return true;
        if (ts.isIdentifier(callee.expression) && callee.expression.text === "settings" && callee.name.text === "use") return true;
        return /^use[A-Z]/.test(callee.name.text);
    }

    return false;
}

function collect(node: ts.Node, visit: (node: ts.Node) => void) {
    visit(node);
    ts.forEachChild(node, child => collect(child, visit));
}

function namedFunction(name: string): ts.Node {
    let found: ts.Node | undefined;
    collect(source, node => {
        if (found) return;
        if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodDeclaration(node))
            && node.name && ts.isIdentifier(node.name) && node.name.text === name) found = node;
    });
    assert.ok(found, `missing ${name}`);
    return found;
}

// A function that calls hooks must declare every hook before its first early return.
// renderUsername gates disabled surfaces and unresolved authors with `return [null, null, null]`,
// and those gates flip between renders on the same component instance when a message author is not
// in UserStore yet. Hooks below a gate then register only on some renders, which shifts React's hook
// slots and crashes the following Discord useMemo with "Cannot read properties of undefined (reading 'length')".
function assertHooksPrecedeReturns(name: string) {
    const fn = namedFunction(name);
    let firstReturn = Infinity;
    const lateHooks: string[] = [];

    collect(fn, node => {
        if (ts.isReturnStatement(node) && node.pos < firstReturn) firstReturn = node.pos;

        if (ts.isCallExpression(node) && isHookCall(node)) {
            const text = node.expression.getText(source);
            const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
            if (node.getStart(source) > firstReturn) lateHooks.push(`${text} at line ${line}`);
        }
    });

    assert.deepEqual(lateHooks, [], `${name} calls hooks after an early return`);
}

test("ShowMeYourName runs every hook before its surface and author gates", () => {
    assertHooksPrecedeReturns("renderUsername");
    assertHooksPrecedeReturns("getMessageName");
});

test("emoji wrapping lives in its own component so it cannot shift the name renderer's hook order", () => {
    const body = namedFunction("renderUsername").getText(source);
    assert.equal(body.includes("wrapEmojis("), false, "renderUsername must not call the useMemo-based wrapEmojis hook");
    assert.equal(namedFunction("WrappedEmojiText").getText(source).includes("wrapEmojis("), true);
});
