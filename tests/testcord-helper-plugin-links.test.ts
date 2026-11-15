/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/testcordplugins/TestcordHelper/index.tsx", import.meta.url), "utf8");

function pattern(name: string): RegExp {
    const literal = source.match(new RegExp(`const ${name} = (/(?:\\\\.|[^/])+/[a-z]+);`))?.[1];
    assert.ok(literal, `missing ${name}`);
    return Function(`return ${literal}`)();
}

const gitLab = "[BetterFolders](<https://git.testcord.dev/testcord-devs/testcord/-/tree/main/src/plugins/betterFolders/index.tsx>)";

test("TCP plugin cards recognize GitLab source links", () => {
    assert.ok(pattern("PLUGIN_LINK_PATTERN").test(gitLab));
    assert.ok(pattern("PLUGIN_CARD_MARKER_PATTERN").test(gitLab));
});

test("TCP plugin cards keep legacy repository links and prefixes", () => {
    const github = "[BetterFolders](https://github.com/TestcordDev/Testcord/tree/main/src/plugins/betterFolders/index.tsx)";
    const codeberg = "[BetterFolders](https://codeberg.org/Testcord/TestCord/src/branch/main/src/plugins/betterFolders/index.tsx)";
    assert.ok(pattern("PLUGIN_LINK_PATTERN").test(github));
    assert.ok(pattern("PLUGIN_LINK_PATTERN").test(codeberg));
    assert.ok(pattern("PLUGIN_CARD_MARKER_PATTERN").test("tcp:BetterFolders"));
});
