/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";

const root = new URL("../", import.meta.url);
const hoverPerformanceSource = readFileSync(new URL("src/plugins/_core/hoverPerformance.ts", root), "utf8");

function loadNormalizeRawLinkCss(): (rawCss: string, linkHref: string) => string | null {
    const start = hoverPerformanceSource.indexOf("const RELATIVE_URL_RE =");
    const end = hoverPerformanceSource.indexOf("function isEligibleStylesheetLink", start);
    assert.ok(start >= 0 && end > start, "normalizeRawLinkCss block not found in hoverPerformance.ts");

    const snippet = hoverPerformanceSource.slice(start, end);
    const compiled = esbuild.transformSync(snippet, {
        loader: "ts",
        format: "cjs",
        target: "es2022",
    }).code;

    const module = { exports: {} as Record<string, unknown> };
    vm.runInNewContext(compiled, { module, exports: module.exports, URL });
    assert.equal(typeof module.exports.normalizeRawLinkCss, "function");
    return module.exports.normalizeRawLinkCss as (rawCss: string, linkHref: string) => string | null;
}

test("normalizeRawLinkCss preserves var() shorthand declarations verbatim (e.g. gradient display names)", () => {
    const normalizeRawLinkCss = loadNormalizeRawLinkCss();
    const raw =
        ".showEffect_or4Hj-.container_or4Hj- .gradient_or4Hj-{" +
        "background:linear-gradient(to bottom right,var(--custom-display-name-styles-gradient-stops));" +
        "background-clip:text;-webkit-background-clip:text;background-size:100% auto}" +
        "\n/*# sourceMappingURL=163466.71f5984e9faac7fc.css.map*/";

    const normalized = normalizeRawLinkCss(raw, "https://discord.com/assets/163466.71f5984e9faac7fc.css");
    assert.ok(normalized);
    assert.ok(normalized.includes("background:linear-gradient(to bottom right,var(--custom-display-name-styles-gradient-stops))"));
    assert.ok(normalized.includes("background-clip:text"));
    assert.ok(!normalized.includes("sourceMappingURL"));
    assert.ok(!/:\s*;/.test(normalized));
});

test("normalizeRawLinkCss strips BOM/@charset and rewrites relative url() only", () => {
    const normalizeRawLinkCss = loadNormalizeRawLinkCss();
    const raw =
        '\uFEFF@charset "UTF-8";' +
        ".a{background:url(img/bg.png)}" +
        ".b{background:url('/abs/icon.svg')}" +
        ".c{background:url(data:image/png;base64,AA==)}" +
        ".d{background:url(https://cdn.discordapp.com/x.png)}";

    const normalized = normalizeRawLinkCss(raw, "https://discord.com/assets/chunk.css");
    assert.ok(normalized);
    assert.ok(!normalized.includes("@charset"));
    assert.ok(normalized.includes("url(https://discord.com/assets/img/bg.png)"));
    assert.ok(normalized.includes("url('/abs/icon.svg')"));
    assert.ok(normalized.includes("url(data:image/png;base64,AA==)"));
    assert.ok(normalized.includes("url(https://cdn.discordapp.com/x.png)"));
});

test("normalizeRawLinkCss skips @import, @layer, and empty sheets", () => {
    const normalizeRawLinkCss = loadNormalizeRawLinkCss();
    assert.equal(normalizeRawLinkCss('@import url("other.css"); .a{color:red}', "https://discord.com/assets/a.css"), null);
    assert.equal(normalizeRawLinkCss("@layer base { .a{color:red} }", "https://discord.com/assets/a.css"), null);
    assert.equal(normalizeRawLinkCss("   \n\t  ", "https://discord.com/assets/a.css"), null);
    assert.equal(normalizeRawLinkCss("/*# sourceMappingURL=a.css.map*/", "https://discord.com/assets/a.css"), null);
});

test("hoverPerformance stylesheet consolidation avoids CSSRule.cssText and uses force-cache raw fetches", () => {
    const codeOnly = hoverPerformanceSource.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!codeOnly.includes(".cssText"), "hoverPerformance.ts must not serialize stylesheets via CSSRule.cssText");
    assert.ok(codeOnly.includes('cache: "force-cache"'), "hoverPerformance.ts must read cached raw CSS via force-cache");
});
