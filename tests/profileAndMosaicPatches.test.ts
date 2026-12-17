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

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

function pluginMembers(path: string, names: string[]): string {
    const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let members: ts.ObjectLiteralElementLike[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(source) === "definePlugin") {
            const [argument] = node.arguments;
            if (argument && ts.isObjectLiteralExpression(argument)) {
                members = argument.properties.filter(property => property.name && names.includes(property.name.getText(source)));
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    assert.equal(members.length, names.length);
    return esbuild.transformSync(`({${members.map(member => member.getText(source)).join(",")}})`, { loader: "tsx" }).code;
}

function applyPatch(source: string, patch: Patch, pluginPath: string): string {
    for (const replacement of [patch.replacement].flat()) {
        const match = canonicalizeMatch(replacement.match);
        assert.ok(typeof match !== "string");
        assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
        assert.ok(typeof replacement.replace === "string");
        source = source.replace(match, canonicalizeReplace(replacement.replace, pluginPath));
    }
    return source;
}

interface WrappedImage {
    index: number;
    children: { props: { children: { original: string; shouldLink: boolean; }; }; };
}

const favoritePlugin = vm.runInNewContext(pluginMembers("../src/equicordplugins/favoriteAnything/index.tsx", ["patches", "renderEmbedMosaicItem"]), {
    React: { createElement: (_type: string, props: { value: number; }, children: unknown) => ({ index: props.value, children }) },
    EmbedMosaicContext: { Provider: "provider" }
}) as { patches: Patch[]; };
const collectionsPlugin = vm.runInNewContext(pluginMembers("../src/equicordplugins/_api/profileCollections.ts", ["patches"])) as { patches: Patch[]; };
const zipPreviewPlugin = vm.runInNewContext(pluginMembers("../src/equicordplugins/zipPreview/index.tsx", ["patches"])) as { patches: Patch[]; };
const zipPlusPlugin = vm.runInNewContext(pluginMembers("../src/testcordplugins/ZIPplus/index.tsx", ["patches"])) as { patches: Patch[]; };

test("ZIP+ preserves adjacent content when ZipPreview patches the same renderer first", () => {
    const source = 'function render(e){let{className:t,url:n,fileName:s,fileSize:a,onClick:i,onContextMenu:c,renderAdjacentContent:u}=e;return(0,r.jsxs)("div",{className:cx()(v.root,t),children:[(0,r.jsxs)("div",{className:v.content,children:[(0,r.jsx)(Icon,{filename:s}),(0,r.jsxs)("div",{className:v.details,children:[(0,r.jsx)("div",{className:v.linkRow,children:(0,r.jsx)(Anchor,{className:v.link,href:n,onClick:i,onContextMenu:c,children:s})}),(0,r.jsx)(Text,{variant:"body-xs/normal",color:"text-muted",children:h().filesize(a)})]})]}),null!=u&&u()]})}';
    const preview = applyPatch(source, zipPreviewPlugin.patches[0], 'Vencord.Plugins.plugins["ZipPreview"]');
    const patched = applyPatch(preview, zipPlusPlugin.patches[0], 'Vencord.Plugins.plugins["ZIP+"]');
    const jsx = (_type: unknown, props: unknown) => props;
    const render = vm.runInNewContext(`${patched};render`, {
        Vencord: { Plugins: { plugins: {
            ZipPreview: { fileClassName: (name: string) => name, renderZipPreview: () => "original preview" },
            "ZIP+": { ZipAttachmentPreview: ({ attachment }) => `${attachment.filename}: ${attachment.url}` }
        } } },
        r: { jsx, jsxs: jsx }, v: {}, Icon: "icon", Anchor: "anchor", Text: "text", cx: () => () => "", h: () => ({ filesize: String })
    }) as (props: { fileName: string; url: string; renderAdjacentContent: () => string; }) => { children: [{ children: string[]; }, string, string]; };
    const { children: [card, adjacent, zipPlus] } = render({
        fileName: "archive.zip", url: "https://example.test/archive.zip", renderAdjacentContent: () => "adjacent content"
    });
    assert.equal(card.children[0], "original preview");
    assert.equal(adjacent, "adjacent content");
    assert.equal(zipPlus, "archive.zip: https://example.test/archive.zip");
});

test("mosaic favorites capture each image index before the renderer shadows it", () => {
    const source = 'class Embed{render(){return this.renderInlineMediaEmbed()}renderInlineMediaEmbed(){return null}}function renderMosaic(images,renderImage){return images.map((image,index)=>{let src=image.url;return{message:null,item:{originalItem:image,type:"IMAGE",downloadUrl:image.url},autoPlayGif:false,getObscureReason:()=>null,renderImageComponent:index=>(0,r.jsx)(r.Fragment,{children:renderImage({...index,src,original:image.url,shouldLink:index.shouldLink,analyticsSource:"Embed"})}),renderVideoComponent:noop}})}';
    assert.equal(favoritePlugin.patches[0].group, true);
    const patched = applyPatch(source, favoritePlugin.patches[0], "favoritePlugin");
    const renderMosaic = vm.runInNewContext(`${patched};renderMosaic`, {
        favoritePlugin,
        r: { Fragment: "fragment", jsx: (type: string, props: unknown) => ({ type, props }) },
        noop: () => null
    }) as (images: Array<{ url: string; }>, render: (props: unknown) => unknown) => Array<{ renderImageComponent: (props: { shouldLink: boolean; }) => WrappedImage; }>;
    const items = renderMosaic([{ url: "first" }, { url: "second" }], props => props);
    for (const [index, item] of items.entries()) {
        const wrapped = item.renderImageComponent({ shouldLink: true });
        assert.equal(wrapped.index, index);
        assert.equal(wrapped.children.props.children.original, index === 0 ? "first" : "second");
        assert.equal(wrapped.children.props.children.shouldLink, true);
    }
});

test("sidebar collections render once with the viewed user even without widgets", () => {
    const source = 'function panel(n,t,o,i){return(0,r.jsx)(Root,{children:[(0,r.jsx)(Inner,{children:[(0,r.jsx)(sB,{user:n,channel:i.id,themeType:s3.d.SIDEBAR,disableToolbar:n.bot})]}),(0,r.jsx)(oC,{user:n,currentUser:t,displayProfile:o,channel:i,isHoveringOrFocusing:!1,onOpenProfile:E})]})}';
    const patched = applyPatch(source, collectionsPlugin.patches[2], "collectionsPlugin");
    const calls: Array<{ user: object; displayProfile: object; isSideBar: boolean; }> = [];
    const panel = vm.runInNewContext(`${patched};panel`, {
        Vencord: { Api: { ProfileCollections: { renderProfileCollections: (props: typeof calls[number]) => { calls.push(props); return "collection"; } } } },
        r: { jsx: (type: string, props: unknown) => ({ type, props }) },
        Root: "root",
        Inner: "inner",
        sB: "sb",
        oC: "oc",
        s3: { d: { SIDEBAR: "SIDEBAR" } },
        E: () => null
    }) as (user: object, currentUser: object, profile: object, channel: object) => { props: { children: unknown[]; }; };

    const user = { id: "1" };
    const profile = { themeColors: null };
    const rendered = panel(user, user, profile, { id: "channel" });
    assert.equal(rendered.props.children.filter(child => child === "collection").length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].user, user);
    assert.equal(calls[0].displayProfile, profile);
    assert.equal(calls[0].isSideBar, true);
});

test("UserProfilePopout collections patch ignores widgets overlay helper and patches UserProfilePopout", () => {
    const patch = collectionsPlugin.patches[0];
    const find = canonicalizeMatch(patch.find);
    assert.ok(find instanceof RegExp);

    const overlayHelper = 'function A(e){let{user:n,onOpenProfile:r,includeWishlist:a=!0,exposureLocation:I="UserProfilePopout"}=e;return null}';
    assert.equal(find.test(overlayHelper), false);

    const popoutModule = 'function body(e){let{user:i,displayProfile:n,onOpenProfile:t}=e,j=n?.widgets!=null&&n.widgets.length>0;return(0,r.jsx)(Root,{children:[j&&(0,r.jsx)(Widgets,{user:i,widgets:n?.widgets,onOpenUserProfileModal:t})]})}function popout(){track("UserProfilePopout")}';
    assert.equal(find.test(popoutModule), true);

    const patched = applyPatch(popoutModule, patch, "collectionsPlugin");
    const calls: Array<{ user: object; displayProfile: object; isSideBar: boolean; }> = [];
    const body = vm.runInNewContext(`${patched};body`, {
        Vencord: { Api: { ProfileCollections: { renderProfileCollections: (props: typeof calls[number]) => { calls.push(props); return "collection"; } } } },
        r: { jsx: (type: string, props: unknown) => ({ type, props }) },
        Root: "root",
        Widgets: "widgets"
    }) as (props: { user: object; displayProfile: object; onOpenProfile: () => void; }) => { props: { children: unknown[]; }; };

    const user = { id: "1" };
    const profile = { widgets: [] };
    const rendered = body({ user, displayProfile: profile, onOpenProfile: () => {} });
    assert.equal(rendered.props.children.filter(child => child === "collection").length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].user, user);
    assert.equal(calls[0].displayProfile, profile);
    assert.equal(calls[0].isSideBar, false);
});

for (const [id, plugin, patchIndex] of [
    [265705, favoritePlugin, 0],
    [903137, collectionsPlugin, 2]
] as const) {
    test(`patch applies exactly once and parses on Discord module ${id}`, { skip: !process.env.DISCORD_PATCH_MODULE_DIR }, () => {
        const directory = process.env.DISCORD_PATCH_MODULE_DIR;
        assert.ok(directory);
        const { source } = JSON.parse(readFileSync(`${directory}/fix-module-${id}.json`, "utf8").replace(/^\uFEFF/, "")) as { source: string; };
        const patched = applyPatch(source, plugin.patches[patchIndex], "favoritePlugin");
        assert.doesNotThrow(() => new vm.Script(`({${patched}})`));
    });
}

test("CSS stripping logs per-rule details at debug level", () => {
    const source = readFileSync(new URL("../src/plugins/_core/fixDiscordCss.ts", import.meta.url), "utf8");
    assert.match(source, /logger\.debug\("Removed :has\(\) CSS rule"/);
    assert.match(source, /logger\.debug\(`FixDiscordCss: removed \$\{removed\}/);
});
