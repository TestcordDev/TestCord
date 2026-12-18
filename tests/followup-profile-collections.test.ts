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
import type { Patch } from "../src/utils/types";

const MODAL_TAIL = '}),!u.isNonUserBot()&&(0,i.jsx)(sr,{userId:u.id})]}),(0,i.jsx)(cM,{displayProfile:x,profileEffectOverride:T,isHovering:$}),null!=O&&(0,i.jsx)(w.A,{frame:O,filterLayer:cw,fadeIn:R})]})';

// Verbatim excerpts from the captured unpatched Canary modules (timeOrigin 1797488929120.2).
const POPOUT = 'j&&(0,s.jsx)(eT.A,{user:i,widgets:n?.widgets,onOpenUserProfileModal:t}),(0,s.jsx)(eN.A,{user:i,currentUser:l,guildId:r?.id,onOpenUserProfileModal:t,onClose:u}) ... (0,p.Eq)(ed,"UserProfilePopout")';
const ACCOUNT = '!Q&&Y&&(0,i.jsx)(nT.A,{user:t,widgets:_?.widgets,onOpenUserProfileModal:j}),!J&&(0,i.jsx)(ng.A,{user:t,currentUser:t,onOpenUserProfileModal:j,onClose:n}) ... location:"UserProfileAccountPopout"';
const SIDEBAR = '.SIDEBAR].avatarSize,onOpenProfile:r?void 0:E}),(0,l.jsx)(aF.A,{user:n,channelId:i.id,themeType:aI.d.SIDEBAR,disableToolbar:n.bot})]}),(0,l.jsx)(o$,{user:n,currentUser:t,displayProfile:o,channel:i,isHoveringOrFocusing:null==f.interactionType&&p,onOpenProfile:r?void 0:E})]})';
const MODAL = 'parentComponent:"UserProfileModalV2",children:[' + MODAL_TAIL;

function loadPatches(): Patch[] {
    const source = readFileSync(new URL("../src/equicordplugins/_api/profileCollections.ts", import.meta.url), "utf8");
    const module = { exports: {} };
    vm.runInNewContext(esbuild.transformSync(source, { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports,
        require(name: string) {
            if (name === "@utils/constants") return { Devs: { thororen: {} } };
            if (name === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin };
            throw new Error(`Unexpected import ${name}`);
        }
    });
    return (module.exports as { default: { patches: Patch[]; }; }).default.patches;
}

const patches = loadPatches();

function patchWithFind(find: string) {
    const matches = patches.filter(patch => patch.find === find);
    assert.equal(matches.length, 1, `exactly one patch for ${find}`);
    return matches[0];
}

function matchesFind(find: Patch["find"], source: string) {
    const canonical = canonicalizeMatch(find);
    return typeof canonical === "string" ? source.includes(canonical) : canonical.test(source);
}

function applyReplacement(source: string, patch: Patch) {
    const replacements = Array.isArray(patch.replacement) ? patch.replacement : [patch.replacement];
    for (const replacement of replacements) {
        const match = canonicalizeMatch(replacement.match);
        const replace = replacement.replace;
        if (typeof match === "string" || typeof replace !== "string") throw new Error("expected regex replacement");
        assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1, String(match));
        source = source.replace(match, replace);
    }
    return source;
}

test("profile collection patches match the captured Canary module anchors", () => {
    assert.equal(patches.some(patch => patch.find === "MODAL_V2,onClose:"), false);
    assert.equal(matchesFind(patches[0].find, POPOUT), true);
    assert.equal(matchesFind(patches[0].find, 'function A(e){let{exposureLocation:I="UserProfilePopout"}=e}'), false, "the unrelated UserProfilePopout label module must not consume the popout patch");
    for (const [source, patch] of [
        [POPOUT, patches[0]],
        [ACCOUNT, patches[1]],
        [SIDEBAR, patches[2]],
        [MODAL, patches[3]]
    ] as const) {
        assert.ok(matchesFind(patch.find, source), String(patch.find));
        assert.match(applyReplacement(source, patch), /Vencord\.Api\.ProfileCollections\.renderProfileCollections/);
    }
});

