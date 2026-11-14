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
import lodash from "lodash";

interface RecordStore {
    put(value: unknown): Promise<unknown>;
}

function harness() {
    const source = readFileSync(new URL("../src/testcordplugins/messageLoggerTestcord/db.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/^export /gm, "") + "\nglobalThis.putRecord = putRecord;";
    const sandbox = { Error, lodash, Date, RegExp, ArrayBuffer, Blob, File, Map, Set, WeakSet };
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source, { loader: "ts" }).code, sandbox);
    return (sandbox as typeof sandbox & { putRecord(store: RecordStore, record: unknown): Promise<unknown>; }).putRecord;
}

test("retries synchronous IndexedDB clone errors without mutating cached records", async () => {
    const putRecord = harness();
    const ordinal = (value: number) => `${value}th`;
    const record = {
        message_id: "message",
        message: { editHistory: [{ timestamp: { ordinal }, embeds: [{ title: "Original" }] }] }
    };
    const writes: unknown[] = [];
    const store: RecordStore = {
        put(value) {
            writes.push(value);
            const saved = structuredClone(value);
            return Promise.resolve(saved);
        }
    };

    const saved = await putRecord(store, record);
    assert.equal(writes.length, 2);
    assert.deepEqual(saved, {
        message_id: "message",
        message: { editHistory: [{ timestamp: {}, embeds: [{ title: "Original" }] }] }
    });
    assert.equal(record.message.editHistory[0].timestamp.ordinal, ordinal);
    assert.notEqual(writes[1], record);
});

test("also retries rejected clone errors and cleans nested collections", async () => {
    const putRecord = harness();
    const helper = () => undefined;
    const record = { message: { values: [helper, "kept"], map: new Map([["bad", helper]]), set: new Set([helper, "kept"]) } };
    let attempts = 0;
    const store: RecordStore = {
        put(value) {
            attempts++;
            if (attempts === 1) return Promise.reject(new DOMException("Cannot clone", "DataCloneError"));
            return Promise.resolve(structuredClone(value));
        }
    };

    const saved = await putRecord(store, record) as typeof record;
    assert.equal(attempts, 2);
    assert.deepEqual(saved.message.values, ["kept"]);
    assert.equal(saved.message.map.size, 0);
    assert.deepEqual([...saved.message.set], ["kept"]);
    assert.equal(record.message.values.length, 2);
    assert.equal(record.message.map.get("bad"), helper);
    assert.equal(record.message.set.has(helper), true);
});

test("does not retry unrelated IndexedDB failures", async () => {
    const putRecord = harness();
    const error = new DOMException("Transaction is inactive", "TransactionInactiveError");
    let attempts = 0;
    await assert.rejects(putRecord({
        put() {
            attempts++;
            throw error;
        }
    }, { message_id: "message" }), value => value === error);
    assert.equal(attempts, 1);
});

test("propagates a failed retry instead of silently losing the record", async () => {
    const putRecord = harness();
    const error = new DOMException("Cannot clone", "DataCloneError");
    let attempts = 0;
    await assert.rejects(putRecord({
        put() {
            attempts++;
            throw error;
        }
    }, { message_id: "message" }), value => value === error);
    assert.equal(attempts, 2);
});
