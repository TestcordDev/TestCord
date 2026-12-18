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

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

function readSrc(relPath: string): string {
    return readFileSync(new URL(`../src/${relPath}`, import.meta.url), "utf8");
}

function getPatch(relPath: string, marker: string, extraCtx: Record<string, unknown> = {}): Patch {
    const content = readSrc(relPath);
    const source = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
    const plugin = source.statements.find(ts.isExportAssignment)?.expression;
    assert.ok(plugin && ts.isCallExpression(plugin));
    const [definition] = plugin.arguments;
    assert.ok(ts.isObjectLiteralExpression(definition));
    const patches = definition.properties.find(property => property.name?.getText(source) === "patches");
    assert.ok(patches && ts.isPropertyAssignment(patches) && ts.isArrayLiteralExpression(patches.initializer));
    const patch = patches.initializer.elements.find(element => element.getText(source).includes(marker));
    assert.ok(patch, `Could not find patch containing ${marker} in ${relPath}`);
    return vm.runInNewContext(`(${patch.getText(source)})`, {
        settings: { store: new Proxy({}, { get: () => true }) },
        ...extraCtx,
    });
}

function getJunkCleanupPatch(settingKey: string): Patch {
    const relPath = "testcordplugins/vc-junkCleanup-main/patches.ts";
    const content = readSrc(relPath);
    const source = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
    for (const stmt of source.statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        for (const decl of stmt.declarationList.declarations) {
            if (decl.name.getText(source) !== "Patches" || !decl.initializer || !ts.isObjectLiteralExpression(decl.initializer)) continue;
            const prop = decl.initializer.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === settingKey);
            assert.ok(prop && ts.isPropertyAssignment(prop), `Missing JunkCleanup patch ${settingKey}`);
            const def = vm.runInNewContext(`(${prop.initializer.getText(source)})`, {});
            return Array.isArray(def.patches) ? def.patches[0] : def.patches;
        }
    }
    assert.fail(`Could not find Patches in ${relPath}`);
}

function applyPatch(patch: Patch, source: string, pluginRef = "plugin"): string {
    const find = canonicalizeMatch(patch.find);
    assert.ok(typeof find === "string" ? source.includes(find) : find.test(source), `find failed: ${String(patch.find)}`);
    for (const replacement of [patch.replacement].flat()) {
        const match = canonicalizeMatch(replacement.match);
        const replace = canonicalizeReplace(replacement.replace, pluginRef);
        assert.ok(typeof match !== "string" && typeof replace === "string");
        const next = source.replace(match, replace);
        assert.notEqual(next, source, `replacement had no effect: ${String(replacement.match)}`);
        source = next;
    }
    return source;
}

const BADGE_DIR_STABLE =
    'function Panel(e){let{transitionState:t,selectedBadgeId:a,targetUserId:r}=e;' +
    'let i=useStateFromStores([b.A],()=>null!=r?b.A.getBadges(r):[],[r]),' +
    '{earnable:o,owned:s}=React.useMemo(()=>(0,g.x)(i),[i]),' +
    'K=null!=a?getBadgeById(i,a):void 0,J=K??Z,W=!$&&!P;' +
    'function onEdit(){closeModal(),ed.A.setState({isOpen:!0}),(0,oe.x)({userId:r})}' +
    'return (0,i.jsx)("div",{role:"tabpanel",children:[(0,i.jsx)("div",{className:cls.c,children:(0,i.jsx)(Btn.A,{onClick:onEdit,size:"sm",text:"Edit"})}),' +
    '(0,i.jsx)("div",{children:[(0,i.jsx)("div",{className:"BadgeDirectoryPanel"}),null!=J&&(0,i.jsx)(Detail,{badge:J,isViewingOtherUser:P,displayedUserId:r}),!P&&W]})]});}';

const BADGE_DIR_CANARY_698709 =
    'function Panel(e){let{transitionState:t,selectedBadgeId:a,targetUserId:r}=e;' +
    'let i=useStateFromStores([b.A],()=>null!=r?b.A.getBadges(r):[],[r]),' +
    '{earnable:o,owned:s}=React.useMemo(()=>(0,g.x)(i),[i]),' +
    'Z=null!=a?getBadgeById(i,a):void 0,q=Z??J;React.useLayoutEffect(()=>{track({badge:q,displayedUserId:r,isSociallyNavigated:R})},[r,R,track,q]);let W=!$&&!P;' +
    'function onEdit(){closeModal(),ed.A.setState({isOpen:!0}),(0,oe.x)({userId:r})}' +
    'return (0,i.jsx)("div",{role:"tabpanel",children:[(0,i.jsx)("div",{className:cls.c,children:(0,i.jsx)(Btn.A,{onClick:onEdit,size:"sm",text:"Edit"})}),' +
    '(0,i.jsx)("div",{children:[(0,i.jsx)("div",{className:"BadgeDirectoryPanel"}),null!=q&&(0,i.jsx)(Detail,{badge:q,isViewingOtherUser:P,displayedUserId:r}),!P&&W]})]});}';

