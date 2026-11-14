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

test("does not resolve permissions during plugin import and still decodes them at runtime", () => {
    let ready = false;
    let reads = 0;
    const permissions = new Proxy({ ADMINISTRATOR: 8n, MANAGE_GUILD: 32n }, {
        ownKeys(target) {
            reads++;
            assert.ok(ready, "Permissions were accessed before webpack was ready");
            return Reflect.ownKeys(target);
        }
    });
    const util = readFileSync(new URL("../src/testcordplugins/serverDiff/util.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/^export /gm, "");
    const lazy = readFileSync(new URL("../src/utils/lazy.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/^export /gm, "");
    const timers: Array<() => void> = [];
    const sandbox = { PermissionsBits: permissions, setTimeout: (callback: () => void) => timers.push(callback) };
    vm.createContext(sandbox);
    vm.runInContext(transformSync(`${lazy}\n${util}\nglobalThis.permsIn = permsIn;`, { loader: "ts" }).code, sandbox);
    assert.equal(reads, 0);
    for (const callback of timers) callback();
    ready = true;
    const permsIn = (sandbox as typeof sandbox & { permsIn(bits: bigint): string[]; }).permsIn;
    assert.deepEqual(Array.from(permsIn(40n)), ["ADMINISTRATOR", "MANAGE_GUILD"]);
    assert.deepEqual(Array.from(permsIn(8n)), ["ADMINISTRATOR"]);
    assert.equal(reads, 1);
});
