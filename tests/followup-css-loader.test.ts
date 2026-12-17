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

// Inner CSS loader verbatim from Canary wreq.f.css, timeOrigin 1797488929120.2.
const loaderSource = `(e,t,n,i)=>{var r,a,s="chunk-"+e;if(!i){for(var l=document.getElementsByTagName("link"),o=0;o<l.length;o++){var d=l[o],c=d.getAttribute("href")||d.href;if(c&&!c.startsWith(p.p)&&(c=p.p+(c.startsWith("/")?c.slice(1):c)),"stylesheet"==d.rel&&(c&&c.startsWith(t)||d.getAttribute("data-rspack")=="discord_app:"+s)){r=d;break}}if(!n)return}r||(a=!0,r=document.createElement("link"),p.nc&&r.setAttribute("nonce",p.nc),r.setAttribute("data-rspack","discord_app:"+s),r.setAttribute(_,1),r.rel="stylesheet",r.href=t);var u=(e,t)=>{if(r.onerror=r.onload=null,r.removeAttribute(_),clearTimeout(E),t&&"load"!=t.type&&r.parentNode&&r.parentNode.removeChild(r),n(t),e)return e(t)};if(r.getAttribute(_)){var E=setTimeout(u.bind(null,void 0,{type:"timeout",target:r}),12e4);r.onerror=u.bind(null,r.onerror),r.onload=u.bind(null,r.onload)}else u(void 0,{type:"load",target:r});return i?document.head.insertBefore(r,i):a&&document.head.appendChild(r)}`;

function harness() {
    const nodes: Element[] = [];
    const timers = new Map<number, () => void>();
    let sequence = 0;
    class Element {
        tagName: string;
        nodeType = 1;
        rel = "";
        href = "";
        disabled = false;
        dataset: Record<string, string> = {};
        media = "";
        integrity = "";
        id = "";
        textContent = "";
        sheet: object | null = {};
        attributes = new Map<string, string>();
        listeners = new Map<string, Set<(event: { type: string; }) => void>>();
        onload: ((event: object) => void) | null = null;
        onerror: ((event: object) => void) | null = null;
        constructor(tag = "link") { this.tagName = tag.toUpperCase(); }
        get isConnected() { return nodes.includes(this); }
        get parentNode() { return this.isConnected ? head : null; }
        get nextElementSibling() { return nodes[nodes.indexOf(this) + 1] ?? null; }
        before(node: Element) { nodes.splice(nodes.indexOf(this), 0, node); }
        remove() { const index = nodes.indexOf(this); if (index >= 0) nodes.splice(index, 1); }
        getAttribute(key: string) { return key === "href" ? this.href : this.attributes.get(key) ?? null; }
        hasAttribute(key: string) { return this.attributes.has(key); }
        setAttribute(key: string, value: string) { this.attributes.set(key, String(value)); }
        removeAttribute(key: string) { this.attributes.delete(key); }
        addEventListener(key: string, callback: (event: { type: string; }) => void) { if (!this.listeners.has(key)) this.listeners.set(key, new Set()); this.listeners.get(key)?.add(callback); }
        removeEventListener(key: string, callback: (event: { type: string; }) => void) { this.listeners.get(key)?.delete(callback); }
        dispatchEvent(event: { type: string; }) {
            const nativeEvent = { type: event.type, target: this };
            (event.type === "load" ? this.onload : this.onerror)?.(nativeEvent);
            for (const callback of [...this.listeners.get(event.type) ?? []]) callback(nativeEvent);
            return true;
        }
    }
    const head = { appendChild: (node: Element) => { node.remove(); nodes.push(node); }, removeChild: (node: Element) => node.remove() };
    const document = {
        head, documentElement: { dataset: {} },
        createElement: (tag: string) => new Element(tag),
        getElementsByTagName: (tag: string) => nodes.filter(n => n.tagName.toLowerCase() === tag),
        querySelectorAll: () => nodes.filter(n => n.tagName === "LINK" && n.dataset.vcMerged === "1")
    };
    const source = readFileSync(new URL("../src/plugins/_core/hoverPerformance.ts", import.meta.url), "utf8");
    const block = source.slice(source.indexOf("function isEligibleStylesheetLink"), source.indexOf("interface PopoutStyleState"));
    const sandbox = {
        document, location: { origin: "https://canary.discord.com" }, window: {}, Event,
        setTimeout: (callback: () => void) => { const id = ++sequence; timers.set(id, callback); return id; },
        clearTimeout: (id: number) => timers.delete(id), cancelIdleCallback() {},
        p: { p: "https://canary.discord.com/assets/", nc: undefined }, _: "data-rspack-loading",
        plugin: undefined as unknown as { mergeReadyLinks(ready: object[], primary: boolean): void; scheduleLazyLink(link: Element): void; stopStylesheetConsolidation(): void; },
        loader: undefined as unknown as (id: number, href: string, done: (event: { type: string; }) => void) => void
    };
    vm.runInNewContext(transformSync(block + "\nglobalThis.plugin = { mergeReadyLinks, scheduleLazyLink, stopStylesheetConsolidation };", { loader: "ts", target: "es2022" }).code + `\nglobalThis.loader=(${loaderSource});`, sandbox);
    const link = () => { const l = new Element(); l.rel = "stylesheet"; l.href = "https://canary.discord.com/assets/198496.css"; l.setAttribute("data-rspack", "discord_app:chunk-198496"); head.appendChild(l); return l; };
    const merge = (l: Element) => sandbox.plugin.mergeReadyLinks([{ link: l, css: ".gif{opacity:1}" }], true);
    return { ...sandbox, nodes, timers, link, merge };
}

