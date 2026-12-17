/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { queryDoH } from "../src/main/privacy/dohWire.ts";
import { loadModule } from "./updaterHarness.ts";

for (const contentType of ["application/dns-message", "application/dns-json"]) {
    test(`DoH timeout aborts a stalled ${contentType} response body`, async () => {
        let signal: AbortSignal | undefined;
        const result = queryDoH(async (_url, init) => {
            signal = init?.signal ?? undefined;
            return new Response(new ReadableStream({
                start(controller) {
                    signal?.addEventListener("abort", () => controller.error(new Error("Body aborted")), { once: true });
                }
            }), { headers: { "content-type": contentType } });
        }, "https://resolver.example/dns-query", "discord.com", 20);
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        try {
            const outcome = await Promise.race([
                result.then(() => "resolved", () => "aborted"),
                new Promise<string>(resolve => { watchdog = setTimeout(() => resolve("still reading"), 250); })
            ]);
            assert.equal(outcome, "aborted");
            assert.equal(signal?.aborted, true);
        } finally {
            clearTimeout(watchdog);
        }
    });
}

test("DoH fallback cancels discarded bodies and preserves JSON answers", async () => {
    const urls: string[] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    let cancellations = 0;
    const ip = await queryDoH(async (url, init) => {
        urls.push(url);
        signals.push(init?.signal);
        if (urls.length < 3) {
            return new Response(new ReadableStream({ cancel() { cancellations++; } }), { status: 415 });
        }
        return Response.json({ Answer: [{ data: "104.16.132.229" }] });
    }, "https://resolver.example/dns-query", "discord.com", 1000);
    assert.equal(ip, "104.16.132.229");
    assert.equal(cancellations, 2);
    assert.match(urls[1], /\?dns=/);
    assert.match(urls[2], /\?name=discord.com&type=A$/);
    assert.ok(signals.every(signal => signal && !signal.aborted));
});

test("a stale diagnostic run cannot clear the next run's abort controller", async () => {
    const pending: Array<(value: null) => void> = [];
    const { dnsResolver: resolver } = loadModule<typeof import("../src/main/privacy/dnsResolver.ts")>("main/privacy/dnsResolver.ts", {
        electron: {
            app: { isReady: () => true, configureHostResolver() { }, on() { } },
            net: { fetch: async () => { throw new Error("unused"); } }
        },
        "../utils/constants": { SETTINGS_DIR: "/nonexistent" },
        "./dohWire": {
            buildDnsQuery: () => Buffer.alloc(0),
            parseDnsAnswer: () => null,
            queryDoH: () => new Promise<null>(resolve => pending.push(resolve))
        }
    }, { clearTimeout, AbortController, console });

    const tick = () => new Promise<void>(resolve => setImmediate(resolve));
    const resolveNext = () => {
        const resolve = pending.shift();
        if (!resolve) throw new Error("Missing pending query");
        resolve(null);
    };

    const first = resolver.runDiagnostic("doh");
    resolver.stopDiagnostic();
    const second = resolver.runDiagnostic("doh");

    resolveNext();
    await tick();
    resolver.stopDiagnostic();

    resolveNext();
    await tick();
    assert.equal(pending.length, 0, "second diagnostic kept querying after stopDiagnostic()");
    await Promise.all([first, second]);
});
