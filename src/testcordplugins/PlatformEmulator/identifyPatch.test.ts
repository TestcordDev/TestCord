/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function loadPatches() {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("patches: [");
    const end = source.indexOf("\n    getData(", start);
    assert.ok(start >= 0 && end > start, "Could not locate patches array in PlatformEmulator/index.tsx");
    return runInNewContext(`({${source.slice(start, end)}})`).patches as Array<{
        find: string;
        replacement: Array<{ match: RegExp; replace: string; }>;
    }>;
}

function applyReplacements(
    source: string,
    replacements: Array<{ match: RegExp; replace: string; }>
): string {
    return replacements.reduce(
        (text, { match, replace }) =>
            text.replace(new RegExp(match.source.replaceAll("\\i", String.raw`(?:[A-Za-z_$][\w$]*)`), match.flags), replace),
        source
    );
}

test("IDENTIFY patch merges the platform into the payload, not the destructuring", () => {
    const [patch] = loadPatches();
    // ponytail: Pin the observed payload shape; use LiveFix to check future Canary builds.
    const fixture = 'class Socket{_doIdentify(){let{token:l,properties:o,presence:c}=input;logger("[IDENTIFY]");let u={token:l,capabilities:1,properties:o,presence:c};return u}}';
    assert.ok(fixture.includes(patch.find));
    const code = applyReplacements(fixture, patch.replacement);
    const input = { token: "fixture", properties: { os: "Linux", system_locale: "en-US" }, presence: null };
    const platform = { browser: "Discord Android" };
    const actual = new Function("input", "logger", "$self", `${code};return new Socket()._doIdentify();`)(
        input, () => {}, { getData: () => platform, getIdentifyOverrides: () => ({}) }
    );
    assert.deepEqual(actual, { ...input, capabilities: 1, properties: { ...input.properties, ...platform } });
});

test("fast-connect patch clears window._ws, closes pre-opened socket, and skips adoption", () => {
    const [patch] = loadPatches();
    const fixture = "class Socket{_connect(){let t;let o=window._ws;if(window._ws=null,null!=o){t=o.ws}return t}_doIdentify(){}}";
    assert.ok(fixture.includes(patch.find));
    const code = applyReplacements(fixture, patch.replacement);

    const closedCodes: number[] = [];
    const fakeWindow: { _ws: { ws: { close(code: number): void; }; } | null; } = {
        _ws: {
            ws: {
                close(closeCode: number) {
                    closedCodes.push(closeCode);
                }
            }
        }
    };
    const closeFastConnect = (fc: { ws?: { close?: (code?: number) => void; }; } | null | undefined) => {
        fc?.ws?.close?.(1000);
    };

    const adopted = new Function("window", "$self", `${code};return new Socket()._connect();`)(
        fakeWindow,
        { closeFastConnect }
    );
    assert.equal(adopted, undefined);
    assert.equal(fakeWindow._ws, null);
    assert.deepEqual(closedCodes, [1000]);

    // Also verify null window._ws is handled without throwing.
    const adoptedWhenNull = new Function("window", "$self", `${code};return new Socket()._connect();`)(
        fakeWindow,
        { closeFastConnect }
    );
    assert.equal(adoptedWhenNull, undefined);
    assert.deepEqual(closedCodes, [1000]);
});

test("non-desktop platform definitions only override browser to avoid OS fingerprint mismatches", () => {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("const infos: Record<string, PlatformInfo> = {");
    const end = source.indexOf("\n};", start);
    assert.ok(start >= 0 && end > start, "Could not locate infos map in PlatformEmulator/index.tsx");
    const mapLiteral = source.slice(source.indexOf("{", start), end + 2);
    const infos = runInNewContext(`(${mapLiteral})`) as Record<string, { label: string; browser: string; os?: string; }>;

    for (const key of ["android", "mobile", "xbox", "playstation", "vr", "web"]) {
        assert.ok(infos[key], `Missing platform definition for ${key}`);
        assert.equal(infos[key].os, undefined, `Non-desktop platform "${key}" should not override os`);
        assert.ok(infos[key].browser.length > 0, `Non-desktop platform "${key}" must set browser`);
    }

    for (const key of ["windows", "linux", "macos"]) {
        assert.ok(infos[key], `Missing desktop platform definition for ${key}`);
        assert.equal(infos[key].browser, "Discord Client");
        assert.ok(typeof infos[key].os === "string" && infos[key].os.length > 0);
    }
});
