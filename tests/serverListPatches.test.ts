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

import { canonicalizeMatch } from "../src/utils/patches";

interface Replacement {
    match: RegExp;
    replace: string;
}

interface Patch {
    find: string;
    group?: boolean;
    replacement: Replacement | Replacement[];
}

const serverListSource = readFileSync(new URL("../src/plugins/_api/serverList.ts", import.meta.url), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
const sandbox = {
    definePlugin: (plugin: unknown) => plugin,
    Devs: { kemo: {} },
    EquicordDevs: { Etorix: {} },
    plugin: undefined as { patches: Patch[]; } | undefined
};
vm.runInNewContext(transformSync(serverListSource, { loader: "ts", format: "cjs" }).code, sandbox);
assert.ok(sandbox.plugin);
const exportPatch = sandbox.plugin.patches[0];

const junkCleanupSource = readFileSync(new URL("../src/testcordplugins/vc-junkCleanup-main/patches.ts", import.meta.url), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export default Patches", "globalThis.patches = Patches");
const junkSandbox = { patches: undefined as Record<string, { patches: Patch; }> | undefined };
vm.runInNewContext(transformSync(junkCleanupSource, { loader: "ts", format: "cjs" }).code, junkSandbox);
assert.ok(junkSandbox.patches);
const downloadPatch = junkSandbox.patches.downloadApps.patches;

function applyPatch(code: string, patch: Patch) {
    assert.ok(code.includes(patch.find));
    for (const replacement of [patch.replacement].flat()) {
        const match = canonicalizeMatch(new RegExp(replacement.match.source, replacement.match.flags));
        assert.equal([...code.matchAll(new RegExp(match.source, "g"))].length, 1, String(replacement.match));
        code = code.replace(match, replacement.replace);
    }
    assert.doesNotThrow(() => new vm.Script(`(${code})`));
    return code;
}

function makeFixture(reordered: boolean) {
    const props = reordered
        ? "tooltip:_,showPill:h=!0,lowerBadgeSize:f,id:a"
        : "id:a,tooltip:_,lowerBadgeSize:f,showPill:h=!0";
    return `function(e,t,n){"use strict";n.d(t,{A:()=>tX});
var i=n(1),r=n(2);
let tY=function(e){let{ref:t,...n}=e,{${props}}=n;return(0,i.jsx)("button",{id:a,tooltip:_,lowerBadgeSize:f,showPill:h,ref:t})},tK="DOWNLOAD_APPS",t$=r.lazy(()=>Promise.all([n.e(845832),n.e(396871)]).then(n.bind(n,214010)));
function tX(){let e=r.useState(!1),t=r.useRef(null),a=r.useState(!0);return(0,i.jsx)(tY,{ref:t,id:"app-download-button",selected:e,tooltip:"Download Apps",children:a?(0,i.jsx)(r.Suspense,{fallback:null,children:(0,i.jsx)(t$,{targetElementRef:t})}):null})}}`;
}

interface ButtonProps {
    id: string;
    tooltip: string;
}

function runFixture(code: string) {
    let hooks = 0;
    const react = {
        lazy: (load: unknown) => load,
        useState: (value: unknown) => { hooks++; return [value, () => {}]; },
        useRef: (value: unknown) => { hooks++; return { current: value }; },
        Suspense: "suspense"
    };
    const modules = {
        1: { jsx: (type: unknown, props: ButtonProps) => ({ type, props }) },
        2: react
    };
    const require = Object.assign((id: keyof typeof modules) => modules[id], {
        d(exports: object, getters: Record<string, () => unknown>) {
            for (const [key, get] of Object.entries(getters)) Object.defineProperty(exports, key, { get });
        }
    });
    const exports = {} as {
        A(): { type: unknown; } | null;
        GuildlessServerListItemComponent(props: ButtonProps): { props: ButtonProps; };
    };
    vm.runInNewContext(`(${code})`)({}, exports, require);
    return { exports, getHooks: () => hooks };
}

test("ServerListAPI exports the native button despite the lazy download chunk", () => {
    assert.equal(exportPatch.group, true);
    for (const reordered of [false, true]) {
        const { exports } = runFixture(applyPatch(makeFixture(reordered), exportPatch));
        const download = exports.A();
        assert.ok(download);
        assert.equal(download.type, exports.GuildlessServerListItemComponent);
        const button = exports.GuildlessServerListItemComponent({ id: "vc-ranb-button-container", tooltip: "Read All" });
        assert.equal(button.props.id, "vc-ranb-button-container");
        assert.equal(button.props.tooltip, "Read All");
    }
});

test("Hiding Download Apps preserves hooks and the shared server list button", () => {
    for (const order of [[exportPatch, downloadPatch], [downloadPatch, exportPatch]]) {
        const code = order.reduce(applyPatch, makeFixture(false));
        const { exports, getHooks } = runFixture(code);
        assert.equal(exports.A(), null);
        assert.equal(getHooks(), 3);
        assert.equal(typeof exports.GuildlessServerListItemComponent, "function");
        assert.equal(exports.GuildlessServerListItemComponent({ id: "read-all", tooltip: "Read All" }).props.id, "read-all");
    }
});

test("The shared server list button resolves the explicit native export", () => {
    const source = readFileSync(new URL("../src/components/ServerListItem.tsx", import.meta.url), "utf8");
    assert.match(source, /const GuildlessServerListItem = findExportedComponentLazy\("GuildlessServerListItemComponent"\);/);
});

test("Both patches apply to the current Discord module", { skip: !process.env.SERVER_LIST_MODULE }, () => {
    const path = process.env.SERVER_LIST_MODULE;
    assert.ok(path);
    const source = readFileSync(path, "utf8");
    const code = `function${source.slice(source.indexOf("("))}`;
    applyPatch(applyPatch(code, exportPatch), downloadPatch);
});
