/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchArtifact, MAX_HTML_BYTES } from "./fetchArtifact";

test("attachment fetch accepts Discord HTTPS only and never sends credentials", async () => {
    const signal = new AbortController().signal;
    let requests = 0;
    const request: typeof fetch = async (url, options) => {
        requests++;
        assert.equal(url, "https://cdn.discordapp.com/attachments/a/file.html");
        assert.equal(options?.credentials, "omit");
        assert.equal(options?.redirect, "error");
        assert.equal(options?.signal, signal);
        return new Response("<h1>hello</h1>");
    };
    assert.equal(await fetchArtifact("https://cdn.discordapp.com/attachments/a/file.html", signal, request), "<h1>hello</h1>");
    for (const url of ["https://evil.example/", "http://cdn.discordapp.com/a", "https://cdn.discordapp.com.evil.example/", "https://user:pass@cdn.discordapp.com/a", "file:///etc/passwd"]) {
        await assert.rejects(fetchArtifact(url, signal, request));
    }
    assert.equal(requests, 1);
});

test("oversized declared and streaming bodies are refused", async () => {
    const signal = new AbortController().signal;
    await assert.rejects(fetchArtifact("https://cdn.discordapp.com/a", signal, async () => new Response("small", { headers: { "content-length": String(MAX_HTML_BYTES + 1) } })), /preview limit/);
    let cancelled = false;
    const stream = new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(MAX_HTML_BYTES + 1)); },
        cancel() { cancelled = true; }
    });
    await assert.rejects(fetchArtifact("https://cdn.discordapp.com/a", signal, async () => new Response(stream)), /preview limit/);
    assert.equal(cancelled, true);
});