test("full profile modal injects collections after the profile details note", () => {
    const modal = patchWithFind('parentComponent:"UserProfileModalV2"');
    const source = 'function Details(e){let u=e.user,x=e.displayProfile,T=e.profileEffectOverride,$=e.isHovering;return (0,i.jsxs)("div",{children:[(0,i.jsxs)("div",{children:[(0,i.jsx)(note,{userId:u.id}),'
        + '!u.isNonUserBot()&&(0,i.jsx)(sr,{userId:u.id})]}),(0,i.jsx)(cM,{displayProfile:x,profileEffectOverride:T,isHovering:$})]})}';
    const patched = applyReplacement(source, modal);
    assert.doesNotThrow(() => new vm.Script(patched));

    const calls: Array<{ user: { id: string; }; isSideBar: boolean; }> = [];
    const Details = vm.runInNewContext(`${patched};Details`, {
        Vencord: { Api: { ProfileCollections: { renderProfileCollections: (props: typeof calls[number]) => { calls.push(props); return "collection"; } } } },
        i: {
            jsx: (type: unknown, props: unknown) => ({ type, props }),
            jsxs: (type: unknown, props: unknown) => ({ type, props })
        },
        note: "note",
        sr: "sr",
        cM: "cM"
    }) as (props: object) => { props: { children: Array<{ props: { children: unknown[]; }; }>; }; };
    const user = { id: "viewed", isNonUserBot: () => false };
    const rendered = Details({ user, displayProfile: {}, profileEffectOverride: null, isHovering: false });
    const children = rendered.props.children[0].props.children;
    assert.equal(children.length, 3);
    assert.equal((children[0] as { type: string; }).type, "note");
    assert.equal((children[1] as { type: string; }).type, "sr");
    assert.equal(children[2], "collection");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].user, user);
    assert.equal(calls[0].isSideBar, false);
});

interface Element {
    type: unknown;
    props: Record<string, unknown>;
}

function collectionHarness() {
    const state: unknown[] = [];
    const effects: Array<{ deps: unknown[]; cleanup?: () => void; }> = [];
    const pending: Array<() => void> = [];
    const frames = new Map<number, () => void>();
    const timers = new Map<number, () => void>();
    let slot = 0;
    let nextId = 0;
    let updates = 0;
    let hookCount: number | undefined;
    const React = {
        createElement: (type: unknown, props: Record<string, unknown>, ...children: unknown[]): Element => ({
            type, props: children.length ? { ...props, children: children[0] } : props
        })
    };
    const common = {
        useState(initial: unknown) {
            const index = slot++;
            if (!(index in state)) state[index] = initial;
            return [state[index], (value: unknown) => {
                updates++;
                state[index] = typeof value === "function" ? value(state[index]) : value;
            }];
        },
        useEffect(callback: () => (() => void) | undefined, deps: unknown[]) {
            const index = slot++;
            const previous = effects[index];
            if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
                pending.push(() => {
                    previous?.cleanup?.();
                    effects[index] = { deps, cleanup: callback() };
                });
            }
        },
        UserStore: { getUser: (id: string) => id === "missing" ? undefined : { id } }
    };
    const source = readFileSync(new URL("../src/api/ProfileCollections.tsx", import.meta.url), "utf8");
    const code = esbuild.transformSync(source, { loader: "tsx", format: "cjs" }).code;
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, React,
        require: (name: string) => {
            if (name === "@webpack/common") return common;
            if (name === "@components/ErrorBoundary") return { default: "boundary" };
            if (name === "@utils/Logger") return { Logger: class { error() { } } };
            throw new Error(`Unexpected import ${name}`);
        },
        requestAnimationFrame: (callback: () => void) => { frames.set(++nextId, callback); return nextId; },
        cancelAnimationFrame: (id: number) => frames.delete(id),
        setTimeout: (callback: () => void) => { timers.set(++nextId, callback); return nextId; },
        clearTimeout: (id: number) => timers.delete(id)
    });
    const api = module.exports as {
        addProfileCollection: (id: string, render: (props: Record<string, unknown>) => unknown, priority?: number) => void;
        removeProfileCollection: (id: string) => void;
        renderProfileCollections: (props: Record<string, unknown>) => Element;
        renderProfileCollectionsForUser: (id: string, isSideBar?: boolean) => Element | null;
    };
    const run = (callbacks: Map<number, () => void>) => {
        for (const [id, callback] of callbacks) {
            callbacks.delete(id);
            callback();
        }
    };
    return {
        api,
        render(props: Record<string, unknown>) {
            slot = 0;
            const element = api.renderProfileCollections(props);
            assert.equal(typeof element.type, "function");
            const result = (element.type as (props: Record<string, unknown>) => Element[] | null)(element.props);
            if (hookCount !== undefined) assert.equal(slot, hookCount, "hook count stays stable across profile states");
            hookCount = slot;
            while (pending.length) pending.shift()?.();
            return result;
        },
        advance() { run(frames); run(timers); },
        unmount() { effects.forEach(effect => effect.cleanup?.()); },
        get updates() { return updates; },
        get queued() { return frames.size + timers.size; }
    };
}

test("a mounted empty profile renders a collection registered later", () => {
    const h = collectionHarness();
    const props = { user: { id: "viewed" }, isSideBar: false };
    assert.equal(h.render(props), null);
    const Collection = () => "existing collection";
    h.api.addProfileCollection("existing", Collection);
    assert.equal(h.render(props), null);
    h.advance();
    const rendered = h.render(props);
    assert.ok(rendered);
    assert.equal(rendered.length, 1);
    assert.equal((rendered[0].props.children as Element).type, Collection);
    h.unmount();
});
