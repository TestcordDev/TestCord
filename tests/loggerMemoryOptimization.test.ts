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

const root = new URL("../src/", import.meta.url);
const tc = "testcordplugins/messageLoggerTestcord/";
const mle = "equicordplugins/messageLoggerEnhanced/";
function run<T>(source: string, globals: Record<string, unknown> = {}): T {
    return vm.runInNewContext(transformSync(source, { loader: "ts" }).code + "\nglobalThis;", {
        Blob, console, Map, Set, Uint8Array,
        Logger: class {},
        settings: { store: { imageCacheDir: "/fixture" } },
        ...globals
    });
}
function load<T>(file: string, exports: string[], globals: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(file, root), "utf8")
        .replace(/^import [\s\S]*? from ".*?";\r?\n/gm, "")
        .replace(/^export /gm, "")
        + `\nObject.assign(globalThis, { ${exports.join(",")} });`;
    return run<T>(source, globals);
}
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}
interface Attachment { id: string; path?: string; url?: string; proxy_url?: string; blobUrl?: string; deleted?: boolean; }
interface BlobApi {
    getAttachmentBlobUrl(attachment: Attachment): Promise<string | null | undefined>;
    clear(): void;
    blobUrlCache: Map<string, string>;
    inFlightBlobUrls: Map<string, Promise<string | null>>;
}
function blobs(enhanced: boolean, read: () => Promise<Uint8Array | null>) {
    let created = 0;
    const revoked: string[] = [];
    const clear = enhanced ? "clearAttachmentBlobUrlCache" : "clearBlobUrlCache";
    const api = load<BlobApi>(enhanced ? `${mle}utils/saveImage/index.ts` : `${tc}saveImage.ts`, [
        "getAttachmentBlobUrl", "blobUrlCache", `clear: ${clear}`, ...(enhanced ? ["inFlightBlobUrls"] : [])
    ], {
        getImage: read,
        Native: { getImageNative: read },
        URL: { createObjectURL: () => `blob:${++created}`, revokeObjectURL: (url: string) => revoked.push(url) }
    });
    return { api, revoked, created: () => created };
}
for (const enhanced of [false, true]) {
    const name = enhanced ? "Enhanced" : "Testcord";
    test(`${name} pending disk reads cannot recreate blob URLs after stop`, async () => {
        const read = deferred<Uint8Array>();
        const { api, created } = blobs(enhanced, () => read.promise);
        const pending = api.getAttachmentBlobUrl({ id: "1", path: "/fixture/1.png" });
        api.clear();
        read.resolve(new Uint8Array([1]));
        assert.equal(await pending, enhanced ? null : undefined);
        assert.equal(created(), 0);
        assert.equal(api.blobUrlCache.size, 0);
    });
    test(`${name} retains at most 128 derived URLs and revokes all on clear`, async () => {
        const { api, revoked, created } = blobs(enhanced, async () => new Uint8Array([1]));
        for (let id = 0; id < 150; id++) await api.getAttachmentBlobUrl({ id: String(id), path: `/fixture/${id}.png` });
        assert.equal(api.blobUrlCache.size, 128);
        assert.equal(revoked.length, 22);
        api.clear();
        assert.equal(api.blobUrlCache.size, 0);
        assert.equal(revoked.length, created());
    });
}
test("Enhanced concurrent reads are deduplicated", async () => {
    let reads = 0;
    const pendingRead = deferred<Uint8Array>();
    const { api, created } = blobs(true, () => { reads++; return pendingRead.promise; });
    const first = api.getAttachmentBlobUrl({ id: "1" });
    const second = api.getAttachmentBlobUrl({ id: "1" });
    pendingRead.resolve(new Uint8Array([1]));
    assert.equal(await first, await second);
    assert.equal(reads, 1);
    assert.equal(created(), 1);
    assert.equal(api.inFlightBlobUrls.size, 0);
});

test("Enhanced rejected read removes the in-flight entry", async () => {
    const failure = new Error("fixture read failed");
    const { api } = blobs(true, async () => { throw failure; });
    await assert.rejects(api.getAttachmentBlobUrl({ id: "1" }), (error: unknown) => error === failure);
    assert.equal(api.inFlightBlobUrls.size, 0);
});

test("Testcord attachment batches stop reading after cache teardown", async () => {
    const read = deferred<Uint8Array>();
    let reads = 0;
    const api = load<{ restoreAttachmentBlobs(attachments: Attachment[]): Promise<void>; clearBlobUrlCache(): void; }>(
        `${tc}saveImage.ts`, ["restoreAttachmentBlobs", "clearBlobUrlCache"],
        { Native: { getImageNative: () => { reads++; return read.promise; } }, URL: { createObjectURL: () => "blob:unexpected", revokeObjectURL() {} } }
    );
    const pending = api.restoreAttachmentBlobs([{ id: "1", path: "/fixture/1.png" }, { id: "2", path: "/fixture/2.png" }]);
    api.clearBlobUrlCache();
    read.resolve(new Uint8Array([1]));
    await pending;
    assert.equal(reads, 1);
});

