/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { streamEnhancerPatches } from "../src/testcordplugins/StreamEnhancer/patches";
import { canonicalizeMatch } from "../src/utils/patches";

interface SourceOption {
    name: string;
    value: string;
    icon: string;
}

const sourceOptionsPatch = streamEnhancerPatches.find(patch => [patch.replacement].flat().some(replacement =>
    typeof replacement.replace === "string" && replacement.replace.includes("$self.getGoLiveStreamEnhanceSourceOption()")
));
assert.ok(sourceOptionsPatch);
const [replacement] = [sourceOptionsPatch.replacement].flat();

function applySourceOptionsPatch(source: string) {
    assert.ok(replacement.match instanceof RegExp);
    const match = canonicalizeMatch(replacement.match);
    assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
    assert.ok(typeof replacement.replace === "string");
    return source.replace(match, replacement.replace.replaceAll("$self", "streamEnhancer"));
}

for (const [label, sourceTypeExport, screenIconExport] of [
    ["legacy exports", "fS", "k"],
    ["named screen icon", "fS", "ScreenIcon"],
    ["renamed source type export", "qX", "ScreenIcon"]
]) {
    test(`StreamEnhancer adds its Go Live tab with ${label}`, () => {
        const source = `function(H){return i.useMemo(()=>{let e=[{name:"Applications",value:d.${sourceTypeExport}.WINDOW,icon:h.BrowserIcon},{name:"Camera",value:d.${sourceTypeExport}.CAMERA,icon:x.VideoIcon}];return H||e.splice(1,0,{name:ec.intl.string(ec.t.slM8rG),value:d.${sourceTypeExport}.SCREEN,icon:p.${screenIconExport}}),e},[H])}`;
        const enhanceOption = { name: "Stream Enhancer", value: "stream_enhance", icon: "enhance" };
        const sandbox = {
            i: { useMemo: (getOptions: () => SourceOption[]) => getOptions() },
            d: { [sourceTypeExport]: { WINDOW: "window", CAMERA: "camera", SCREEN: "screen" } },
            h: { BrowserIcon: "browser" },
            x: { VideoIcon: "camera" },
            p: { [screenIconExport]: "screen" },
            ec: { intl: { string: (key: string) => key }, t: { slM8rG: "Entire Screen" } },
            streamEnhancer: {
                getGoLiveStreamEnhanceSourceType: () => enhanceOption.value,
                getGoLiveStreamEnhanceSourceOption: () => enhanceOption
            }
        };
        const getOptions: (hideScreen: boolean) => SourceOption[] = vm.runInNewContext(`(${applySourceOptionsPatch(source)})`, sandbox);

        for (const hideScreen of [false, true]) {
            const options = getOptions(hideScreen);
            assert.deepEqual([...options].map(option => option.value), hideScreen
                ? ["window", "camera", "stream_enhance"]
                : ["window", "screen", "camera", "stream_enhance"]);
            assert.equal(options.at(-1), enhanceOption);
            assert.equal(options.find(option => option.value === "screen")?.icon, hideScreen ? undefined : "screen");
        }
    });
}

test("StreamEnhancer source tab patch applies to the current Discord module", { skip: !process.env.STREAM_ENHANCER_MODULE }, () => {
    const path = process.env.STREAM_ENHANCER_MODULE;
    assert.ok(path);
    const source = readFileSync(path, "utf8");
    assert.ok(typeof sourceOptionsPatch.find === "string");
    assert.ok(source.includes(sourceOptionsPatch.find));
    assert.doesNotThrow(() => new vm.Script(`({${applySourceOptionsPatch(source)}})`));
});