const BADGE_OPENER_CANARY_470739 =
    'function openBadgeDirectoryModal(e){openModalLazy(()=>loadChunk(),{onCloseCallback:()=>{track({actionName:"badge_directory_closed"})}})}';

test("BadgeAPI and EquiTweaks target BadgeDirectoryPanel on both Stable 697750 and Canary 698709 (and skip Canary opener 470739)", () => {
    const badgeApiPatch = getPatch("plugins/_api/badges/index.tsx", '"BadgeDirectoryPanel"');
    const equiTweaksPatch = getPatch("equicordplugins/equiTweaks/index.tsx", '"BadgeDirectoryPanel"');

    // Must NOT match the Canary 470739 opener module that only has badge_directory_closed
    assert.equal(BADGE_OPENER_CANARY_470739.includes(String(badgeApiPatch.find)), false);
    assert.equal(BADGE_OPENER_CANARY_470739.includes(String(equiTweaksPatch.find)), false);

    for (const [label, src] of [
        ["Stable 697750", BADGE_DIR_STABLE],
        ["Canary 698709", BADGE_DIR_CANARY_698709],
    ] as const) {
        const afterBadgeApi = applyPatch(badgeApiPatch, src, "BadgeAPI");
        assert.doesNotThrow(() => new Function(afterBadgeApi), `${label} BadgeAPI syntax`);

        const afterBoth = applyPatch(equiTweaksPatch, afterBadgeApi, "EquiTweaks");
        assert.ok(afterBoth.includes("EquiTweaks.visibleDirectoryBadge("), `${label} visibleDirectoryBadge missing`);
        assert.ok(afterBoth.includes("EquiTweaks.filterBadges(BadgeAPI.getCombinedDirectoryBadges("), `${label} chained filterBadges missing`);
        assert.doesNotThrow(() => new Function(afterBoth), `${label} BadgeAPI+EquiTweaks syntax`);
    }
});

test("JunkCleanup removeChatboxGifsButton and removeChatboxStickerButton match ChannelTextAreaButtons (module 12764)", () => {
    const giftPatch = getJunkCleanupPatch("removeChatboxGiftButton");
    const gifsPatch = getJunkCleanupPatch("removeChatboxGifsButton");
    const stickerPatch = getJunkCleanupPatch("removeChatboxStickerButton");

    const src =
        'function ChannelTextAreaButtons(e){let t=useContext("ChannelTextAreaButtons"),n=[];' +
        'if(e.gifts?.button!=null)n.push("gift");' +
        'if(e.gifs?.button!=null)n.push("gif");' +
        'if(e.stickers?.button!=null)n.push("sticker");' +
        'return n;}';

    let patched = applyPatch(giftPatch, src);
    patched = applyPatch(gifsPatch, patched);
    patched = applyPatch(stickerPatch, patched);

    assert.ok(patched.includes("if(false)n.push(\"gift\")"));
    assert.ok(patched.includes("if(false)n.push(\"gif\")"));
    assert.ok(patched.includes("if(false)n.push(\"sticker\")"));
    assert.doesNotThrow(() => new Function(patched));
});

test("NoNitroUpsell and CharacterCounter apply cleanly alone and together in either order on module 194640", () => {
    const noNitroPatch = getPatch("equicordplugins/noNitroUpsell/index.ts", "PREMIUM_UPSELL_VIEWED");
    const charCounterPatch = getPatch("plugins/characterCounter/index.tsx", "PREMIUM_UPSELL_VIEWED");

    // Exact 194640 shape: 44 chars between .PREMIUM_UPSELL); and .PREMIUM_UPSELL_VIEWED,
    // which becomes 56 chars after the first plugin inserts "return null;" (previously broke {0,50}).
    const src =
        'function Upsell(e){let{analyticsLocations:d}=(0,p.Ay)(m.A.PREMIUM_UPSELL);' +
        'return(i.useEffect(()=>{T.default.track(R.HAw.PREMIUM_UPSELL_VIEWED,{type:"longer messages inline"})},[]),' +
        '(0,i.jsx)(Tooltip,{text:"PREMIUM_MESSAGE_LENGTH_UPSELL_TOOLTIP"}));}';

    const canonicalNoNitro = { ...noNitroPatch, find: "PREMIUM_MESSAGE_LENGTH_UPSELL_TOOLTIP" };
    const canonicalCharCounter = { ...charCounterPatch, find: "PREMIUM_MESSAGE_LENGTH_UPSELL_TOOLTIP" };

    const aThenB = applyPatch(canonicalCharCounter, applyPatch(canonicalNoNitro, src, "NoNitro"), "CharCounter");
    const bThenA = applyPatch(canonicalNoNitro, applyPatch(canonicalCharCounter, src, "CharCounter"), "NoNitro");

    assert.ok(aThenB.includes(".PREMIUM_UPSELL);return null;return null;return("));
    assert.ok(bThenA.includes(".PREMIUM_UPSELL);return null;return null;return("));
    assert.doesNotThrow(() => new Function(aThenB));
    assert.doesNotThrow(() => new Function(bThenA));
});

