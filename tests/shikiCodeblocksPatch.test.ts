/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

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
