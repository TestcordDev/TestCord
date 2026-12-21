/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { getRepoSourceUrl } from "../src/shared/repo.ts";

const source = readFileSync(new URL("../src/testcordplugins/TestcordHelper/index.tsx", import.meta.url), "utf8");

function readPattern(name: string): RegExp {
    const match = source.match(new RegExp(`^const ${name} = (.+);$`, "m"));
    assert.ok(match, `${name} must exist`);
    return runInNewContext(match[1]);
}

for (const [prefix, name, folder] of [
    ["tcp", "TestcordHelper", "src/testcordplugins/TestcordHelper"],
    ["plg", "TestcordHelper", "src/testcordplugins/TestcordHelper"],
    ["eqp", "BetterFolders", "src/equicordplugins/betterFolders"],
    ["vcp", "NoTrack", "src/plugins/noTrack"],
    ["tcm", "NoTrack", "src/plugins/noTrack"],
] as const) {
    test(`${prefix}: shortcuts and their generated links both qualify for plugin cards`, () => {
        const shortcut = `${prefix}:${name}`;
        const marker = readPattern("PLUGIN_CARD_MARKER_PATTERN");
        assert.ok(marker.test(shortcut));
        const aliasMatch = readPattern("PLUGIN_MATCH_PATTERN").exec(shortcut);
        assert.ok(aliasMatch);
        assert.equal(aliasMatch[1], prefix);
        assert.equal(aliasMatch[2], name);

        const url = `https://github.com/TestcordDev/TestCord/tree/main/${folder}`;
        assert.equal(getRepoSourceUrl(folder), url);
        assert.equal(getRepoSourceUrl(folder, "https://git.testcord.dev/testcord.git"), url);
        const content = `[${name}](<${url}>)`;
        assert.ok(marker.test(content), "The accessory must recognize the generated source URL");
        const linkMatch = readPattern("PLUGIN_LINK_PATTERN").exec(content);
        assert.ok(linkMatch, "The card renderer must recognize the generated source URL");
        assert.equal(linkMatch[1], name);
    });
}

test("plugin cards accept current and legacy links with or without angle brackets", () => {
    for (const base of [
        "https://git.testcord.dev/testcord-devs/testcord/-/tree/main",
        "https://github.com/TestcordDev/TestCord/tree/main",
        "https://codeberg.org/Testcord/TestCord/src/branch/main",
        "https://codeberg.org/Testcord/TestCord/tree/main",
    ]) {
        for (const brackets of [false, true]) {
            const url = `${base}/src/plugins/noTrack`;
            const content = `[NoTrack](${brackets ? `<${url}>` : url})`;
            assert.ok(readPattern("PLUGIN_CARD_MARKER_PATTERN").test(content), content);
            assert.equal(readPattern("PLUGIN_LINK_PATTERN").exec(content)?.[1], "NoTrack", content);
        }
    }
});

test("unrelated repositories and non-plugin source links do not create plugin cards", () => {
    for (const url of [
        "https://git.testcord.dev.evil.example/testcord-devs/testcord/-/tree/main/src/plugins/noTrack",
        "https://git.testcord.dev/other/testcord/-/tree/main/src/plugins/noTrack",
        "https://git.testcord.dev/testcord-devs/testcord/-/tree/main/src/utils/misc.ts",
    ]) {
        const content = `[NoTrack](<${url}>)`;
        assert.equal(readPattern("PLUGIN_LINK_PATTERN").exec(content), null, content);
    }
});
