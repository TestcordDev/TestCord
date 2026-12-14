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

import { rewriteDiscordSelector } from "../src/utils/css";
import { canonicalizeMatch } from "../src/utils/patches";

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
    vm.runInNewContext(compiled, { module, exports: module.exports, URL, rewriteDiscordSelector });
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

test("normalizeRawLinkCss strips :has() rules in raw CSS text while preserving app-region, strings, and nested rules", () => {
    const normalizeRawLinkCss = loadNormalizeRawLinkCss();
    const raw =
        ".keep{content:\":has(.fake) { }\";color:red}" +
        ".chat:has(.typing){contain:layout}" +
        ".titlebar:has(.overlay){-webkit-app-region:drag}" +
        "@media (min-width:600px){.ok{display:flex}.drop:has(.x){opacity:0}.drag:has(.y){app-region:no-drag}}" +
        ".nested{color:blue;&:has(.z){display:none}padding:4px}";

    const normalized = normalizeRawLinkCss(raw, "https://discord.com/assets/chunk.css");
    assert.ok(normalized);
    assert.ok(normalized.includes('.keep{content:":has(.fake) { }";color:red}'));
    assert.ok(!normalized.includes(".chat:has(.typing)"));
    assert.ok(normalized.includes(".titlebar:has(.overlay){-webkit-app-region:drag}"));
    assert.ok(normalized.includes(".ok{display:flex}"));
    assert.ok(!normalized.includes(".drop:has(.x)"));
    assert.ok(normalized.includes(".drag:has(.y){app-region:no-drag}"));
    assert.ok(normalized.includes(".nested{color:blue;padding:4px}"));
    assert.ok(!normalized.includes("&:has(.z)"));
});

test("consolidation retains the tab, quest focus and loading indicators without :has()", () => {
    const normalize = loadNormalizeRawLinkCss();
    const raw = ".tabs_a:has(.trailButton_b)>:not(.trailButton_b){color:red}"
        + ".withQuestHomeHeroContent_q:has(:focus-visible) svg{outline:0}"
        + "@media screen{.skeletonCell_s:has([data-expression-loading]) img{opacity:0}}"
        + ".drop:has(.typing){color:blue}";
    const css = normalize(raw, "https://discord.com/assets/chunk.css") ?? "";
    assert.match(css, /\.tabs_a\s*>\s*:not\(\.trailButton_b\)\{color:red\}/);
    assert.ok(css.includes(".withQuestHomeHeroContent_q a:focus-visible svg{outline:0}"));
    assert.ok(css.includes("@media screen{.skeletonCell_s img[data-expression-loading]{opacity:0}}"));
    assert.ok(!css.includes(":has("));
});

test("hoverPerformance stylesheet consolidation avoids CSSRule.cssText and uses force-cache raw fetches", () => {
    const codeOnly = hoverPerformanceSource.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!codeOnly.includes(".cssText"), "hoverPerformance.ts must not serialize stylesheets via CSSRule.cssText");
    assert.ok(codeOnly.includes('cache: "force-cache"'), "hoverPerformance.ts must read cached raw CSS via force-cache");
});

