/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { transformSync } from "esbuild";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const root = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), "utf8");

function load(code: string, globals: Record<string, unknown> = {}) {
    const module = { exports: {} };
    runInNewContext(transformSync(code, { loader: "tsx", format: "cjs", target: "es2022" }).code, {
        module, exports: module.exports,
        require(name: string) {
            if (name === "@api/Settings") return { definePluginSettings: () => ({ store: {} }) };
            if (name === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} };
            if (name === "@webpack") return { findByPropsLazy: () => ({}) };
            if (name === "@webpack/common") return { FluxDispatcher: { subscribe() { }, unsubscribe() { } } };
            return {};
        },
        ...globals
    });
    return module.exports;
}

for (const idleSupported of [true, false]) {
    test(`TestcordAI cancels initial ${idleSupported ? "idle callback" : "timeout fallback"} on stop`, () => {
        const pending = new Map<number, () => void>();
        let next = 0;
        let queries = 0;
        const schedule = (fn: () => void) => { pending.set(++next, fn); return next; };
        const cancel = (id: number) => pending.delete(id);
        const code = source("src/testcordplugins/TestcordAI/index.tsx");
        const { default: plugin } = load(code, {
            location: { pathname: "/channels/@me" },
            document: { getElementById: () => null, querySelector: () => { queries++; return null; } },
            setInterval: () => 1, clearInterval() { },
            setTimeout: schedule, clearTimeout: cancel,
            ...(idleSupported ? { requestIdleCallback: schedule, cancelIdleCallback: cancel } : {})
        }) as { default: { start(): void; stop(): void; }; };
        plugin.start();
        assert.equal(pending.size, 1);
        plugin.stop();
        assert.equal(pending.size, 0, "disabled plugin must not retain its initial injection work");
        const before = queries;
        for (const callback of pending.values()) callback();
        assert.equal(queries, before);
        plugin.start();
        assert.equal(pending.size, 1, "restart must schedule normal injection again");
        const [id, callback] = Array.from(pending)[0];
        pending.delete(id);
        callback();
        assert.ok(queries > before, "enabled plugin must still attempt injection");
        plugin.stop();
        assert.equal(pending.size, 0);
    });
}

test("TestcordAI only reads files that fit the five attachment slots", async () => {
    const code = source("src/testcordplugins/TestcordAI/index.tsx");
    const body = code.slice(code.indexOf("    async function addFiles("), code.indexOf("    function removeAttachment("));
    const reads: string[] = [];
    let attachments = [{ name: "existing" }];
    const { addFiles } = load(body + "\nexport { addFiles };", {
        attachments,
        readFile: async (file: { name: string; }) => { reads.push(file.name); return file; },
        setAttachments: (update: (previous: { name: string; }[]) => { name: string; }[]) => { attachments = update(attachments); }
    }) as { addFiles(files: { name: string; }[]): Promise<void>; };
    await addFiles(Array.from({ length: 20 }, (_, i) => ({ name: `file-${i}` })));
    assert.equal(reads.length, 5, "files beyond the five attachment limit must not allocate base64 data URLs");
    assert.deepEqual(attachments.map(a => a.name).join(","), "existing,file-0,file-1,file-2,file-3");
});

test("vAnalyzer releases URL extraction cache when analysis stops", () => {
    const code = source("src/testcordplugins/vAnalyzer-main/autoAnalyze.ts");
    const clearState = code.slice(code.indexOf("export function clearAutoAnalyzeState"), code.indexOf("function runScan("));
    const cache = code.slice(code.indexOf("const urlExtractCache"), code.indexOf("export function extractUrlsFromEmbeds"));
    let extractions = 0;
    const { extractUrlsFromMessage, clearAutoAnalyzeState } = load(clearState + cache, {
        AUTO_ANALYZED_MESSAGE_IDS: new Map(), analyzerLimiter: { clear() { } },
        settings: { store: { ignoreMediaFiles: false, checkEmbeds: false } },
        extractUrls: () => { extractions++; return ["https://example.invalid"]; },
        isScannableUrl: () => true, MAX_URLS_PER_MESSAGE: 25
    }) as { extractUrlsFromMessage(message: { id: string; content: string; }): string[]; clearAutoAnalyzeState(): void; };
    const message = { id: "one", content: "https://example.invalid" };
    extractUrlsFromMessage(message);
    extractUrlsFromMessage(message);
    assert.equal(extractions, 1, "warm extraction remains cached");
    clearAutoAnalyzeState();
    extractUrlsFromMessage(message);
    assert.equal(extractions, 2, "stop must release URL extraction state");
});

test("vAnalyzer returns existing analysis for duplicate details", () => {
    const code = source("src/testcordplugins/vAnalyzer-main/AnalysisAccesory.tsx");
    const body = code.slice(code.indexOf("function mergeAnalysis("), code.indexOf("export function handleAnalysis("));
    const { mergeAnalysis } = load(body + "\nexport { mergeAnalysis };") as { mergeAnalysis(previous: unknown, next: unknown): { details: unknown[]; }; };
    const previous = { details: [{ type: "safe", message: "already checked" }], timestamp: 1 };
    assert.equal(mergeAnalysis(previous, previous), previous, "duplicate results must not schedule React state churn");
    assert.equal(mergeAnalysis(previous, { details: [{ type: "malicious", message: "new warning" }] }).details.length, 2);
});

test("ChatGPTWriting compiles autocorrect patterns once", () => {
    const code = source("src/testcordplugins/chatgptwriting/index.tsx");
    const snippet = code.slice(code.indexOf("const wordReplacements"), code.indexOf("const ChatGPTWritingIcon"));
    let constructions = 0;
    class CountingRegExp extends RegExp {
        constructor(...args: [string, string?]) { super(...args); constructions++; }
    }
    const { applyAutocorrect } = load(snippet + "\nexport { applyAutocorrect };", { RegExp: CountingRegExp }) as {
        applyAutocorrect(content: string): string;
    };
    assert.equal(applyAutocorrect("teh cat dont run"), "The cat don't run.");
    const afterFirst = constructions;
    assert.equal(applyAutocorrect("teh dog wont sit"), "The dog won't sit.");
    assert.equal(constructions, afterFirst, "message sends must not rebuild the autocorrect regex table");
});
