/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// These three hot-path regressions were reintroduced by upstream merges more than once
// and each one costs a frame per keystroke or a settings scan per read. Pin them.

test("chat bar buttons do not re-run factories when the draft toggles", () => {
    const source = read("src/api/ChatButtons.tsx");
    const deps = source.match(/const buttons = useMemo\([\s\S]*?,\s*\[([^\]]*)\]\s*\)/);
    assert.ok(deps, "chat bar useMemo deps not found");
    assert.doesNotMatch(deps[1], /props\.disabled/);
    assert.doesNotMatch(deps[1], /props\.isEmpty/);
    assert.doesNotMatch(deps[1], /attachments/);
});

test("message popover does not subscribe to global settings changes", () => {
    const source = read("src/api/MessagePopover.tsx");
    assert.doesNotMatch(source, /settingsTick/);
    assert.doesNotMatch(source, /addGlobalChangeListener/);
});

test("plugin settings plain getter stays constant-time without a migration loop", () => {
    const source = read("src/api/Settings.ts");
    const plain = source.match(/get plain\(\)\s*\{[\s\S]*?\n {8}\},/);
    assert.ok(plain, "plain getter not found");
    assert.doesNotMatch(plain[0], /\b(?:for|while)\s*\(/);
    assert.match(plain[0], /const name = definedSettings\.pluginName;/);
    assert.match(plain[0], /PlainSettings\.plugins\[name\]/);
});

test("always-rendered backpack buttons use stable settings key arrays", () => {
    const source = read("src/testcordplugins/Backpack/index.tsx");
    assert.doesNotMatch(source, /settings\.use\(\[/);
});
