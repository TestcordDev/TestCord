/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FULLVIEW_CSP, hardenHtml, LOCKED_CSP } from "./harden";
import { isHtmlAttachment } from "./detect";

test("offline policy precedes malformed and well-formed attachment markup", () => {
    assert.match(LOCKED_CSP, /script-src 'none'/);
    assert.match(LOCKED_CSP, /connect-src 'none'/);
    assert.doesNotMatch(LOCKED_CSP, /https?:|unsafe-eval/);
    for (const input of ['<img src="https://example.com/leak"><head></head>', '<!-- <head> --><script>alert(1)</script>', '<html><head></head><body>text</body></html>']) {
        const hardened = hardenHtml(input);
        const policyAt = hardened.indexOf('http-equiv="Content-Security-Policy"');
        assert.ok(policyAt > 0 && policyAt < hardened.indexOf(input));
        assert.ok(hardened.endsWith(input + "</body></html>"));
    }
    assert.ok(hardenHtml("test", FULLVIEW_CSP).includes(FULLVIEW_CSP));
});

test("attachment gate and opaque sandbox remain intact", () => {
    assert.equal(isHtmlAttachment({ filename: "a.HTML" }), true);
    assert.equal(isHtmlAttachment({ content_type: "text/html; charset=utf-8" }), true);
    assert.equal(isHtmlAttachment({ filename: "a.png" }), false);
    const frame = readFileSync(new URL("./HtmlFrame.tsx", import.meta.url), "utf8");
    assert.match(frame, /sandbox=\{mode === "full" \? "allow-scripts" : ""\}/);
    assert.doesNotMatch(frame, /sandbox=[^\n]*allow-(same-origin|top-navigation|popups)/);
});