test("profile layout corrections mark the modal and tab strip, not the Board scroller", () => {
    const definition = /find: 'parentComponent:"UserProfileModalV2"',\s*group: true,\s*replacement: (\[[\s\S]*?\n\s*\]),/.exec(hoverPerformanceSource);
    assert.ok(definition);
    const replacements = vm.runInNewContext(definition[1]) as Array<{ match: RegExp; replace: string; }>;
    let source = 'function render(e){return(0,j.jsxs)("dialog",{hideShadow:!0,className:c()(k.root,{[k.privateBanner]:e?.private===!0}),transitionState:1,"aria-labelledby":"profile",parentComponent:"UserProfileModalV2",children:[(0,j.jsx)("span",{location:"UserProfileModalV2Tabs"}),(0,j.jsx)(x.Thin,{orientation:"horizontal",className:k.tabs}),(0,j.jsx)(x.Thin,{className:k.board})]})}';
    for (const { match, replace } of replacements) {
        const pattern = canonicalizeMatch(match);
        assert.equal([...source.matchAll(new RegExp(pattern.source, "g"))].length, 1, String(match));
        source = source.replace(pattern, replace);
    }

    const jsx = (_: string, props: unknown) => props;
    const render = vm.runInNewContext(`${source};render`, {
        j: { jsx, jsxs: jsx },
        c: () => (marker: string, native: string, flags: Record<string, boolean>) => [marker, native, ...Object.keys(flags).filter(key => flags[key])].join(" "),
        k: { root: "native-dialog", privateBanner: "private-banner", tabs: "native-tabs", board: "native-board" },
        x: { Thin: "scroller" }
    }) as (props: { private: boolean; }) => { className: string; children: Array<Record<string, string>>; };
    const modal = render({ private: true });
    assert.equal(modal.className, "vc-hover-performance-profile-modal native-dialog private-banner");
    assert.equal(modal.children[1].className, "native-tabs");
    assert.equal(modal.children[1]["data-vc-hover-performance-profile-tabs"], "");
    assert.equal(modal.children[2].className, "native-board");
    assert.ok(!Object.hasOwn(modal.children[2], "data-vc-hover-performance-profile-tabs"));
});

