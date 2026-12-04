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
import ts from "typescript";

import { EmojiIntention } from "../packages/discord-types/enums/misc";
import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

function extractPatches(path: string, extraGlobals: Record<string, unknown> = {}): Patch[] {
    const source = ts.createSourceFile(
        path,
        readFileSync(new URL(path, import.meta.url), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX
    );

    let patchesProp: ts.ObjectLiteralElementLike | undefined;
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(source) === "definePlugin") {
            const [argument] = node.arguments;
            if (argument && ts.isObjectLiteralExpression(argument)) {
                patchesProp = argument.properties.find(property => property.name?.getText(source) === "patches");
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);

    assert.ok(patchesProp, `Missing patches property in ${path}`);
    const code = esbuild.transformSync(`({${patchesProp.getText(source)}})`, { loader: "tsx" }).code;
    const evaluated = vm.runInNewContext(code, extraGlobals) as { patches: Patch[]; };
    return evaluated.patches;
}

function applyPatch(source: string, patch: Patch, pluginPath: string): string {
    const find = canonicalizeMatch(patch.find as string | RegExp);
    if (typeof find === "string") {
        assert.ok(source.includes(find), `Expected source to include ${find}`);
    } else {
        assert.ok(find.test(source), `Expected source to match ${find}`);
    }

    for (const replacement of [patch.replacement].flat()) {
        const match = canonicalizeMatch(replacement.match);
        assert.ok(typeof match !== "string");
        assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1, `Expected unique match for ${replacement.match}`);
        const replace = canonicalizeReplace(replacement.replace, pluginPath);
        source = typeof replace === "function"
            ? source.replace(match, replace as (...args: string[]) => string)
            : source.replace(match, replace);
    }

    assert.doesNotThrow(() => new vm.Script(`(${source})`));
    return source;
}

const cosmeticsPatches = extractPatches("../src/plugins/_api/cosmetics/index.tsx");
const decorPatches = extractPatches("../src/plugins/decor/index.tsx");
const fakeProfilePatches = extractPatches("../src/testcordplugins/FakeProfile/index.tsx");
const fakeUserSwitcherPatches = extractPatches("../src/testcordplugins/FakeUserSwitcher/index.tsx");
const fakeUserProfilePatches = extractPatches("../src/testcordplugins/fakeUserProfile/index.tsx");
const emojiIntention = { REACTION: EmojiIntention.REACTION };
const superReactionTweaksPatches = extractPatches("../src/plugins/superReactionTweaks/index.ts", { EmojiIntention: emojiIntention });
const voiceSettingsPatches = extractPatches("../src/testcordplugins/voiceSettings/index.ts");

test("CosmeticsAPI, Decor, and fake-profile decoration patches coexist on getAvatarDecorationURL", () => {
    const source = `function(e,t,n){
        function y(e){return e?.banner??null}
        function D(e){let{avatarDecoration:t,size:i=70,canAnimate:r=!1}=e;return null==t?null:t.asset}
        return{getUserBannerURL:y,getAvatarDecorationURL:D};
    }`;

    const findPatch = (patches: Patch[]) => {
        const patch = patches.find(p => p.find === "getAvatarDecorationURL:");
        assert.ok(patch);
        return patch;
    };

    let patched = applyPatch(source, findPatch(cosmeticsPatches), 'Vencord.Plugins.plugins["CosmeticsAPI"]');
    patched = applyPatch(patched, findPatch(decorPatches), 'Vencord.Plugins.plugins["Decor"]');
    patched = applyPatch(patched, findPatch(fakeProfilePatches), 'Vencord.Plugins.plugins["FakeProfile"]');
    patched = applyPatch(patched, findPatch(fakeUserSwitcherPatches), 'Vencord.Plugins.plugins["FakeUserSwitcher"]');
    patched = applyPatch(patched, findPatch(fakeUserProfilePatches), 'Vencord.Plugins.plugins["fakeUserProfile"]');

    const calls: string[] = [];
    const exports = vm.runInNewContext(`(${patched})`, {
        Vencord: {
            Plugins: {
                plugins: {
                    CosmeticsAPI: { getAvatarDecorationURL: () => { calls.push("CosmeticsAPI"); return undefined; } },
                    Decor: { getDecorAvatarDecorationURL: () => { calls.push("Decor"); return "https://decor.test/a.png"; } },
                    FakeProfile: { getAvatarDecorationURL: () => { calls.push("FakeProfile"); return undefined; } },
                    FakeUserSwitcher: { getAvatarDecorationURL: () => { calls.push("FakeUserSwitcher"); return undefined; } },
                    fakeUserProfile: { getAvatarDecorationURL: () => { calls.push("fakeUserProfile"); return undefined; } },
                }
            }
        }
    })({}, {}, {}) as { getAvatarDecorationURL(args: { avatarDecoration: { asset: string; }; }): string | null; };

    assert.equal(exports.getAvatarDecorationURL({ avatarDecoration: { asset: "native" } }), "https://decor.test/a.png");
    assert.ok(calls.includes("Decor"));
});

