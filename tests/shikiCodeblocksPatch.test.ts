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

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";

const source = readFileSync(new URL("../src/plugins/shikiCodeblocks.desktop/index.tsx", import.meta.url), "utf8");
const definition = /find: "code_block:function\(",\s*replacement: \{\s*(match: [^\n]+,\s*replace: [^\n]+)\s*\}/.exec(source);
assert.ok(definition);
const { match, replace } = vm.runInNewContext(`({${definition[1]}})`) as { match: RegExp; replace: string; };
const pattern = canonicalizeMatch(match);

for (const [label, wrapped, props] of [
    ["direct pre", false, "code:n,lang:t"],
    ["wrapped pre", true, 'code:n,lang:t,className:"hljs"'],
    ["wrapped pre with reordered props", true, 'className:"hljs",lang:t,code:n']
] as const) {
    test(`Shiki highlights fenced code for the ${label} renderer`, () => {
        const pre = `(0,i.jsx)("pre",{children:(0,i.jsx)("div",{children:(0,i.jsx)(h.E,{${props}})})})`;
        const native = wrapped ? `(0,m.Dm)(n,${pre})` : pre;
        const renderer = `({code_block:function(e){let{language:t,content:n}=e;n=n.trimStart();if(s.formatInline){return(0,i.jsx)("code",{children:n.replaceAll("\\n"," ")})}return${native}}})`;
        assert.equal([...renderer.matchAll(new RegExp(pattern.source, "g"))].length, 1);

        const s = { formatInline: false };
        const { code_block } = vm.runInNewContext(renderer.replace(pattern, canonicalizeReplace(replace, "shiki")), {
            s,
            i: { jsx: (tag: string, p: { children?: string; code?: string; lang?: string; }) => `${tag}(${p.children ?? `${p.lang}:${p.code}`})` },
            h: { E: "native" },
            m: { Dm: (content: string, child: string) => `capture(${content},${child})` },
            shiki: {
                isIgnored: (lang: string) => lang === "ansi",
                renderHighlighter: ({ lang, content }: { lang: string; content: string; }) => `shiki(${lang}:${content})`
            }
        }) as { code_block: (props: { language: string; content: string; }) => string; };

        const content = " a\nb";
        const expectBlock = (child: string) => wrapped ? `capture(a\nb,${child})` : child;
        assert.equal(code_block({ language: "js", content }), expectBlock("shiki(js:a\nb)"));
        assert.equal(code_block({ language: "ansi", content }), expectBlock("pre(div(native(ansi:a\nb)))"));
        s.formatInline = true;
        assert.equal(code_block({ language: "js", content }), "code(a b)");
    });
}

function loadShikiSource<T>(file: string, imports: Record<string, unknown>): T {
    const source = readFileSync(new URL(`../src/plugins/shikiCodeblocks.desktop/${file}`, import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: file.endsWith(".tsx") ? "tsx" : "ts", format: "cjs" });
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module,
        exports: module.exports,
        require(name: string) {
            assert.ok(Object.hasOwn(imports, name), name);
            return imports[name];
        }
    });
    return module.exports as T;
}

test("Shiki locates Discord's language resolver after its module was split", () => {
    const aliases = 'jldoctest:"julia"';
    const resolve = vm.runInNewContext("(function(e){if(null==e)return;let n=e.toLowerCase();if(!l.test(n))return;if(u.has(n))return n;let t=i[n];if(null!=t&&u.has(t))return t})", {
        l: /^[a-z]+$/,
        u: new Set(["julia"]),
        i: { jldoctest: "julia" }
    }) as (lang: string) => string | undefined;
    const matches = (anchor: string | RegExp, source: string) => {
        const match = canonicalizeMatch(anchor);
        return typeof match === "string" ? source.includes(match) : match.test(source);
    };
    for (const split of [false, true]) {
        const factories = split
            ? [{ source: aliases, exports: { K: { jldoctest: "julia" } } }, { source: String(resolve), exports: { py: resolve } }]
            : [{ source: `${aliases};${resolve}`, exports: { py: resolve } }];
        const { arboriumLanguages } = loadShikiSource<typeof import("../src/plugins/shikiCodeblocks.desktop/utils/misc")>("utils/misc.ts", {
            "@utils/css": { classNameFactory: () => () => "" },
            "@webpack": {
                filters: { byCode: (anchor: string | RegExp) => (value: unknown) => typeof value === "function" && matches(anchor, String(value)) },
                mapMangledModuleLazy(anchor: string | RegExp, filters: Record<string, (value: unknown) => boolean>) {
                    const values = Object.values(factories.find(factory => matches(anchor, factory.source))?.exports ?? {});
                    return Object.fromEntries(Object.entries(filters).map(([key, filter]) => [key, values.find(filter)]));
                }
            }
        });
        assert.ok(arboriumLanguages.resolveLang);
        assert.equal(arboriumLanguages.resolveLang("JLDOCTEST"), "julia");
        assert.equal(arboriumLanguages.resolveLang("unknown"), undefined);
    }
});

test("Shiki falls back without throwing when Discord's highlighter exports are missing", async () => {
    const resolveLang = (lang: string) => lang === "js" ? "javascript" : undefined;
    const getGrammar = async (lang: string) => ({ highlightToHtml: (content: string) => ({ html: `native:${lang}:${content}` }) });
    for (const [lang, setting, languages, grammars, expected] of [
        ["js", "PRIMARY", {}, { getGrammar }, ["shiki:javascript:code", null]],
        ["js", "PRIMARY", { resolveLang }, {}, ["shiki:javascript:code", null]],
        ["js", "PRIMARY", { resolveLang }, { getGrammar }, [null, "native:javascript:code"]],
        ["js", "SECONDARY", { resolveLang }, { getGrammar }, ["shiki:javascript:code", null]],
        ["unknown", "ALWAYS", {}, {}, [null, null]]
    ] as const) {
        const work: Promise<unknown>[] = [];
        const { Highlighter } = loadShikiSource<typeof import("../src/plugins/shikiCodeblocks.desktop/components/Highlighter")>("components/Highlighter.tsx", {
            "@components/ErrorBoundary": {},
            "@plugins/shikiCodeblocks.desktop/api/languages": { resolveLang: (lang: string) => lang === "js" ? { id: "javascript", name: "JavaScript" } : null },
            "@plugins/shikiCodeblocks.desktop/api/shiki": { shiki: { tokenizeCode: async (content: string, lang: string) => `shiki:${lang}:${content}` } },
            "@plugins/shikiCodeblocks.desktop/hooks/useShikiSettings": { useShikiSettings: () => ({ tryDiscordHighlighter: setting, bgOpacity: 100 }) },
            "@plugins/shikiCodeblocks.desktop/hooks/useTheme": { useTheme: () => ({}) },
            "@plugins/shikiCodeblocks.desktop/types": { HighlighterSetting: { Primary: "PRIMARY", Secondary: "SECONDARY", Always: "ALWAYS" } },
            "@plugins/shikiCodeblocks.desktop/utils/color": { hex2Rgb: () => [0, 0, 0] },
            "@plugins/shikiCodeblocks.desktop/utils/misc": { arboriumLanguages: languages, arboriumGrammars: grammars, cl: () => "" },
            "@utils/react": { useIntersection: () => [null, true], useAwaiter: (factory: () => Promise<unknown>) => (work.push(factory()), [null]) },
            "@webpack/common": { React: { createElement: () => null } },
            "./ButtonRow": {},
            "./Code": {},
            "./Header": {}
        });
        Highlighter({ lang, content: "code", isPreview: false });
        assert.deepEqual(await Promise.all(work), expected);
    }
});