test("resolveAndDetachDuplicateLink notifies Rspack load handler before removing duplicate <link>", () => {
    const start = hoverPerformanceSource.indexOf("function resolveAndDetachDuplicateLink");
    const end = hoverPerformanceSource.indexOf("function detachMergedLink", start);
    assert.ok(start >= 0 && end > start, "resolveAndDetachDuplicateLink not found");

    const compiled = esbuild.transformSync(
        hoverPerformanceSource.slice(start, end) + "\nmodule.exports = { resolveAndDetachDuplicateLink };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;

    const module = { exports: {} as { resolveAndDetachDuplicateLink?: (link: any) => void; } };
    vm.runInNewContext(compiled, { module, exports: module.exports, Event });
    const fn = module.exports.resolveAndDetachDuplicateLink!;

    const events: string[] = [];
    const fakeLink = {
        isConnected: true,
        disabled: false,
        dataset: {} as Record<string, string>,
        onload() { events.push("onload"); },
        hasAttribute(name: string) { return name === "data-rspack-loading"; },
        dispatchEvent(ev: Event) {
            events.push(`dispatch:${ev.type}`);
            if (ev.type === "load") this.onload();
            return true;
        },
        remove() {
            this.isConnected = false;
            events.push("remove");
        },
    };

    fn(fakeLink);
    assert.equal(fakeLink.disabled, true);
    assert.equal(fakeLink.dataset.vcMerged, "1");
    assert.equal(fakeLink.isConnected, false);
    assert.deepEqual(events, ["dispatch:load", "onload", "remove"]);
});

test("ensureMergedContainers places #vc-merged-discord-css-lazy after remaining Discord <link> stylesheets", () => {
    const start = hoverPerformanceSource.indexOf("let primaryMergedStyle:");
    const end = hoverPerformanceSource.indexOf("async function consolidatePrimaryLinks", start);
    assert.ok(start >= 0 && end > start, "container helpers not found");

    const helperSnippet =
        hoverPerformanceSource.slice(start, hoverPerformanceSource.indexOf("function resolveAndDetachDuplicateLink", start)) +
        hoverPerformanceSource.slice(hoverPerformanceSource.indexOf("function findLastDiscordStylesheetLink", start), end) +
        "\nmodule.exports = { ensureMergedContainers };";

    const compiled = esbuild.transformSync(helperSnippet, {
        loader: "ts",
        format: "cjs",
        target: "es2022",
    }).code;

    type FakeNode = {
        tagName: string;
        id: string;
        rel?: string;
        href?: string;
        dataset: Record<string, string>;
        isConnected: boolean;
        after: (node: FakeNode) => void;
        compareDocumentPosition: (other: FakeNode) => number;
    };
    const headChildren: FakeNode[] = [];
    const moveAfter = (anchor: FakeNode, node: FakeNode) => {
        const cur = headChildren.indexOf(node);
        if (cur !== -1) headChildren.splice(cur, 1);
        const idx = headChildren.indexOf(anchor);
        headChildren.splice(idx + 1, 0, node);
        node.isConnected = true;
    };
    const makeNode = (tagName: string, extra: Partial<FakeNode> = {}): FakeNode => {
        const node: FakeNode = {
            tagName,
            id: "",
            dataset: {},
            isConnected: false,
            after(next: FakeNode) { moveAfter(node, next); },
            compareDocumentPosition(other: FakeNode) {
                const a = headChildren.indexOf(node);
                const b = headChildren.indexOf(other);
                return b > a ? 4 : 2;
            },
            ...extra,
        };
        return node;
    };

    const bootLink1 = makeNode("LINK", { rel: "stylesheet", href: "https://canary.discord.com/assets/100.css", isConnected: true });
    const bootLink2 = makeNode("LINK", { rel: "stylesheet", href: "https://canary.discord.com/assets/908907.css", isConnected: true });
    const extFont = makeNode("LINK", { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Foo", isConnected: true });
    const userTheme = makeNode("STYLE", { id: "vencord-user-theme", isConnected: true });
    headChildren.push(bootLink1, bootLink2, extFont, userTheme);

    const head = {
        querySelector(sel: string) {
            if (sel === 'link[rel="stylesheet"]') return headChildren.find(n => n.tagName === "LINK" && n.rel === "stylesheet") ?? null;
            return null;
        },
        querySelectorAll(sel: string) {
            if (sel === 'link[rel="stylesheet"]') return headChildren.filter(n => n.tagName === "LINK" && n.rel === "stylesheet");
            return [];
        },
        insertBefore(node: FakeNode, ref: FakeNode) {
            const cur = headChildren.indexOf(node);
            if (cur !== -1) headChildren.splice(cur, 1);
            headChildren.splice(headChildren.indexOf(ref), 0, node);
            node.isConnected = true;
        },
        prepend(node: FakeNode) {
            headChildren.unshift(node);
            node.isConnected = true;
        },
    };

    const module = { exports: {} as { ensureMergedContainers?: () => boolean; } };
    vm.runInNewContext(compiled, {
        module,
        exports: module.exports,
        location: { origin: "https://canary.discord.com" },
        Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
        document: {
            head,
            createElement: (tag: string) => makeNode(tag.toUpperCase()),
        },
    });

    assert.equal(module.exports.ensureMergedContainers!(), true);
    const ids = headChildren.map(n => n.id || n.href);
    assert.ok(ids.indexOf("vc-merged-discord-css") < ids.indexOf(bootLink1.href!), "primary merged style stays at boot position");
    assert.ok(ids.indexOf("vc-merged-discord-css-lazy") > ids.indexOf(bootLink2.href!), "lazy merged style must follow remaining Discord boot links");
    assert.ok(ids.indexOf("vc-merged-discord-css-lazy") < ids.indexOf("vencord-user-theme"), "lazy merged style stays before user themes");
});

test("FixDiscordCss scanUnmergedLinks does not stamp vcConsolidateSkip onto Discord links", () => {
    const fixDiscordCssSource = readFileSync(new URL("src/plugins/_core/fixDiscordCss.ts", root), "utf8");
    const start = fixDiscordCssSource.indexOf("function scanUnmergedLinks()");
    const end = fixDiscordCssSource.indexOf("export default definePlugin", start);
    assert.ok(start >= 0 && end > start);
    const body = fixDiscordCssSource
        .slice(start, end)
        .replace(/\/\/[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!body.includes("vcConsolidateSkip"), "scanUnmergedLinks must not set vcConsolidateSkip and abort HoverPerformance consolidation");
});
