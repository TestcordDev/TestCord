/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

import { EN_STRINGS, initialState, reduce, sanitizeConfig, splashScript, view } from "../src/testcordplugins/BootSequence/boot";

const nodeRequire = createRequire(import.meta.url);

class FakeClassList {
    private readonly set = new Set<string>();

    add(...tokens: string[]) {
        for (const t of tokens) this.set.add(t);
    }

    toggle(token: string, force?: boolean) {
        if (force === undefined) {
            if (this.set.has(token)) {
                this.set.delete(token);
                return false;
            }
            this.set.add(token);
            return true;
        }
        if (force) this.set.add(token);
        else this.set.delete(token);
        return force;
    }

    contains(token: string) {
        return this.set.has(token);
    }
}

class FakeElement {
    id = "";
    className = "";
    innerHTML = "";
    textContent = "";
    scrollTop = 0;
    scrollHeight = 100;
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    classList = new FakeClassList();
    children: FakeElement[] = [];

    constructor(public readonly tagName: string) { }

    get childElementCount() {
        return this.children.length;
    }

    setAttribute() { }

    append(...nodes: FakeElement[]) {
        this.children.push(...nodes);
    }

    remove() { }

    getBoundingClientRect() {
        return { height: 120 };
    }
}

function createDomSandbox() {
    const documentElement = new FakeElement("html");
    const body = new FakeElement("body");
    const listeners = new Map<string, (() => void)[]>();
    const document = {
        documentElement,
        body,
        createElement: (tag: string) => new FakeElement(tag),
        addEventListener: (event: string, fn: () => void) => {
            const list = listeners.get(event) ?? [];
            list.push(fn);
            listeners.set(event, list);
        },
    };
    const sandbox: Record<string, any> = {
        document,
        performance: { now: () => 0 },
        getComputedStyle: () => ({ getPropertyValue: () => "20" }),
        setInterval: () => 0,
        Date,
        Math,
        Set,
        Map,
        Number,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    return sandbox;
}

test("BootSequence splashScript exposes window.__testcordBoot and renders preview view", () => {
    const sandbox = createDomSandbox();
    const ok = runInNewContext(splashScript(Date.now()), sandbox);
    assert.equal(ok, true);
    assert.equal(typeof sandbox.__testcordBoot?.render, "function");

    const config = sanitizeConfig({});
    const state = reduce(initialState("1.0.0"), { t: "hello", evi: "TestCord", themes: [], safe: false, plugins: [] });
    runInNewContext(`window.__testcordBoot.render(${JSON.stringify(view(state, EN_STRINGS, config))})`, sandbox);
});

test("BootSequence native preview runs splashScript and renders without throwing", async () => {
    const source = readFileSync(new URL("../src/testcordplugins/BootSequence/native.ts", import.meta.url), "utf8");
    const compiled = transformSync(source, { loader: "ts", format: "cjs" }).code;

    const sandbox = createDomSandbox();
    let shown = false;
    let closed = false;
    let destroyed = false;

    class FakeBrowserWindow {
        static getFocusedWindow() {
            return null;
        }

        webContents = {
            insertCSS: async () => "",
            executeJavaScript: async (code: string) => runInNewContext(code, sandbox),
            send: () => { },
            on: () => { },
            removeListener: () => { },
        };

        once() { }
        on() { }
        loadURL = async () => { };
        show = () => { shown = true; };
        isDestroyed = () => destroyed;
        close = () => {
            closed = true;
            destroyed = true;
        };
    }

    const module = { exports: {} as Record<string, any> };
    const bootModule = nodeRequire("../src/testcordplugins/BootSequence/boot.ts");
    const fakeRequire = (id: string) => {
        if (id === "electron") {
            return {
                app: {
                    getPath: () => ".",
                    on: () => { },
                },
                BrowserWindow: FakeBrowserWindow,
                screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
            };
        }
        if (id === "@main/settings") {
            return { RendererSettings: { store: { plugins: {} } } };
        }
        if (id === "./boot") {
            return bootModule;
        }
        return nodeRequire(id);
    };

    runInNewContext(compiled, {
        module,
        exports: module.exports,
        require: fakeRequire,
        process,
        console,
        setTimeout: () => 0,
        setImmediate,
    });

    const result = await module.exports.preview({}, {
        config: { showPlugins: true, accent: "white", compact: false },
        strings: EN_STRINGS,
        plugins: [],
        themes: [],
    });

    assert.equal(result, true);
    assert.equal(shown, true);
    assert.equal(closed, false);
});