test("Testcord merged caches evict all derived owners together without touching source history", () => {
    const source = readFileSync(new URL(`${tc}engine.ts`, root), "utf8");
    const block = source.slice(source.indexOf("export const mergedMessageCache"), source.indexOf("const tempClearedEditIds"))
        .replace(/^export /gm, "");
    const invalidated: string[] = [];
    const api = run<{
        cacheMergedMessage(id: string, merged: object, timestamp: number, live: object): void;
        mergedMessageCache: Map<string, object>;
        mergedEditTimestamps: Map<string, number>;
        mergedLiveMessageRefs: Map<string, object>;
    }>(block + "\nObject.assign(globalThis, {cacheMergedMessage, mergedMessageCache, mergedEditTimestamps, mergedLiveMessageRefs});", {
        invalidateMessageClassCache: (id: string) => invalidated.push(id)
    });
    const original = { editHistory: [{ content: "history kept" }] };
    api.cacheMergedMessage("0", original, 1, original);
    for (let id = 1; id <= 1100; id++) api.cacheMergedMessage(String(id), { content: id }, id, { id });
    assert.equal(api.mergedMessageCache.size, 1000);
    assert.deepEqual([...api.mergedEditTimestamps.keys()], [...api.mergedMessageCache.keys()]);
    assert.deepEqual([...api.mergedLiveMessageRefs.keys()], [...api.mergedMessageCache.keys()]);
    assert.equal(invalidated.length, 101);
    assert.equal(original.editHistory[0].content, "history kept");
});

test("Enhanced single and bulk writes cap only their in-memory mirror, not stored records", async () => {
    const source = readFileSync(new URL(`${mle}db.ts`, root), "utf8");
    const helperStart = source.indexOf("function setCachedMessage");
    const helper = source.slice(helperStart, source.indexOf("async function cacheRecord(", helperStart));
    const writers = source.slice(source.indexOf("export async function addMessageIDB"), source.indexOf("const TIMESTAMP_MIGRATION_KEY")).replace(/^export /gm, "");
    const stored = new Map<string, object>();
    const api = run<{
        addMessageIDB(message: object, status: string): Promise<void>;
        addMessagesBulkIDB(messages: object[]): Promise<void>;
        cachedMessages: Map<string, object>;
    }>("const cachedMessages = new Map();\n" + helper + writers + "\nObject.assign(globalThis, { addMessageIDB, addMessagesBulkIDB, cachedMessages });", {
        CACHED_MESSAGES_MAX: 3, stripTransientRenderState() {}, sanitizeForIDB: structuredClone, getMessageStatus: () => "EDITED",
        db: { put: async (_store: string, record: { message_id: string }) => stored.set(record.message_id, record), transaction: () => ({ store: { put: async (record: { message_id: string }) => stored.set(record.message_id, record) }, done: Promise.resolve() }) }
    });
    const message = (id: number) => ({ id: String(id), channel_id: "1", timestamp: "2026-12-16T00:00:00Z", editHistory: [{ content: `history ${id}` }] });
    for (let id = 0; id < 5; id++) await api.addMessageIDB(message(id), "EDITED");
    assert.equal(api.cachedMessages.size, 3);
    await api.addMessagesBulkIDB([message(5), message(6), message(7)]);
    assert.equal(api.cachedMessages.size, 3);
    assert.equal(stored.size, 8);
});

test("MessageLogger clears diff results and pending workers cannot refill the cache", async () => {
    const worker = deferred<unknown[]>();
    const api = load<{
        precomputeDiff(oldText: string, newText: string): unknown[];
        computeDiffAsync(oldText: string, newText: string): Promise<unknown[]>;
        getCachedDiff(oldText: string, newText: string): unknown[] | undefined;
        clearDiffCache(): void;
    }>("plugins/messageLogger/diffUtils.ts", ["precomputeDiff", "computeDiffAsync", "getCachedDiff", "clearDiffCache"], { DIFF_CACHE_MAX: 3, exec: () => worker.promise });
    api.precomputeDiff("old", "new");
    assert.ok(api.getCachedDiff("old", "new"));
    const pending = api.computeDiffAsync("before", "after");
    api.clearDiffCache();
    worker.resolve([{ type: "added", text: "after" }]);
    assert.equal((await pending).length, 1);
    assert.equal(api.getCachedDiff("old", "new"), undefined);
    assert.equal(api.getCachedDiff("before", "after"), undefined);
});
