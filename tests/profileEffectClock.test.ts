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
const patcherSource = readFileSync(new URL("src/main/patcher.ts", root), "utf8");

interface ProfileEffectLayerConfig {
    start?: number;
    duration?: number;
    loop?: boolean;
    loopDelay?: number;
}

type ComputeDelayFn = (
    time: number,
    layers: readonly ProfileEffectLayerConfig[] | null | undefined,
    isPersistent: boolean,
    maxLoops: number | undefined,
    loopEnd: number,
    hasPlayedThrough: boolean,
) => number;

function loadComputeNextProfileEffectDelay(): ComputeDelayFn {
    const start = hoverPerformanceSource.indexOf("export interface ProfileEffectLayerConfig");
    const end = hoverPerformanceSource.indexOf("function useProfileEffectClock", start);
    assert.ok(start >= 0 && end > start, "computeNextProfileEffectDelay block not found in hoverPerformance.ts");

    const snippet = hoverPerformanceSource.slice(start, end);
    const compiled = esbuild.transformSync(snippet, {
        loader: "ts",
        format: "cjs",
        target: "es2022",
    }).code;

    const module = { exports: {} as Record<string, unknown> };
    vm.runInNewContext(compiled, { module, exports: module.exports });
    assert.equal(typeof module.exports.computeNextProfileEffectDelay, "function");
    return module.exports.computeNextProfileEffectDelay as ComputeDelayFn;
}

test("computeNextProfileEffectDelay wakes only on exact layer boundaries for intermittent effects", () => {
    const computeNext = loadComputeNextProfileEffectDelay();
    // Exact "Of Ink and Steel" config (x2b's profile effect)
    const layers: ProfileEffectLayerConfig[] = [
        { start: 0, duration: 3920, loop: false, loopDelay: 0 },
        { start: 3920, duration: 4880, loop: true, loopDelay: 5000 },
    ];

    // Intro delay (-500ms -> 0ms)
    assert.equal(computeNext(-500, layers, false, undefined, 8800, false), 502);
    // Layer 0 playing (0ms -> 3920ms)
    assert.equal(computeNext(2, layers, false, undefined, 8800, false), 3920);
    // Layer 0 ended, Layer 1 playing (3922ms -> 8800ms)
    assert.equal(computeNext(3922, layers, false, undefined, 8800, false), 4880);
    // Layer 1 hidden in 5000ms loopDelay (8802ms -> 13800ms)
    assert.equal(computeNext(8802, layers, false, undefined, 8800, false), 5000);
    // Second loop playing (13802ms -> 18680ms)
    assert.equal(computeNext(13802, layers, false, undefined, 8800, false), 4880);
});

test("computeNextProfileEffectDelay sleeps forever once persistent looping layers enter steady state", () => {
    const computeNext = loadComputeNextProfileEffectDelay();
    const layers: ProfileEffectLayerConfig[] = [
        { start: 0, duration: 2500, loop: false, loopDelay: 0 },
        { start: 2500, duration: 4000, loop: true, loopDelay: 0 },
    ];

    // Intro wait -> layer 0 start
    assert.equal(computeNext(-500, layers, true, undefined, 6500, false), 502);
    // Layer 0 active -> layer 0 end / layer 1 start
    assert.equal(computeNext(2, layers, true, undefined, 6500, false), 2500);
    // Steady state: layer 0 expired, layer 1 looping natively without loopDelay and no maxLoops
    assert.equal(computeNext(2502, layers, true, undefined, 6500, false), Infinity);
    // With maxLoops set and not yet played through, still wakes at loopEnd
    assert.equal(computeNext(2502, layers, true, 1, 6500, false), 4000);
    // Once hasPlayedThrough is true, sleeps permanently
    assert.equal(computeNext(6502, layers, true, 1, 6500, true), Infinity);
});

test("ProfileEffects patch regex matches Discord module 971217 shape without TDZ", () => {
    const sample =
        'let{bannerAdjustment:r=0,maxLoops:t,resetOnHover:a=!1,isHovering:o=!1,useOpacityOnHover:c=!0,autoPlay:i=!0,restartMethod:f,profileEffect:A,delayIntro:m=!0,restartKey:T,layerData:E}=e,' +
        'I=l.useRef(null),p=l.useMemo(()=>A.effects.sort((e,r)=>(e.zIndex??0)-(r.zIndex??0)),[A]),' +
        '{accessibilityLabel:h}=A,{firstLoop:y,loopEnd:b}=l.useMemo(()=>{let e=0,r=1/0;return p.forEach(t=>{let n=t.start+t.duration;n>e&&(e=n),t.loop&&t.start<r&&(r=t.start)}),{firstLoop:r,loopEnd:e}},[p]),' +
        'v=m?500:.1,[S,g]=l.useState(-v),{stop:M,reset:_,ticking:C}=N(l.useCallback(e=>{g(r=>r+e)},[])),' +
        'O=l.useRef(v);l.useEffect(()=>{O.current=v}),l.useEffect(()=>{g(-O.current)},[A]);let[w,x]=l.useState(!1);' +
        'return l.useEffect(()=>{null!=T&&(g(-O.current),x(!1),C.current||_())},[T,_,C]),' +
        'l.useEffect(()=>{!0===i||o||(M(),g(0)),!o&&w&&C.current&&(M(),g(0)),a&&o&&!C.current&&(_(),A.animationType===s.l.ANIMATION_TYPE_PERSISTENT?g(f===d.HL.FromStart?0:y):g(0))},[o,w,y,a,M,_,C,A.animationType,i,f])';

    const matchLiteral = hoverPerformanceSource.match(/find:\s*"useClock - If you set a dropped frames threshold"[\s\S]*?match:\s*(\/.+?\/),\s*\n\s*replace:\s*"([^"]+)"/);
    assert.ok(matchLiteral, "ProfileEffects patch not found in hoverPerformance.ts");

    const regex = canonicalizeMatch(new RegExp(matchLiteral[1].slice(1, -1)));
    assert.ok(regex.test(sample), "ProfileEffects regex did not match module 971217 sample");

    const replaced = sample.replace(regex, matchLiteral[2].replaceAll("$self", "self"));
    assert.ok(replaced.includes("let[w,x]=l.useState(!1);let {stop:M,reset:_,ticking:C}=self._useProfileEffectClock(S,g,p,A.animationType===s.l.ANIMATION_TYPE_PERSISTENT,t,b,w);"));
    // Verify the patched function body parses cleanly as valid JS
    assert.doesNotThrow(() => new Function("e", "l", "s", "d", "self", `${replaced};`));
});

test("main patcher keeps Linux software rasterization and uncapped VSync while preserving the non-Linux fix", () => {
    const linuxBranch = patcherSource.slice(patcherSource.indexOf('if (process.platform === "linux")'), patcherSource.indexOf("} else {", patcherSource.indexOf('if (process.platform === "linux")')));
    assert.ok(linuxBranch.includes('appendSwitch("disable-gpu-vsync")'));
    assert.ok(linuxBranch.includes('appendSwitch("disable-gpu-rasterization")'));
    assert.ok(linuxBranch.includes('appendSwitch("force-gpu-mem-available-mb", "128")'));
    const otherBranch = patcherSource.slice(patcherSource.indexOf("} else {", patcherSource.indexOf('if (process.platform === "linux")')));
    assert.ok(otherBranch.includes('appendSwitch("force-gpu-mem-available-mb", "128")'));
});
