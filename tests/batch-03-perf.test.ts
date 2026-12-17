/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchAttachment } from "../src/testcordplugins/FileConverter/native";

test("attachment assembly copies chunks once into an independent Uint8Array", async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
    const originalFetch = globalThis.fetch;
    const originalConcat = Buffer.concat;
    let cancelled = false;
    globalThis.fetch = async () => ({
        ok: true,
        headers: new Headers(),
        body: {
            getReader: () => ({
                read: async () => chunks.length ? { value: chunks.shift(), done: false } : { done: true },
                cancel: async () => { cancelled = true; }
            })
        }
    }) as Response;
    Buffer.concat = () => { throw new Error("Unexpected intermediate concatenation"); };
    try {
        const result = await fetchAttachment(null, "https://cdn.discordapp.com/attachments/test", 10);
        assert.equal(Object.getPrototypeOf(result), Uint8Array.prototype);
        assert.deepEqual([...result], [1, 2, 3, 4, 5]);
        assert.equal(cancelled, true);
        await assert.rejects(fetchAttachment(null, "https://example.com/test", 10), /Only Discord/);
    } finally {
        globalThis.fetch = originalFetch;
        Buffer.concat = originalConcat;
    }
});