test("merged CSS retains the original native-loader link identity and restores it without refetch", () => {
    const h = harness();
    const link = h.link();
    link.media = "screen";
    h.merge(link);
    let event = "pending";
    h.loader(198496, link.href, e => { event = e.type; });
    assert.equal(event, "load", "Rspack must find the loaded boot link instead of requesting it again");
    assert.equal(h.nodes.filter(n => n.tagName === "LINK").length, 1);
    assert.equal(link.isConnected, true);
    assert.equal(link.disabled, true);
    assert.equal(h.nodes[0].media, "screen");
    h.plugin.stopStylesheetConsolidation();
    assert.deepEqual(h.nodes, [link]);
    assert.equal(link.disabled, false);
    assert.equal(link.dataset.vcMerged, undefined);
});

test("an in-flight duplicate keeps its native error and is never synthetically completed", () => {
    const h = harness();
    const first = h.link();
    h.merge(first);
    first.remove(); // An independent runtime may remove an old boot identity.
    let event = "pending";
    h.loader(198496, first.href, e => { event = e.type; });
    const loading = h.nodes.find(n => n.tagName === "LINK");
    assert.ok(loading);
    h.plugin.scheduleLazyLink(loading);
    assert.equal(event, "pending", "a pending request is not native CSS success");
    assert.equal(loading.disabled, false);
    loading.dispatchEvent({ type: "error" });
    assert.equal(event, "error", "real loader failures must still reach Rspack");
    h.plugin.stopStylesheetConsolidation();
    assert.equal(h.timers.size, 0);
});

test("duplicate media remains separate and successful links are not changed during their load event", () => {
    const h = harness();
    const first = h.link();
    first.media = "screen";
    h.merge(first);
    const duplicate = h.link();
    duplicate.media = "all";
    duplicate.setAttribute("data-rspack-loading", "1");
    duplicate.sheet = null;
    let connectedDuringLoad = false;
    duplicate.onload = () => { duplicate.removeAttribute("data-rspack-loading"); duplicate.sheet = {}; connectedDuringLoad = duplicate.isConnected && !duplicate.disabled; };
    h.plugin.scheduleLazyLink(duplicate);
    assert.equal(duplicate.isConnected, true);
    duplicate.dispatchEvent({ type: "load" });
    assert.equal(connectedDuringLoad, true);
    assert.equal(duplicate.isConnected, true);
    assert.equal(duplicate.disabled, false, "do not deduplicate all-media CSS against screen-only CSS");
    h.plugin.stopStylesheetConsolidation();
});
