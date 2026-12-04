/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("IDENTIFY patch merges the platform into the payload, not the destructuring", () => {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("patches: [");
    const end = source.indexOf("\n    getData() {", start);
    assert.ok(start >= 0 && end > start);
    const [patch] = runInNewContext(`({${source.slice(start, end)}})`).patches as Array<{
        find: string;
        replacement: Array<{ match: RegExp; replace: string; }>;
    }>;
    // ponytail: Pin the observed payload shape; use LiveFix to check future Canary builds.
    const fixture = 'class Socket{_doIdentify(){let{token:l,properties:o,presence:c}=input;logger("[IDENTIFY]");let u={token:l,capabilities:1,properties:o,presence:c};return u}}';
    assert.ok(fixture.includes(patch.find));
    const code = patch.replacement.reduce((text, { match, replace }) =>
        text.replace(new RegExp(match.source.replaceAll("\\i", String.raw`(?:[A-Za-z_$][\w$]*)`), match.flags), replace), fixture);
    const input = { token: "fixture", properties: { os: "Linux", system_locale: "en-US" }, presence: null };
    const platform = { os: "Windows", browser: "Discord Client" };
    const actual = new Function("input", "logger", "$self", `${code};return new Socket()._doIdentify();`)(
        input, () => {}, { getData: () => platform, getIdentifyOverrides: () => ({}) }
    );
    assert.deepEqual(actual, { ...input, capabilities: 1, properties: { ...input.properties, ...platform } });
});
