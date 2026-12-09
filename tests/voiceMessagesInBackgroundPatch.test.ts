/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext, Script } from "node:vm";

import ts from "typescript";

import { canonicalizeMatch, canonicalizeReplace, wrapFactorySource } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

const file = ts.createSourceFile("index.tsx", readFileSync(new URL("../src/equicordplugins/voiceMessagesInBackground/index.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const exported = file.statements.find(ts.isExportAssignment)?.expression;
assert.ok(exported && ts.isCallExpression(exported));
const [definition] = exported.arguments;
assert.ok(ts.isObjectLiteralExpression(definition));
const property = definition.properties.find(p => p.name?.getText(file) === "patches");
assert.ok(property && ts.isPropertyAssignment(property));
const [patch]: Patch[] = runInNewContext(`(${property.initializer.getText(file)})`);
const [replacement] = [patch.replacement].flat();
const match = canonicalizeMatch(replacement.match);
assert.ok(typeof match !== "string" && typeof replacement.replace === "string");
const replace = canonicalizeReplace(replacement.replace, "plugin");

function apply(source: string) {
    const find = canonicalizeMatch(patch.find);
    assert.ok(typeof find === "string" ? source.includes(find) : find.test(source));
    assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
    const patched = source.replace(match, replace);
    assert.notEqual(patched, source);
    assert.doesNotThrow(() => new Script(wrapFactorySource(patched)));
    return patched;
}

// Compact excerpt of Canary 690774 module 383055: the drag/blur hooks now
// separate playing [w,L] from played [O,P] and preload [U,F].
const fixture = 'function(e){let{playbackCacheKey:A}=e,u=23,j=a.useMemo(()=>store.getPlaybackPosition(A)),[v,N]=a.useState(j>0),[I,y]=a.useState(j),[S,b]=a.useState(u),[M,T]=a.useState(!1),[w,L]=a.useState(!1),[k,R]=a.useState(!1);(0,H.b5)(()=>L(!1),k);let D=a.useRef(null);(0,H.vL)(D);let[O,P]=a.useState(!1),[U,F]=a.useState("none");return {muted:M,playing:w,dragging:k,played:O,preload:U,position:I,seek:y,setPlaying:L}}';

for (const position of [0, 14]) {
    test(`voice playing hook preserves scope and arguments at position ${position}`, () => {
        const setters = Array.from({ length: 8 }, () => () => {});
        const props = { src: "voice.ogg", playbackCacheKey: "cached" };
        let slot = 0;
        let calls = 0;
        const render = runInNewContext(`(${apply(fixture)})`, {
            store: { getPlaybackPosition: () => position },
            a: {
                useMemo: (fn: () => unknown) => fn(),
                useRef: (current: unknown) => ({ current }),
                useState: (initial: unknown) => [initial, setters[slot++]]
            },
            H: { b5: () => {}, vL: () => {} },
            plugin: { useBackgroundPlayback(native: [boolean, unknown], progress: number, src: string, key: string, seek: unknown) {
                calls++;
                assert.equal(native[0], false);
                assert.equal(native[1], setters[4], "must wrap playing, not mute/drag/played");
                assert.equal(seek, setters[1]);
                assert.deepEqual([progress, src, key], [position, props.src, props.playbackCacheKey]);
                return [true, native[1]];
            } }
        });
        const result = render(props);
        assert.deepEqual([result.muted, result.playing, result.dragging, result.played, result.preload], [false, true, false, false, "none"]);
        assert.equal(result.position, position);
        assert.equal(result.seek, setters[1]);
        assert.equal(result.setPlaying, setters[4]);
        assert.equal(slot, 8, "all native hooks still execute exactly once");
        assert.equal(calls, 1);
    });
}

test("reported obsolete proximity lookbehind misses the added hooks", () => {
    const obsolete = canonicalizeMatch(/(?<=\i>0\),\[(\i),(\i)\].{0,50}useState\(!1\).{0,10})(\[\i,\i\]=)(\i\.useState\(!1\))(?=.{0,100}\("none"\))/);
    assert.equal(obsolete.test(fixture), false);
});

test("current source patch uniquely wraps playing and parses the full captured factory", { skip: !process.env.VOICE_FACTORY }, () => {
    const source = readFileSync(process.env.VOICE_FACTORY!, "utf8");
    const patched = apply(source);
    assert.ok(patched.includes("[w,L]=plugin.useBackgroundPlayback(a.useState(!1),I,arguments[0]?.src,arguments[0]?.playbackCacheKey,y)"));
    assert.ok(source.includes("playing:w&&!k"), "playing state feeds the actual media element");
    assert.ok(source.includes("y(n.currentTime)"), "position setter receives media currentTime");
    assert.ok(source.includes("currentTime:I"), "position state feeds the waveform");
});
