/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";
import ts from "typescript";

import { SettingsStore } from "../src/shared/SettingsStore";

const filename = new URL("../src/testcordplugins/PanelLayout/index.tsx", import.meta.url);
const source = readFileSync(filename, "utf8");
const sourceFile = ts.createSourceFile(filename.pathname, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

type Handler = (arg?: unknown) => unknown;
type Assignment = { key: string; right: string; source: string; };

const assignments: Assignment[] = [];
let settingsDefinition: string | undefined;

function assignedSetting(node: ts.Node) {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    const { left } = node;
    const store = ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left) ? left.expression : null;
    if (!store || !ts.isPropertyAccessExpression(store) || store.expression.getText(sourceFile) !== "settings" || store.name.text !== "store") return;
    if (ts.isPropertyAccessExpression(left)) return { key: left.name.text, right: node.right.getText(sourceFile) };
    if (ts.isIdentifier(left.argumentExpression)) return { key: left.argumentExpression.text, right: node.right.getText(sourceFile) };
}

function visit(node: ts.Node) {
    const assignment = assignedSetting(node);
    if (assignment && (["pluginsCollapsed", "showDrawerLabel", "drawerLabelText", "key"].includes(assignment.key))) {
        let ancestor = node.parent;
        while (ancestor && !ts.isArrowFunction(ancestor)) ancestor = ancestor.parent;
        if (ancestor) assignments.push({ ...assignment, source: ancestor.getText(sourceFile) });
    }
    if (ts.isVariableDeclaration(node) && node.name.getText(sourceFile) === "settings" && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(sourceFile) === "definePluginSettings") {
        settingsDefinition = node.initializer.arguments[0].getText(sourceFile);
    }
    ts.forEachChild(node, visit);
}
visit(sourceFile);

assert.ok(settingsDefinition, "PanelLayout settings definition must be available to the harness");
assert.deepEqual(assignments.map(a => `${a.key}:${a.right}`).sort(), [
    "drawerLabelText:e.target.value",
    "key:\"\"",
    "key:dataUrl",
    "pluginsCollapsed:!settings.store.pluginsCollapsed",
    "showDrawerLabel:v",
].sort(), "the focused handlers changed; update the harness deliberately");

function evaluate<T>(source: string, sandbox: vm.Context) {
    const compiled = transformSync(`(${source})`, { loader: "tsx" }).code.trim().replace(/;$/, "");
    return vm.runInContext(compiled, sandbox) as T;
}

async function exercise(assignment: Assignment, imageKey?: "drawerImageShown" | "drawerImageHidden") {
    const settingsStore = new SettingsStore<any>({ plugins: { PanelLayout: {
        pluginsCollapsed: false,
        showDrawerLabel: false,
        drawerLabelText: "P",
        drawerImageShown: "old-image",
        drawerImageHidden: "old-image",
    } } });
    let applyCalls = 0;
    let listenerCalls = 0;
    let forceUpdateCalls = 0;
    const sandbox = vm.createContext({
        settings: { store: settingsStore.store.plugins.PanelLayout },
        apply: () => { applyCalls++; },
        forceUpdate: () => { forceUpdateCalls++; },
        pickDrawerImage: async () => "new-image",
        key: imageKey,
        OptionType: new Proxy({}, { get: (_, key) => key }),
        makeRange: () => [],
        setUserAccountAreaEnabled: () => {},
    });
    const definitions = evaluate<Record<string, { onChange(): void; }>>(settingsDefinition!, sandbox);
    const settingKey = imageKey ?? assignment.key;
    assert.equal(typeof definitions[settingKey]?.onChange, "function", `${settingKey} must retain its apply onChange listener`);
    settingsStore.addChangeListener(`plugins.PanelLayout.${settingKey}`, definitions[settingKey].onChange);
    settingsStore.addChangeListener(`plugins.PanelLayout.${settingKey}`, () => { listenerCalls++; });

    const handler = evaluate<Handler>(assignment.source, sandbox);
    if (assignment.key === "showDrawerLabel") await handler(true);
    else if (assignment.key === "drawerLabelText") await handler({ target: { value: "Q" } });
    else await handler();

    assert.equal(listenerCalls, 1, `${settingKey} onChange must run synchronously during the assignment`);
    assert.equal(applyCalls, 1, `${settingKey} must apply exactly once per interaction`);
    assert.equal(forceUpdateCalls, assignment.key === "pluginsCollapsed" ? 0 : 1, "existing rerender behavior must be preserved");
}

test("PanelLayout drawer and collapse interactions rely on their synchronous settings listener", async t => {
    for (const assignment of assignments) {
        const imageKeys = assignment.key === "key" ? ["drawerImageShown", "drawerImageHidden"] as const : [undefined];
        for (const imageKey of imageKeys) {
            await t.test(`${imageKey ?? assignment.key} ${assignment.right}`, () => exercise(assignment, imageKey));
        }
    }
});