test("SuperReactionTweaks defaults burst reaction state on Discord build 681709 and legacy shapes", () => {
    const patch = superReactionTweaksPatches[1];
    const build681709 = 'function(e,t,n){let tZ=(0,Y.xI)(E.A.EMOJI_PICKER_CONSTANTS_EMOJI_CONTAINER_PADDING_HORIZONTAL);let t7={section:void 0,openPopoutType:void 0,popoutLocation:void 0},t9=function(e){let{pickerIntention:i,channel:s}=e;let[eM,eU]=a.useState(!1);let eK=s?.getGuildId()??null,[e$,eX]=a.useState(!1),ez=a.useRef(null);(0,$.y)({intention:i,isBurstReaction:e$});return{viewing:eM,burst:e$,tooltip:i===eZ.EmojiIntention.REACTION?ez:null};};return t9;}';

    const patchedNew = applyPatch(build681709, patch, 'Vencord.Plugins.plugins["SuperReactionTweaks"]');
    const run = (shouldSuperReactByDefault: boolean, pickerIntention: number) => {
        const component = vm.runInNewContext(`(${patchedNew})`, {
            Y: { xI: () => 4 },
            E: { A: { EMOJI_PICKER_CONSTANTS_EMOJI_CONTAINER_PADDING_HORIZONTAL: 4 } },
            a: {
                useState: (initial: unknown) => [initial, () => {}],
                useRef: (initial: unknown) => ({ current: initial }),
            },
            $: { y: () => {} },
            eZ: { EmojiIntention: emojiIntention },
            Vencord: { Plugins: { plugins: { SuperReactionTweaks: { shouldSuperReactByDefault } } } },
        })({}, {}, {}) as (props: { pickerIntention: number; }) => { viewing: boolean; burst: boolean; };
        const { viewing, burst } = component({ pickerIntention });
        return { viewing, burst };
    };

    assert.deepEqual(run(true, EmojiIntention.REACTION), { viewing: false, burst: true });
    assert.deepEqual(run(true, EmojiIntention.CHAT), { viewing: false, burst: false });
    assert.deepEqual(run(false, EmojiIntention.REACTION), { viewing: false, burst: false });

    const legacyShape = build681709.replace("i===eZ.EmojiIntention.REACTION", "e.intention===eZ.EmojiIntention.REACTION");
    assert.doesNotThrow(() => applyPatch(legacyShape, patch, 'Vencord.Plugins.plugins["SuperReactionTweaks"]'));
});

test("VoiceSettings extends PTT release delay maxValue for numeric literals like 2e3 and identifiers", () => {
    const patch = voiceSettingsPatches[1];
    const build681709 = 'function(e,t,n){let otherSlider={minValue:0,maxValue:100,getInitialValue:function(){return 50}};let r9=(0,h.sN)(f.X.VOICE_PUSH_TO_TALK_RELEASE_DELAY_SETTING,{useTitle:()=>V.intl.string(V.t.GCNMM8),setValue:function(e){return e},minValue:0,maxValue:2e3,getInitialValue:function(){return 20}});return{otherSlider,r9};}';

    const patched = applyPatch(build681709, patch, 'Vencord.Plugins.plugins["VoiceSettings"]');
    const result = vm.runInNewContext(`(${patched})`, {
        h: { sN: (_id: unknown, cfg: unknown) => cfg },
        f: { X: { VOICE_PUSH_TO_TALK_RELEASE_DELAY_SETTING: "ptt" } },
        V: { intl: { string: (x: unknown) => x }, t: { GCNMM8: "Release Delay" } },
        Vencord: { Plugins: { plugins: { VoiceSettings: { settings: { store: { pttDelayMax: 7000 } } } } } },
    })({}, {}, {}) as { otherSlider: { maxValue: number; }; r9: { maxValue: number; }; };

    assert.equal(result.otherSlider.maxValue, 100);
    assert.equal(result.r9.maxValue, 7000);

    const identifierShape = build681709.replace("maxValue:2e3", "maxValue:_.MAX_DELAY");
    assert.doesNotThrow(() => applyPatch(identifierShape, patch, 'Vencord.Plugins.plugins["VoiceSettings"]'));
});
