/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

import { getPluginTarget } from "../scripts/utils.mjs";
import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

function readRepo(relPath: string): string {
    return readFileSync(new URL(`../${relPath}`, import.meta.url), "utf8");
}

function getPatch(relPath: string, marker: string): Patch {
    const content = readRepo(relPath);
    const source = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
    const plugin = source.statements.find(ts.isExportAssignment)?.expression;
    assert.ok(plugin && ts.isCallExpression(plugin));
    const [definition] = plugin.arguments;
    assert.ok(ts.isObjectLiteralExpression(definition));
    const patches = definition.properties.find(property => property.name?.getText(source) === "patches");
    assert.ok(patches && ts.isPropertyAssignment(patches) && ts.isArrayLiteralExpression(patches.initializer));
    const patch = patches.initializer.elements.find(element => element.getText(source).includes(marker));
    assert.ok(patch, `Could not find patch containing ${marker} in ${relPath}`);
    return vm.runInNewContext(`(${patch.getText(source)})`, {});
}

function applyPatch(src: string, patch: Patch): string {
    const replacements = Array.isArray(patch.replacement) ? patch.replacement : [patch.replacement];
    let out = src;
    for (const rep of replacements) {
        const match = canonicalizeMatch(rep.match);
        const replace = canonicalizeReplace(rep.replace as string, 'Vencord.Plugins.plugins["CustomAppIcons"]');
        const next = out.replace(match, replace);
        assert.notEqual(next, out, `Replacement ${match} had no effect`);
        out = next;
    }
    return out;
}

test("CustomAppIcons mounts Add/Remove controls in Appearance Settings (module 841915) and produces valid JS", () => {
    const patch = getPatch("src/testcordplugins/CustomAppIcons/index.tsx", ".APPEARANCE_IN_APP_ICON,");
    const sample = 'function _m(e,t,n){let ne=(0,S.E2)(f.WebUserSettings.APPEARANCE_IN_APP_ICON,{useSearchTerms:()=>[V.intl.string(V.t.gnwxvT)],Component:function(){let e=(0,t6.GV)(),{ref:t,...n}=(0,t5._u)({orientation:"horizontal",labelledBy:e}),i=(0,I.bG)([tq.A],()=>tq.A.isUpsellPreview);return(0,Z.Ay)(()=>{}),(0,x.jsx)("div",{...n,ref:t,children:(0,x.jsx)(Q.B,{direction:"horizontal",wrap:!0,gap:8,children:(0,x.jsx)(t4.m,{disabled:i,size:t0.N8.SIZE_48})})})}});}';

    assert.ok(sample.includes(patch.find as string));
    const patched = applyPatch(sample, patch);
    assert.match(patched, /\(0,x\.jsxs\)\("div",\{\.\.\.n,ref:t,children:\[\(0,x\.jsx\)\(Q\.B,\{direction:"horizontal",wrap:!0,gap:8,children:\(0,x\.jsx\)\(t4\.m,\{disabled:i,size:t0\.N8\.SIZE_48\}\)\}\),Vencord\.Plugins\.plugins\["CustomAppIcons"\]\.renderButtons\(\)\]\}\)/);
    assert.doesNotThrow(() => new Function(patched));
});

test("PanelLayout clears borders on non-outlined button styles so high-contrast redGlow borders do not persist", () => {
    const src = readRepo("src/testcordplugins/PanelLayout/index.tsx");
    const switchStart = src.indexOf("switch (st.buttonStyle)");
    assert.ok(switchStart >= 0);
    const switchBlock = src.slice(switchStart, src.indexOf("// Opacity", switchStart));

    for (const styleCase of ['case "filled":', 'case "pill":', 'case "square":', "default:"]) {
        const idx = switchBlock.indexOf(styleCase);
        assert.ok(idx >= 0, `Missing ${styleCase}`);
        const end = switchBlock.indexOf("break;", idx);
        const body = switchBlock.slice(idx, end);
        assert.ok(body.includes("border: none !important;"), `${styleCase} must clear border`);
    }

    assert.ok(switchBlock.includes("border: 1.5px solid var(--background-modifier-accent, var(--border-muted)) !important;"));
});

test("getPluginTarget recognizes .js and .jsx single-file and index userplugin targets", () => {
    assert.equal(getPluginTarget("myPlugin.desktop.js"), "desktop");
    assert.equal(getPluginTarget("myPlugin.web.jsx"), "web");
    assert.equal(getPluginTarget("myPlugin.dev.js"), "dev");
    assert.equal(getPluginTarget("myPlugin.js"), null);
    assert.equal(getPluginTarget("myPlugin.jsx"), null);
    assert.equal(getPluginTarget("myPlugin.desktop/index.js"), "desktop");
    assert.equal(getPluginTarget("myPlugin.web/index.jsx"), "web");
    assert.equal(getPluginTarget("myPlugin.desktop.ts"), "desktop");
    assert.equal(getPluginTarget("myPlugin.ts"), null);
});

test("UserPlugins build discovery preserves .js directory names and skips hidden/underscore folders", () => {
    const commonSrc = readRepo("scripts/build/common.mjs");
    assert.ok(commonSrc.includes("file.isDirectory()\n                        ? fileName\n                        : fileName.replace(allowedFileRegex, \"\")"));
    assert.ok(commonSrc.includes("if (name) {\n                                excludedCode +="));

    const buildSrc = readRepo("scripts/build/build.mjs");
    assert.ok(buildSrc.includes('if (fileName.startsWith("_") || fileName.startsWith(".")) continue;'));

    const nativeSrc = readRepo("src/equicordplugins/userpluginInstaller.dev/native.ts");
    assert.ok(nativeSrc.includes('item.isDirectory() && !item.name.startsWith("_") && !item.name.startsWith(".")'));

    const settingsTabSrc = readRepo("src/equicordplugins/userpluginInstaller.dev/components/SettingsTab.tsx");
    assert.ok(settingsTabSrc.includes("function findLoadedUserplugin("));
    assert.ok(settingsTabSrc.includes("ExcludedPlugins[plugin.name]"));
});
