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

test("detaching an already loaded sheet does not replay its load handlers", () => {
    const start = hoverPerformanceSource.indexOf("function resolveAndDetachDuplicateLink");
    const end = hoverPerformanceSource.indexOf("async function fetchLinksCssOrdered", start);
    const compiled = esbuild.transformSync(
        hoverPerformanceSource.slice(start, end) + "\nmodule.exports = { detachMergedLink };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;
    const module = { exports: {} as { detachMergedLink: (link: object, anchor: object) => void; } };
    const events: string[] = [];
    vm.runInNewContext(compiled, { module, exports: module.exports, Event, mergedHrefs: new Set(), detachedLinks: [] });
    const link = {
        href: "https://discord.com/assets/loaded.css",
        sheet: {},
        dataset: {},
        isConnected: true,
        getAttribute() { return null; },
        hasAttribute() { return false; },
        onload() { events.push("onload"); },
        dispatchEvent() { this.onload(); },
        remove() { events.push("remove"); }
    };
    module.exports.detachMergedLink(link, {});
    assert.deepEqual(events, ["remove"]);
});

test("consolidation keeps contiguous runs at their stock positions without rewriting earlier batches", () => {
    const start = hoverPerformanceSource.indexOf("function mergeReadyLinks");
    const end = hoverPerformanceSource.indexOf("async function consolidatePrimaryLinks", start);
    assert.ok(start >= 0 && end > start);
    const compiled = esbuild.transformSync(
        hoverPerformanceSource.slice(start, end) + "\nmodule.exports = { mergeReadyLinks };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;

    class FakeElement {
        id = "";
        media = "";
        private css = "";
        writes = 0;
        get textContent() { return this.css; }
        set textContent(value: string) { this.css = value; this.writes++; }
        dataset: Record<string, string> = {};
        constructor(readonly name: string) { }
        get nextElementSibling() { return children[children.indexOf(this) + 1] ?? null; }
        before(node: FakeElement) { children.splice(children.indexOf(this), 0, node); }
        remove() { children.splice(children.indexOf(this), 1); }
    }
    const children: FakeElement[] = [];
    const make = (name: string) => { const node = new FakeElement(name); children.push(node); return node; };
    const a = make("boot-a");
    const b = make("boot-b");
    make("skipped-link");
    const c = make("boot-c");
    make("theme");
    const d = make("lazy-d");
    const module = { exports: {} as { mergeReadyLinks: (ready: Array<{ link: FakeElement; css: string; }>, primary: boolean) => void; } };
    vm.runInNewContext(compiled, {
        module, exports: module.exports,
        primaryMergedStyle: null, lazyMergedStyle: null,
        extraLazyMergedStyles: new Set(), extraLazyMergedStyleSeq: 0,
        isEligibleStylesheetLink: () => true,
        detachMergedLink: (link: FakeElement) => link.remove(),
        document: { createElement: () => new FakeElement("merged") }
    });
    const ready = (link: FakeElement) => ({ link, css: `.${link.name}{color:red}` });
    module.exports.mergeReadyLinks([ready(a), ready(b), ready(c)], true);
    assert.deepEqual(children.map(n => n.name), ["merged", "skipped-link", "merged", "theme", "lazy-d"]);
    assert.equal(children[0].textContent, ".boot-a{color:red}\n.boot-b{color:red}");
    const originalStyles = children.filter(n => n.name === "merged");
    const originalText = originalStyles.map(n => n.textContent);
    module.exports.mergeReadyLinks([ready(d)], false);
    assert.deepEqual(children.map(n => n.name), ["merged", "skipped-link", "merged", "theme", "merged"]);
    assert.deepEqual(originalStyles.map(n => n.textContent), originalText);
    assert.deepEqual(originalStyles.map(n => n.writes), [1, 1], "old CSS must never be reparsed for a new batch");
    assert.equal(children.at(-1)?.id, "vc-merged-discord-css-lazy-1");
    const screen = make("screen");
    screen.media = "screen";
    const all = make("all");
    module.exports.mergeReadyLinks([ready(screen), ready(all)], false);
    assert.equal(children.at(-2)?.media, "screen");
    assert.equal(children.at(-1)?.media, "");
    assert.equal(children.at(-2)?.textContent, ".screen{color:red}");
    assert.equal(children.at(-1)?.textContent, ".all{color:red}");
});

test("lazy consolidation sorts by DOM cascade order rather than load event order", async () => {
    const start = hoverPerformanceSource.indexOf("async function flushLazyLinks");
    const end = hoverPerformanceSource.indexOf("function scheduleLazyLink", start);
    const compiled = esbuild.transformSync(
        hoverPerformanceSource.slice(start, end) + "\nmodule.exports = { flushLazyLinks };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;
    const first = { compareDocumentPosition: () => 4 };
    const second = { compareDocumentPosition: () => 2 };
    const pendingLinks = new Set([second, first]);
    const seen: object[] = [];
    const module = { exports: {} as { flushLazyLinks: () => Promise<void>; } };
    vm.runInNewContext(compiled, {
        module, exports: module.exports, Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
        lazyTimer: null, lazyFlushInFlight: false, consolidationGen: 1, pendingLinks,
        fetchLinksCssOrdered: async (batch: object[]) => batch.map(link => ({ link, css: "" })),
        mergeReadyLinks: (ready: Array<{ link: object; }>) => seen.push(...ready.map(r => r.link)),
    });
    await module.exports.flushLazyLinks();
    assert.deepEqual(seen, [first, second]);
});

test("pending link loads and idle callbacks are cancelled on stop and restored links retain their anchors", () => {
    const scheduleStart = hoverPerformanceSource.indexOf("function scheduleLazyLink");
    const scheduleEnd = hoverPerformanceSource.indexOf("function startStylesheetConsolidation", scheduleStart);
    const stopStart = hoverPerformanceSource.indexOf("function stopStylesheetConsolidation");
    const stopEnd = hoverPerformanceSource.indexOf("interface PopoutStyleState", stopStart);
    const compiled = esbuild.transformSync(
        hoverPerformanceSource.slice(scheduleStart, scheduleEnd) + hoverPerformanceSource.slice(stopStart, stopEnd)
            + "\nmodule.exports = { scheduleLazyLink, stopStylesheetConsolidation };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;
    const listeners = new Map<string, () => void>();
    const pendingLinkLoads = new Map();
    const cancelled: number[] = [];
    const restored: string[] = [];
    const removed: string[] = [];
    const head = { appendChild: (link: { href: string; }) => restored.push(link.href) };
    const anchor = { parentNode: head, before: (link: { href: string; }) => restored.push(link.href), remove: () => removed.push("primary") };
    const module = { exports: {} as { scheduleLazyLink: (link: object) => void; stopStylesheetConsolidation: () => void; } };
    const link = {
        rel: "stylesheet", href: "https://discord.com/assets/loading.css", dataset: {}, disabled: false,
        hasAttribute: () => true,
        addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
        removeEventListener: (type: string, listener: () => void) => { if (listeners.get(type) === listener) listeners.delete(type); }
    };
    const extraStyles = new Set([{ remove: () => removed.push("extra") }]);
    vm.runInNewContext(compiled, {
        module, exports: module.exports,
        location: { origin: "https://discord.com" },
        pendingLinkLoads, pendingLinks: new Set(), inFlightLinks: new Set(), mergedHrefs: new Set(),
        mergeIdleCallbacks: new Set([7]), cancelIdleCallback: (id: number) => cancelled.push(id),
        mergeTimers: [], lazyTimer: null, headObserver: null, cancelConsolidationWait: null, consolidationGen: 0,
        primarySweepInFlight: false, lazyFlushInFlight: false,
        detachedLinks: [
            { href: "a.css", media: "", crossOrigin: null, integrity: "", anchor },
            { href: "b.css", media: "", crossOrigin: null, integrity: "", anchor: { parentNode: null } }
        ],
        primaryMergedStyle: anchor, lazyMergedStyle: null, extraLazyMergedStyles: extraStyles, extraLazyMergedStyleSeq: 1,
        document: { head, querySelectorAll: () => [], createElement: () => ({ href: "" }) },
    });
    module.exports.scheduleLazyLink(link);
    module.exports.scheduleLazyLink(link);
    assert.equal(listeners.size, 2);
    assert.equal(pendingLinkLoads.size, 1);
    module.exports.stopStylesheetConsolidation();
    assert.equal(listeners.size, 0);
    assert.equal(pendingLinkLoads.size, 0);
    assert.deepEqual(cancelled, [7]);
    assert.deepEqual(restored, ["a.css", "b.css"]);
    assert.deepEqual(removed, ["primary", "extra"]);
    assert.equal(extraStyles.size, 0);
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

test("injectPopoutStyles syncs merged Discord styles and links in DOM cascade order and skips duplicates", () => {
    const start = hoverPerformanceSource.indexOf("interface PopoutStyleState");
    const end = hoverPerformanceSource.indexOf("let cachedUseSyncExternalStore", start);
    assert.ok(start >= 0 && end > start, "popout style helpers not found");

    const compiled = esbuild.transformSync(
        "const mergedHrefs = new Set<string>(['https://discord.com/assets/boot1.css', 'https://discord.com/assets/lazy1.css']);\n" +
        hoverPerformanceSource.slice(start, end) +
        "\nmodule.exports = { injectPopoutStyles, shouldSkipPopoutStylesheet, mergedHrefs };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;

    type FakeEl = {
        tagName: string;
        id: string;
        rel?: string;
        href?: string;
        integrity?: string;
        disabled?: boolean;
        textContent: string;
        dataset: Record<string, string>;
    };

    const mainNodes: FakeEl[] = [
        { tagName: "STYLE", id: "vc-merged-discord-css", textContent: ":root{--bg:#000}", dataset: { vcHasStripped: "1" } },
        { tagName: "LINK", id: "", rel: "stylesheet", href: "https://discord.com/assets/skipped-boot.css", integrity: "sha256-a", disabled: false, textContent: "", dataset: { vcConsolidateSkip: "1" } },
        { tagName: "LINK", id: "", rel: "stylesheet", href: "https://discord.com/assets/already-merged.css", integrity: "", disabled: false, textContent: "", dataset: { vcMerged: "1" } },
        { tagName: "STYLE", id: "vc-merged-discord-css-lazy", textContent: ".overlay{position:fixed}", dataset: { vcHasStripped: "1" } },
        { tagName: "LINK", id: "", rel: "stylesheet", href: "https://discord.com/assets/fresh-lazy.css", integrity: "sha256-b", disabled: false, textContent: "", dataset: {} },
        { tagName: "STYLE", id: "vc-merged-discord-css-lazy-1", textContent: ".gif{display:grid}", dataset: { vcHasStripped: "1" } },
    ];

    const popoutHeadChildren: FakeEl[] = [];
    const popoutWin = {
        document: {
            head: {
                appendChild(el: FakeEl) { popoutHeadChildren.push(el); return el; },
            },
            getElementById(id: string) {
                return popoutHeadChildren.find(n => n.id === id) ?? null;
            },
            createElement(tag: string): FakeEl {
                return { tagName: tag.toUpperCase(), id: "", textContent: "", dataset: {} };
            },
        },
    };

    const module = {
        exports: {} as {
            injectPopoutStyles?: (win: any, addLink: (w: any, href: string, integrity: string) => void) => void;
            shouldSkipPopoutStylesheet?: (win: any, href: string) => boolean;
            mergedHrefs?: Set<string>;
        },
    };

    vm.runInNewContext(compiled, {
        module,
        exports: module.exports,
        URL,
        location: { href: "https://discord.com/channels/@me" },
        document: {
            querySelectorAll(selector: string) {
                assert.ok(selector.includes('style[id^="vc-merged-discord-css-lazy"]'));
                return mainNodes;
            },
        },
    });

    const addLink = (w: any, href: string, integrity: string) => {
        if (module.exports.shouldSkipPopoutStylesheet!(w, href)) return;
        const link = w.document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.integrity = integrity;
        w.document.head.appendChild(link);
    };

    module.exports.injectPopoutStyles!(popoutWin, addLink);

    assert.deepEqual(
        popoutHeadChildren.map(n => n.tagName === "STYLE" ? `STYLE#${n.id}` : `LINK:${n.href}`),
        [
            "STYLE#vc-merged-discord-css",
            "LINK:https://discord.com/assets/skipped-boot.css",
            "STYLE#vc-merged-discord-css-lazy",
            "LINK:https://discord.com/assets/fresh-lazy.css",
            "STYLE#vc-merged-discord-css-lazy-1",
        ]
    );
    assert.equal(popoutHeadChildren[0].textContent, ":root{--bg:#000}");
    assert.equal(popoutHeadChildren[2].textContent, ".overlay{position:fixed}");

    // Duplicate Rspack link for an already-merged boot chunk must be skipped
    assert.equal(module.exports.shouldSkipPopoutStylesheet!(popoutWin, "https://discord.com/assets/boot1.css"), true);
    // Duplicate push for an already-injected link must be skipped
    assert.equal(module.exports.shouldSkipPopoutStylesheet!(popoutWin, "https://discord.com/assets/fresh-lazy.css"), true);
    // Brand-new lazy CSS chunk must still be injected
    assert.equal(module.exports.shouldSkipPopoutStylesheet!(popoutWin, "https://discord.com/assets/new-overlay-chunk.css"), false);
    // Second push of that same lazy chunk is now deduplicated
    assert.equal(module.exports.shouldSkipPopoutStylesheet!(popoutWin, "https://discord.com/assets/new-overlay-chunk.css"), true);
});

test("PopoutWindowStore patch matches Discord's minified PopoutWindowStore implementation", () => {
    const sample =
        'function b(e,t,i){let a=e.document,s=new URL(t).origin,l=new URL(`${window.location.protocol}//${window.location.host}`).origin;a.head.appendChild(d)}' +
        'for(let e of document.querySelectorAll(\'link[rel="stylesheet"]\'))b(t,e.href,e.integrity);' +
        'static displayName="PopoutWindowStore"';

    const skipRe = /function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{(?=let [A-Za-z_$][\w$]*=\2\.document,[A-Za-z_$][\w$]*=new URL\(\3\)\.origin)/;
    const loopRe = /for\(let ([A-Za-z_$][\w$]*) of document\.querySelectorAll\(['"]link\[rel=['"]stylesheet['"]\]['"]\)\)([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),\1\.href,\1\.integrity\);/;

    const patched = sample
        .replace(skipRe, "function $1($2,$3,$4){if($self._shouldSkipPopoutStylesheet($2,$3))return;")
        .replace(loopRe, "$self._injectPopoutStyles($3,$2);");

    assert.ok(patched.includes("function b(e,t,i){if($self._shouldSkipPopoutStylesheet(e,t))return;let a=e.document"));
    assert.ok(patched.includes("$self._injectPopoutStyles(t,b);"));
});