test("GoofcordSecurity avoids desktop session-revocation triggers and guards WebRTC double-wrap", () => {
    const nativeSrc = readSrc("testcordplugins/goofcordsec/native.ts");
    const indexSrc = readSrc("testcordplugins/goofcordsec/index.tsx");
    const webrtcSrc = readSrc("testcordplugins/webRtcLeakPrevent/index.tsx");

    // auth/location-metadata must not be in default blocklists or request interceptor
    assert.equal(nativeSrc.includes("auth/location-metadata"), false);
    assert.equal(indexSrc.includes("auth/location-metadata"), false);

    // spoofChrome must skip official Discord Desktop and default off on desktop
    assert.ok(nativeSrc.includes("if (!IS_VESKTOP && !IS_EQUIBOP)"));
    assert.ok(indexSrc.includes("default: IS_VESKTOP || IS_EQUIBOP"));

    // First-party Discord/captcha host helper must exist and guard stripReferer & sendDnt
    assert.ok(nativeSrc.includes("isFirstPartyDiscordOrCaptchaUrl"));
    assert.ok(nativeSrc.includes("!isFirstParty"));

    // Transpile and evaluate isFirstPartyDiscordOrCaptchaUrl directly
    const helperMatch = nativeSrc.match(/const FIRST_PARTY_OR_CAPTCHA_SUFFIXES = \[[\s\S]*?\];\s*function isFirstPartyDiscordOrCaptchaUrl[\s\S]*?\n\}/);
    assert.ok(helperMatch, "Could not extract isFirstPartyDiscordOrCaptchaUrl");
    const jsHelper = ts.transpileModule(helperMatch[0], { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const isFirstParty = vm.runInNewContext(`(() => { ${jsHelper}; return isFirstPartyDiscordOrCaptchaUrl; })()`, { URL }) as (u: string) => boolean;

    assert.equal(isFirstParty("https://discord.com/api/v9/users/@me"), true);
    assert.equal(isFirstParty("https://canary.discord.com/api/v9/auth/location-metadata"), true);
    assert.equal(isFirstParty("https://cdn.discordapp.com/avatars/1/a.png"), true);
    assert.equal(isFirstParty("https://js.hcaptcha.com/1/api.js"), true);
    assert.equal(isFirstParty("https://challenges.cloudflare.com/turnstile/v0/api.js"), true);
    assert.equal(isFirstParty("https://example.com/pixel.gif"), false);
    assert.equal(isFirstParty("https://notdiscord.com/api"), false);
    assert.equal(isFirstParty("https://evil-discord.com/"), false);
    assert.equal(isFirstParty("not-a-url"), false);

    // Both GoofcordSecurity and WebRTCLeakPrevent share the same double-wrap marker
    assert.ok(indexSrc.includes("__testcordWebRtcRelayPatched"));
    assert.ok(webrtcSrc.includes("__testcordWebRtcRelayPatched"));
});

test("mergePluginFeatures silences redundant canonical startPlugin log", () => {
    const pmSrc = readSrc("api/PluginManager.ts");
    const mergedSrc = readSrc("utils/mergedPlugins.tsx");

    assert.ok(pmSrc.includes('export const startPlugin = traceFunction("startPlugin", function startPlugin(p: Plugin, silent = false)'));
    assert.ok(pmSrc.includes('if (silent) logger.debug("Starting plugin", name);'));
    assert.ok(pmSrc.includes('else logger.info("Starting plugin", name);'));
    assert.ok(mergedSrc.includes("startPlugin(plugin, plugin.name === canonical)"));
});

test("OverlayFix guards non-Windows platforms and non-configurable DiscordNative", () => {
    const overlaySrc = readSrc("testcordplugins/overlayFix/index.tsx");
    assert.ok(overlaySrc.includes('platform === "win32"'));
    assert.ok(overlaySrc.includes("if (!isWindows) return;"));
    assert.ok(overlaySrc.includes('Object.getOwnPropertyDescriptor(window, "DiscordNative")'));
    assert.ok(overlaySrc.includes("desc.configurable === false"));
});
