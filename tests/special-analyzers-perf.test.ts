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

const root = new URL("../src/testcordplugins/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

function evaluate(code: string, globals: Record<string, unknown> = {}) {
    return runInNewContext(transformSync(code, { loader: "ts", target: "es2022" }).code, globals);
}

test("TIFF parser stops recursive IFD cycles without losing the tag", () => {
    const source = read("MetadataViewer/parser.ts");
    const start = source.indexOf("export function parseTiffAt(");
    const end = source.indexOf("export function parseMetadata(", start);
    const globals = evaluate(`
        const EXIF_TAGS: Record<number, string> = {};
        const errors: unknown[] = [];
        const logger = { error(...args: unknown[]) { errors.push(args); } };
        ${source.slice(start, end).replace("export function", "function")}
        ({ parseTiffAt, errors });
    `);
    const { parseTiffAt, errors } = globals;
    const bytes = new ArrayBuffer(22);
    const view = new DataView(bytes);
    view.setUint16(0, 0x4949, true);
    view.setUint16(2, 0x2a, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, 1, true);
    view.setUint16(10, 0x8769, true);
    view.setUint16(12, 4, true);
    view.setUint32(14, 1, true);
    view.setUint32(18, 8, true);
    assert.deepEqual({ ...parseTiffAt(view, 0) }, { Tag_0x8769: 8 });
    assert.equal(errors.length, 0);

    const prefixed = new DataView(new ArrayBuffer(32));
    new Uint8Array(prefixed.buffer, 10).set(new Uint8Array(bytes));
    prefixed.setUint32(14, 21, true);
    assert.deepEqual({ ...parseTiffAt(prefixed, 10) }, {});
    assert.equal(errors.length, 0);

    const shared = new DataView(new ArrayBuffer(48));
    shared.setUint16(0, 0x4949, true);
    shared.setUint16(2, 0x2a, true);
    shared.setUint32(4, 8, true);
    shared.setUint16(8, 2, true);
    for (let i = 0; i < 2; i++) {
        const offset = 10 + i * 12;
        shared.setUint16(offset, i ? 0x8825 : 0x8769, true);
        shared.setUint16(offset + 2, 4, true);
        shared.setUint32(offset + 4, 1, true);
        shared.setUint32(offset + 8, 34, true);
    }
    shared.setUint16(34, 1, true);
    shared.setUint16(36, 0x0100, true);
    shared.setUint16(38, 4, true);
    shared.setUint32(40, 1, true);
    shared.setUint32(44, 1024, true);
    let childReads = 0;
    const originalGet = shared.getUint16;
    shared.getUint16 = function (offset, littleEndian) {
        if (offset === 34) childReads++;
        return originalGet.call(this, offset, littleEndian);
    };
    assert.deepEqual({ ...parseTiffAt(shared, 0) }, { Tag_0x8769: 34, Tag_0x8825: 34, Tag_0x100: 1024 });
    assert.equal(childReads, 1);
    assert.equal(errors.length, 0);
});

test("Surveillance skips unrelated voice and edit payloads without excluding server watches", () => {
    const source = read("Surveillance/index.tsx");
    for (const [name, next, payload] of [
        ["handleVoiceState", "logMessage", { userId: "other" }],
        ["logMessageUpdate", "logMessageDelete", { author: { id: "other" } }]
    ] as const) {
        const start = source.indexOf(`const ${name} =`);
        const end = source.indexOf(`const ${next} =`, start);
        const targetSet = new Set<string>();
        const serverTargetSet = new Set<string>();
        let policyReads = 0;
        const handle = evaluate(`${source.slice(start, end)}\n${name};`, {
            targetSet,
            serverTargetSet,
            settings: { store: {} },
            eventEnabled() { policyReads++; return false; }
        });
        handle(payload);
        assert.equal(policyReads, 0);
        targetSet.add("other");
        handle(payload);
        assert.equal(policyReads, 1);
        targetSet.clear();
        serverTargetSet.add("watched-server");
        handle(payload);
        assert.equal(policyReads, 2);
    }
});

test("staff ID parsing retains coverage and bounds obsolete settings snapshots", () => {
    const source = read("staffScanner/index.tsx");
    const start = source.indexOf("function parseIdSet(");
    const end = source.indexOf("function shouldFlag(", start);
    const { parseIdSet, idSetCache } = evaluate(`
        const emptyIdSet = new Set<string>();
        const idSetCache = new Map<string, Set<string>>();
        ${source.slice(start, end)}
        ({ parseIdSet, idSetCache });
    `);
    const input = "<@123456789> , 234567890; 123456789 invalid 12";
    assert.deepEqual(Array.from(parseIdSet(input)), ["123456789", "234567890"]);
    assert.equal(parseIdSet(input), parseIdSet(input));
    for (let i = 0; i < 1000; i++) parseIdSet(`${i} 123456789`);
    assert.equal(idSetCache.size, 16);
    assert.deepEqual(Array.from(parseIdSet(input)), ["123456789", "234567890"]);
    assert.equal(parseIdSet("").size, 0);
});
