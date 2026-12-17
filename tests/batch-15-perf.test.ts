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

test("FindReply stop releases React root, DOM and derived caches before restart", () => {
    const source = readFileSync(new URL("../src/equicordplugins/findReply/index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("    stop() {");
    const body = source.slice(start, source.indexOf("\n    },", start) + 7);
    let unmounts = 0;
    let removals = 0;
    const box = {
        root: { unmount() { unmounts++; } } as unknown,
        element: { remove() { removals++; } } as unknown,
        madeComponent: true,
        replyCache: new Map([["1", {}]]),
        hasRepliesCache: new Map([["1", true]]),
        disableStyle() {}, styles: "style"
    };
    const plugin = vm.runInNewContext(transformSync(`({${body}})`, { loader: "tsx" }).code, box);
    plugin.stop();
    assert.equal(unmounts, 1);
    assert.equal(removals, 1);
    assert.equal(box.root, null);
    assert.equal(box.element, null);
    assert.equal(box.madeComponent, false);
    assert.equal(box.replyCache.size, 0);
    assert.equal(box.hasRepliesCache.size, 0);
    plugin.stop();
    assert.equal(unmounts, 1);
});
