/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const compiled = transformSync(readFileSync(new URL("../src/equicordplugins/snowfall/index.tsx", import.meta.url), "utf8"), {
    loader: "tsx",
    format: "cjs"
}).code;

class Element {
    id = "";
    className = "";
    style: Record<string, string | number> = { transform: "", transition: "" };
    dataset: Record<string, string> = {};
    children: Element[] = [];
    parentNode: Element | null = null;
    textContent = "";
    appendChild(child: Element) {
        this.children.push(child);
        child.parentNode = this;
    }
    removeChild(child: Element) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parentNode = null;
    }
    remove() { this.parentNode?.removeChild(this); }
    addEventListener() { }
}

function loadSnowfall(t: TestContext) {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const intervals = new Map<ReturnType<typeof setInterval>, number>();
    const schedule = (callback: () => void, delay: number) => {
        const timer = setInterval(callback, delay);
        intervals.set(timer, delay);
        return timer;
    };
    const cancel = (timer: ReturnType<typeof setInterval>) => {
        intervals.delete(timer);
        clearInterval(timer);
    };
    const body = new Element();
    const head = new Element();
    const document = Object.assign(new EventTarget(), {
        body,
        head,
        hidden: false,
        hasFocus: () => true,
        createElement: () => new Element(),
        getElementById: (id: string) => body.children.find(element => element.id === id)
    });
    const window = Object.assign(new EventTarget(), { innerWidth: 1200, innerHeight: 800, setInterval: schedule });
    let cleanup: (() => void) | undefined;
    const React = {
        useRef: (current: unknown) => ({ current }),
        useEffect: (effect: () => () => void) => { cleanup = effect(); },
        createElement: (type: () => void) => ({ type })
    };
    const common = {
        React,
        createRoot: () => ({
            render: (element: { type: () => void; }) => element.type(),
            unmount: () => cleanup?.()
        })
    };
    const modules: Record<string, unknown> = {
        "@api/Settings": {
            definePluginSettings: (def: Record<string, { default?: unknown; options?: { value: unknown; default?: boolean; }[]; }>) => ({
                store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(option => option.default)?.value]))
            })
        },
        "@components/Heading": {},
        "@components/Paragraph": {},
        "@utils/constants": { EquicordDevs: {} },
        "@utils/types": { default: (plugin: unknown) => plugin, __esModule: true, OptionType: {} },
        "@webpack/common": common
    };
    const module = { exports: {} as { default: { start(): void; stop(): void; settings: { store: { speed: number; flakesPerSecond: number; maxSize: number; }; }; }; } };
    runInNewContext(compiled, {
        module,
        exports: module.exports,
        require: (id: string) => {
            assert.ok(id in modules, `Unexpected import: ${id}`);
            return modules[id];
        },
        document,
        window,
        setInterval: schedule,
        clearInterval: cancel,
        setTimeout
    });
    const plugin = module.exports.default;
    t.after(() => plugin.stop());
    plugin.start();
    const field = document.getElementById("snowfield");
    assert.ok(field);
    return { plugin, field, body, head, intervals };
}

test("Snowfall spawns the configured density independently of animation speed", t => {
    const { plugin, field, body, head, intervals } = loadSnowfall(t);
    assert.deepEqual([...intervals.values()].sort((a, b) => a - b), [200, 5000]);
    t.mock.timers.tick(1000);
    assert.equal(field.children.length, 5);
    assert.equal(field.children[0].style.transition, "8000ms linear");
    plugin.settings.store.speed = 100;
    t.mock.timers.tick(200);
    assert.equal(field.children.length, 6);
    assert.equal(field.children[5].style.transition, "4000ms linear");
    const count = field.children.length;
    plugin.stop();
    assert.equal(intervals.size, 0);
    assert.equal(body.children.length, 0);
    assert.equal(head.children.length, 0);
    t.mock.timers.tick(10000);
    assert.equal(field.children.length, count);
});

test("Snowfall rearms its spawn timer on density changes without a focus event", t => {
    const { plugin, field, intervals } = loadSnowfall(t);
    t.mock.timers.tick(4000);
    plugin.settings.store.flakesPerSecond = 1;
    t.mock.timers.tick(1000);
    assert.deepEqual([...intervals.values()].sort((a, b) => a - b), [1000, 5000]);
    const count = field.children.length;
    t.mock.timers.tick(1000);
    assert.equal(field.children.length, count + 1);
    const timer = [...intervals.keys()];
    plugin.settings.store.maxSize = 40;
    t.mock.timers.tick(4000);
    assert.deepEqual([...intervals.keys()], timer);
});
