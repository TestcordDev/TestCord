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
            querySelectorAll() { return mainNodes; },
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

test("stylesheet consolidation preserves CSS cascade order when an earlier boot link is skipped or loads late", async () => {
    const start = hoverPerformanceSource.indexOf("let primaryMergedStyle:");
    const end = hoverPerformanceSource.indexOf("function startStylesheetConsolidation", start);
    assert.ok(start >= 0 && end > start, "consolidation block not found");

    const rawSlice = hoverPerformanceSource
        .slice(start, end)
        .replace(/async function fetchLinksCssOrdered[\s\S]*?return ready;\n\}/, `
async function fetchLinksCssOrdered(links) {
    const ready = [];
    for (const link of links) {
        if (!link.isConnected || link.disabled || link.dataset.vcMerged === "1" || link.dataset.vcConsolidateSkip === "1") continue;
        if (!link.sheet || link.hasAttribute("data-rspack-loading")) continue;
        const css = __mockCss.get(link.href);
        if (css != null) {
            ready.push({ link, css });
        } else {
            link.dataset.vcConsolidateSkip = "1";
        }
    }
    return ready;
}
`);

    const compiled = esbuild.transformSync(
        rawSlice + "\nmodule.exports = { consolidatePrimaryLinks, flushLazyLinks, pendingLinks, getPrimary: () => primaryMergedStyle, getLazy: () => lazyMergedStyle };",
        { loader: "ts", format: "cjs", target: "es2022" }
    ).code;

    type FakeNode = {
        tagName: string;
        id: string;
        rel?: string;
        href?: string;
        disabled?: boolean;
        sheet?: object | null;
        textContent: string;
        dataset: Record<string, string>;
        isConnected: boolean;
        loading?: boolean;
        hasAttribute: (name: string) => boolean;
        getAttribute: (name: string) => string | null;
        after: (node: FakeNode) => void;
        remove: () => void;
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
            textContent: "",
            dataset: {},
            isConnected: false,
            disabled: false,
            sheet: tagName === "LINK" ? {} : null,
            hasAttribute(name: string) { return name === "data-rspack-loading" && Boolean(node.loading); },
            getAttribute() { return null; },
            after(next: FakeNode) { moveAfter(node, next); },
            remove() {
                const idx = headChildren.indexOf(node);
                if (idx !== -1) headChildren.splice(idx, 1);
                node.isConnected = false;
            },
            compareDocumentPosition(other: FakeNode) {
                const a = headChildren.indexOf(node);
                const b = headChildren.indexOf(other);
                return b > a ? 4 : 2;
            },
            ...extra,
        };
        return node;
    };

    const head = {
        querySelector(sel: string) {
            if (sel === 'link[rel="stylesheet"]') return headChildren.find(n => n.tagName === "LINK" && n.rel === "stylesheet") ?? null;
            return null;
        },
        querySelectorAll(sel: string) {
            if (sel === 'link[rel="stylesheet"], style') {
                return headChildren.filter(n => n.tagName === "STYLE" || (n.tagName === "LINK" && n.rel === "stylesheet"));
            }
            if (sel.startsWith('link[rel="stylesheet"]')) {
                return headChildren.filter(n =>
                    n.tagName === "LINK" &&
                    n.rel === "stylesheet" &&
                    (!sel.includes('data-vc-merged="1"') || n.dataset.vcMerged !== "1") &&
                    (!sel.includes('data-vc-consolidate-skip="1"') || n.dataset.vcConsolidateSkip !== "1")
                );
            }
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

    const mockCss = new Map<string, string>([
        ["https://discord.com/assets/193433.css", ".lookFilled.colorBrand{background:#5865f2}"],
        ["https://discord.com/assets/200000.css", ".mid{display:flex}"],
        ["https://discord.com/assets/217047.css", ".button_9U6LUN.buttonColor_9U6LUN{background:#2b2d31}"],
        ["https://discord.com/assets/lazy1.css", ".lazy1{opacity:1}"],
        ["https://discord.com/assets/lazy2.css", ".lazy2{opacity:0.5}"],
    ]);

    const chunk0 = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/193433.css", isConnected: true, sheet: null, loading: true });
    const chunk1 = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/200000.css", isConnected: true });
    const chunk2 = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/217047.css", isConnected: true });
    headChildren.push(chunk0, chunk1, chunk2);

    const module = {
        exports: {} as {
            consolidatePrimaryLinks: (minLinks?: number) => Promise<void>;
            flushLazyLinks: () => Promise<void>;
            pendingLinks: Set<FakeNode>;
            getPrimary: () => FakeNode | null;
            getLazy: () => FakeNode | null;
        },
    };

    vm.runInNewContext(compiled, {
        module,
        exports: module.exports,
        __mockCss: mockCss,
        Event,
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout,
        clearTimeout,
        location: { origin: "https://discord.com" },
        Node: { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 },
        document: {
            head,
            createElement: (tag: string) => makeNode(tag.toUpperCase()),
        },
    });

    // Pass 1: chunk0 (193433.css) is still loading while chunk1 + chunk2 (217047.css) are ready.
    await module.exports.consolidatePrimaryLinks(1);
    const orderAfterPass1 = headChildren.map(n => n.id || n.href);
    assert.deepEqual(orderAfterPass1, [
        "https://discord.com/assets/193433.css",
        "vc-merged-discord-css",
        "vc-merged-discord-css-lazy",
    ], "primary merged style must be placed AFTER still-loading chunk0 so 193433.css never overrides 217047.css");

    // Later: chunk0 finishes loading, and two lazy chunks arrive out of DOM order in pendingLinks.
    chunk0.sheet = {};
    chunk0.loading = false;
    const lazy1 = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/lazy1.css", isConnected: true });
    const lazy2 = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/lazy2.css", isConnected: true });
    headChildren.push(lazy1, lazy2);

    // Enqueue out of DOM order (lazy2 -> chunk0 -> lazy1)
    module.exports.pendingLinks.add(lazy2);
    module.exports.pendingLinks.add(chunk0);
    module.exports.pendingLinks.add(lazy1);
    await module.exports.flushLazyLinks();

    const primaryCss = module.exports.getPrimary()!.textContent;
    const lazyCss = module.exports.getLazy()!.textContent;
    assert.ok(
        primaryCss.indexOf(".lookFilled.colorBrand") !== -1 &&
        primaryCss.indexOf(".lookFilled.colorBrand") < primaryCss.indexOf(".button_9U6LUN.buttonColor_9U6LUN"),
        "late-loading chunk0 must be prepended before 217047.css inside #vc-merged-discord-css"
    );
    assert.ok(
        lazyCss.indexOf(".lazy1") !== -1 &&
        lazyCss.indexOf(".lazy1") < lazyCss.indexOf(".lazy2"),
        "lazy chunks must be merged in DOM order rather than load-event completion order"
    );
    assert.ok(!lazyCss.includes(".lookFilled.colorBrand"), "early boot chunk0 must never be appended to #vc-merged-discord-css-lazy");

    // A skipped link between #vc-merged-discord-css-lazy and a later link must prevent cascade inversion.
    const skippedLazy = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/skipped.css", isConnected: true, dataset: { vcConsolidateSkip: "1" } });
    const afterSkipped = makeNode("LINK", { rel: "stylesheet", href: "https://discord.com/assets/after-skipped.css", isConnected: true });
    mockCss.set(afterSkipped.href!, ".afterSkipped{color:green}");
    headChildren.push(skippedLazy, afterSkipped);

    module.exports.pendingLinks.add(afterSkipped);
    await module.exports.flushLazyLinks();

    assert.deepEqual(
        headChildren.map(n => n.id || n.href),
        [
            "vc-merged-discord-css",
            "vc-merged-discord-css-lazy",
            "https://discord.com/assets/skipped.css",
            "https://discord.com/assets/after-skipped.css",
        ],
        "populated #vc-merged-discord-css-lazy must not jump past skipped.css or absorb links across it"
    );
});


