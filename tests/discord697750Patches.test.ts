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

function getPatch(relPath: string, marker: string): Patch {
    const content = readFileSync(new URL(`../src/${relPath}`, import.meta.url), "utf8");
    const source = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
    const plugin = source.statements.find(ts.isExportAssignment)?.expression;
    assert.ok(plugin && ts.isCallExpression(plugin));
    const [definition] = plugin.arguments;
    assert.ok(ts.isObjectLiteralExpression(definition));
    const patches = definition.properties.find(property => property.name?.getText(source) === "patches");
    assert.ok(patches && ts.isPropertyAssignment(patches) && ts.isArrayLiteralExpression(patches.initializer));
    const patch = patches.initializer.elements.find(element => element.getText(source).includes(marker));
    assert.ok(patch, `Could not find patch containing ${marker} in ${relPath}`);
    return vm.runInNewContext(`(${patch.getText(source)})`, { settings: { store: { keybinds: true } } });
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

test("BetterBackreading MessageManager patch avoids TDZ when inner let shadows function name M", () => {
    const patch = getPatch("equicordplugins/betterBackreading/index.tsx", '"MessageManager.initialFetch"');
    const moduleSrc =
        'let P="MessageManager.initialFetch";' +
        'function M(e){let{guildId:t,channelId:n,messageId:a,forceFetch:s,isPreload:d}=e;' +
        'let M=s;if(M)return jumpToMessage({channelId:n,messageId:a,flash:!0});' +
        'else if(N?.isThread()&&!0)return fetchMessages({channelId:n,limit:(0,y.h)("MessageManager.threadStart"),before:null});' +
        'return "ok:" + n + ":" + M;}';

    const patched = applyPatch(patch, moduleSrc);
    let savedReplay: ((opts: any) => unknown) | null = null;
    let deferred = true;
    const calls: string[] = [];

    const open = vm.runInNewContext(`(() => { ${patched}; return M; })()`, {
        plugin: {
            getMessageCount: (limit: number) => limit,
            deferChannelOpen(opts: any, replay: (o: any) => unknown) {
                calls.push(`defer:${opts.channelId}`);
                if (deferred) {
                    deferred = false;
                    savedReplay = replay;
                    return true;
                }
                return false;
            },
            prepareChannelOpen(opts: any) {
                calls.push(`prepare:${opts.channelId}`);
                return opts;
            },
            getOpeningJumpOptions: () => ({ flash: true }),
            getOpeningMode: () => "default",
        },
        N: { isThread: () => false },
        y: { h: () => 50 },
        jumpToMessage: () => "jumped",
        fetchMessages: () => "fetched",
    }) as (opts: any) => unknown;

    // Must not throw ReferenceError: Cannot access 'M' before initialization
    assert.equal(open({ guildId: "g1", channelId: "c1", messageId: null, forceFetch: false, isPreload: false }), undefined);
    assert.ok(savedReplay, "deferChannelOpen should receive a replay function");
    assert.equal(savedReplay!({ guildId: "g1", channelId: "c1", messageId: null, forceFetch: false, isPreload: false }), "ok:c1:false");
    assert.deepEqual(calls, ["defer:c1", "defer:c1", "prepare:c1"]);
});

test("BetterBackreading restoreScroll patch matches Discord 697750 restoreSavedScroll guard", () => {
    const patch = getPatch("equicordplugins/betterBackreading/index.tsx", '"restoreScroll(){"');
    const src =
        'class Scroller {' +
        'restoreScroll(){if(this.isInitialized())return;let{initialScrollTop:e}=this;this.initialScrollTop=void 0;' +
        'let t=ir(this.props.messages);null!=t?this.scrollToMessage({jumpTargetId:t}):' +
        'this.props.hasUnreads&&!(this.restoreSavedScroll&&null!=e)&&this.props.channel.type!==ei.rbe.GUILD_VOICE?' +
        'this.scrollToNewMessages():this.setScrollToBottom()}' +
        'scrollToMessage(){return this.getOffsetOrientationFromNode(e,"middle",this.props.hasUnreads?this.newMessageBarBuffer():16)}' +
        'updateStoreDimensions(e){}' +
        'handleUserScrollGesture=()=>{};' +
        'handleMouseDown=e=>{};' +
        '}';

    const patched = applyPatch(patch, src);
    assert.ok(patched.includes('plugin.getChannelOpenScrollMode(this)==="default"&&this.props.hasUnreads&&!(this.restoreSavedScroll&&null!=e)&&this.props.channel.type'));
    assert.doesNotThrow(() => new Function(patched));
});

test("ContextMenuAPI data-popover-layer patch preserves intermediate positionKey useLayoutEffect (module 508382)", () => {
    const patch = getPatch("plugins/_api/contextMenu.ts", '"data-popover-layer"');
    const src =
        'function p(){let f="data-popover-layer",K=(0,s.fI)(),{refs:$,floatingStyles:z,placement:X,middlewareData:q,update:Q,context:J}=(0,s.we)({nodeId:K,placement:R,open:g,onOpenChange:T,strategy:P,middleware:Y,whileElementsMounted:H?(e,t,n)=>(0,l.ll)(e,t,n,{ancestorScroll:null==O,ancestorResize:null==O,layoutShift:null==O}):void 0});r.useLayoutEffect(()=>{g&&null!=j&&Q()},[g,j,Q]),r.useLayoutEffect(()=>{null!=O?$.setPositionReference({getBoundingClientRect:()=>O}):null!=C&&$.setReference(C)},[$,O,C]);}';

    const patched = applyPatch(patch, src);
    assert.ok(patched.includes("elements:_vcRef?{reference:_vcRef}:void 0,nodeId:K"));
    assert.ok(patched.includes("r.useLayoutEffect(()=>{g&&null!=j&&Q()},[g,j,Q]),r.useLayoutEffect(()=>{null!=O?_vcRef!==J.elements.reference&&$.setPositionReference(_vcRef)"));
    assert.doesNotThrow(() => new Function(patched));
});

test("ContextMenuAPI RichTooltip patch matches Discord 697750 asset sizing and preserves useMemo body (module 683063)", () => {
    const patch = getPatch("plugins/_api/contextMenu.ts", '"isRichTooltip:!0,richTooltipPadding:"');
    const src =
        'function mod(e,t,n){"use strict";let m={16:16,20:16,24:24,32:32,48:32,80:64};n.d(t,{},{u:function(e){let{children:t,title:n,titleLineClamp:a,body:g,asset:T,assetSize:S=48,padding:N="default",asContainer:C=!1,element:O="span",position:R="top",align:y="center",spacing:L,caretConfig:b,targetElementRef:D,anchorRef:v,positionKey:P,ariaHidden:M=!1,lineClamp:U,...w}=e,{targetElement:G,setTargetElementRef:x}=(0,h.q)(v,D),{tooltipId:k,isVisible:F,targetElementRef:B,trigger:V}=(0,I.D)({children:t,targetElementRef:x,asContainer:C,containerTag:O,ariaHidden:M,...w}),H=null!=n&&("string"!=typeof n||""!==n),j="object"==typeof T&&null!=T&&!r.isValidElement(T),W=r.useMemo(()=>(0,i.jsxs)("div",{className:s()(p.jk,{[p.eb]:null==T,[p.Sx]:"lg"===N}),children:[null!=T&&(0,i.jsx)("div",{className:p.s,style:{width:S},children:j?(0,i.jsx)(l.v,{...!(0,d.rm)(T)||!(0,o.Ak)(T.illustration)?T:{...T,aspectRatio:"1/1",size:m[S]}}):T}),(0,i.jsxs)("div",{className:p.P_,children:[H&&(0,i.jsx)(u.E,{variant:"body-sm/medium",lineClamp:a,children:n}),(0,i.jsx)(u.E,{variant:"body-sm/normal",color:H?"text-subtle":"text-default",lineClamp:U,children:g})]})]}),[T,S,N,n,a,g,H,j,U]),Y=P??`${(0,A.Xj)(n??"")}|${(0,A.Xj)(g)}`,K=(0,f.j)({shouldShow:F});if(!C&&!r.isValidElement(t))return null;let $=K((e,t)=>t?(0,i.jsx)(E.Bc,{isRichTooltip:!0,richTooltipPadding:N,children:(0,i.jsx)(_.R,{isVisible:F,isRendered:!0,targetElementRef:B,targetElement:G,anchorRef:v,id:k,content:W,position:R,align:y,spacing:L,caretConfig:b,animationStyle:e,positionKey:Y})}):null);return(0,i.jsxs)(i.Fragment,{children:[V,M||null==W?null:(0,i.jsx)(c.A,{id:k,children:W}),$]})}})}';

    const patched = applyPatch(patch, src);
    assert.ok(patched.includes("function _vcRT(_p)"));
    assert.ok(patched.includes("(0,h.q)(v,D,_vcAct)"));
    assert.ok(patched.includes('aspectRatio:"1/1",size:m[S]'));
    assert.doesNotThrow(() => new Function(patched));
});

test("HoverPerformance topOffsetsBySurface patch applies cleanly on Discord 697750 (module 335144)", () => {
    const patch = getPatch("plugins/_core/hoverPerformance.ts", '"topOffsetsBySurface:new Map"');
    const src =
        'let r=(0,n(196765).v)(()=>({topOffsetsBySurface:new Map}));function a(e,t,n){r.setState(i=>{let r=new Map(i.topOffsetsBySurface.get(e));null==n?r.delete(t):r.set(t,n);let a=new Map(i.topOffsetsBySurface);return a.set(e,r),{topOffsetsBySurface:a}})}function l(){null!=i&&a(e,r,i.getBoundingClientRect().bottom)}let o=new ResizeObserver(l);';

    const patched = applyPatch(patch, src);
    assert.ok(patched.includes("let _vcP=i.topOffsetsBySurface.get(e)"));
    assert.doesNotThrow(() => new Function(patched));
});

test("GoofcordSettings keybindActionTypes patch has no dead isDesktop replacement (module 843879)", () => {
    const patch = getPatch("testcordplugins/goofcordSettings/index.tsx", '"keybindActionTypes"');
    const src =
        'let x={keybindActionTypes:1,a:m.isPlatformEmbedded};' +
        'CUSTOM_KEYBINDS_SETTING,{Component:function(){return nC.Av?1:2}};' +
        'SYSTEM_CUSTOM_KEYBINDS_CATEGORY,{useHeaderDecoration:()=>nC.Av?1:2};';

    const patched = applyPatch(patch, src);
    assert.ok(patched.includes("a:true"));
    assert.ok(patched.includes("Component:function(){return true?1:2}"));
    assert.ok(patched.includes("useHeaderDecoration:()=>true?1:2"));
    assert.doesNotThrow(() => new Function(patched));
});
