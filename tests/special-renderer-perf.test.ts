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

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
function run(source: string, globals: Record<string, unknown>) {
    const module = { exports: {} as Record<string, Function> };
    vm.runInNewContext(ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React }
    }).outputText, { module, exports: module.exports, ...globals });
    return module.exports;
}
function timers() {
    let id = 0;
    const pending = new Map<number, () => void>();
    return {
        pending,
        setTimeout(fn: () => void) { pending.set(++id, fn); return id; },
        clearTimeout(key: number) { pending.delete(key); },
        flush() { for (const [key, fn] of [...pending]) { pending.delete(key); fn(); } }
    };
}

function tooltipFixture() {
    const clock = timers();
    const effects: Array<() => (() => void)> = [];
    const refs: Array<{ current: unknown }> = [];
    let index = 0;
    let updates = 0;
    const { LazyTooltip } = run(read("src/components/LazyTooltip.tsx"), {
        ...clock,
        require: (name: string) => name === "@webpack/common" ? {
            React: {
                useState: () => [false, () => updates++],
                useRef: (value: unknown) => refs[index++] ??= { current: value },
                useEffect: (fn: () => (() => void)) => effects.push(fn)
            }
        } : { _getTooltipSweepDelay: () => 150, _markTooltipLeave: () => {} }
    });
    const handlers = LazyTooltip({ text: "Tooltip", children: (props: unknown) => props });
    const cleanups = effects.map(fn => fn());
    return { clock, handlers, refs, unmount: () => cleanups.forEach(fn => fn()), updates: () => updates };
}

test("lazy tooltip cancels delayed hover on unmount without retaining its trigger", () => {
    const f = tooltipFixture();
    f.handlers.onMouseEnter({ currentTarget: { isConnected: true, matches: () => true }, clientX: 4, clientY: 8 });
    assert.equal(f.clock.pending.size, 1);
    f.unmount();
    assert.equal(f.clock.pending.size, 0);
    assert.equal(f.refs[0].current, null);
    f.clock.flush();
    assert.equal(f.updates(), 0);
});

test("lazy tooltip still mounts for hover and keyboard focus", () => {
    const hover = tooltipFixture();
    hover.handlers.onMouseEnter({ currentTarget: { isConnected: true, matches: () => true }, clientX: 4, clientY: 8 });
    hover.clock.flush();
    assert.equal(hover.updates(), 1);
    hover.unmount();
    const focus = tooltipFixture();
    assert.equal(focus.handlers["aria-label"], "Tooltip");
    focus.handlers.onFocus({ currentTarget: {} });
    assert.equal(focus.updates(), 1);
    assert.equal(focus.clock.pending.size, 0);
    focus.unmount();
});

test("plugin jump coalesces focus work and cancels it when the tab unmounts", () => {
    const source = read("src/components/settings/tabs/plugins/index.tsx");
    const start = source.lastIndexOf("    useEffect(() => {", source.indexOf("const unregister = registerJumpListener"));
    const end = source.indexOf("    }, []);", start) + "    }, []);".length;
    assert.ok(start > 0 && end > start);
    const clock = timers();
    let jump: (name: string) => void = () => {};
    let cleanup: () => void = () => {};
    let registrations = 0;
    let searches = 0;
    let updates = 0;
    run(source.slice(start, end), {
        ...clock,
        useEffect: (fn: () => (() => void)) => { cleanup = fn(); },
        registerJumpListener: (fn: typeof jump) => { jump = fn; registrations++; return () => registrations--; },
        setSearchValue: () => updates++,
        SearchStatus: { ALL: 0 },
        cl: (value: string) => value,
        document: { querySelector: () => { searches++; return null; } }
    });
    jump("First");
    jump("Last");
    assert.equal(updates, 2);
    assert.equal(clock.pending.size, 1);
    clock.flush();
    assert.equal(searches, 2);
    jump("Cancelled");
    cleanup();
    assert.equal(registrations, 0);
    assert.equal(clock.pending.size, 0);
    clock.flush();
    assert.equal(searches, 2);
});

test("viewport culling reads layout once and disconnects its observer", () => {
    const effects: Array<() => (() => void)> = [];
    let notify: (entries: Array<{ isIntersecting: boolean }>) => void = () => {};
    let reads = 0;
    let disconnects = 0;
    const heights: unknown[] = [];
    let stateIndex = 0;
    const element = { get clientHeight() { reads++; return 140; } };
    const { ViewportCull } = run(read("src/components/ViewportCull.tsx"), {
        React: { createElement: (_tag: string, props: { ref: { current: unknown } }) => { props.ref.current = element; } },
        IntersectionObserver: class {
            constructor(callback: typeof notify) { notify = callback; }
            observe(node: unknown) { assert.equal(node, element); }
            disconnect() { disconnects++; }
        },
        require: () => ({
            useRef: () => ({ current: null }),
            useState: (value: unknown) => [value, stateIndex++ === 1 ? (height: unknown) => heights.push(height) : () => {}],
            useEffect: (fn: () => (() => void)) => effects.push(fn)
        })
    });
    ViewportCull({ children: "content" });
    const cleanup = effects[0]();
    notify([{ isIntersecting: false }]);
    assert.equal(reads, 1);
    assert.deepEqual(heights, [140]);
    notify([{ isIntersecting: true }]);
    assert.equal(reads, 1);
    cleanup();
    assert.equal(disconnects, 1);
});

test("titlebar search expires without another mutation and cancels pending frames", () => {
    const source = read("src/Vencord.ts");
    const start = source.indexOf("        let markedTitlebar:");
    const end = source.indexOf("\n    }\n}, { once: true });", start);
    assert.ok(start > 0 && end > start);
    const clock = timers();
    const frames = new Map<number, () => void>();
    let mutation: () => void = () => {};
    let connected = false;
    let cancelledFrames = 0;
    run(source.slice(start, end), {
        ...clock,
        document: { body: {}, querySelectorAll: () => [] },
        MutationObserver: class {
            constructor(fn: () => void) { mutation = fn; }
            disconnect() { connected = false; }
            observe() { connected = true; }
        },
        requestAnimationFrame: (fn: () => void) => { frames.set(1, fn); return 1; },
        cancelAnimationFrame: (id: number) => { cancelledFrames++; frames.delete(id); }
    });
    assert.equal(connected, true);
    assert.equal(clock.pending.size, 1);
    mutation();
    assert.equal(frames.size, 1);
    clock.flush();
    assert.equal(connected, false);
    assert.equal(frames.size, 0);
    assert.equal(cancelledFrames, 1);
});

test("titlebar discovery cancels the search deadline and observes only its parent", () => {
    const source = read("src/Vencord.ts");
    const start = source.indexOf("        let markedTitlebar:");
    const end = source.indexOf("\n    }\n}, { once: true });", start);
    const clock = timers();
    let mutation: () => void = () => {};
    let frame: () => void = () => {};
    let found = false;
    let observed: unknown;
    let subtree: unknown;
    const parent = {};
    const bar = { classList: ["bar_test"], parentElement: parent, isConnected: true };
    Object.assign(bar.classList, { add: () => {} });
    run(source.slice(start, end), {
        ...clock,
        document: { body: {}, querySelectorAll: () => found ? [{ parentElement: bar }] : [] },
        MutationObserver: class {
            constructor(fn: () => void) { mutation = fn; }
            disconnect() {}
            observe(node: unknown, options: { subtree?: boolean }) { observed = node; subtree = options.subtree; }
        },
        requestAnimationFrame: (fn: () => void) => { frame = fn; return 1; },
        cancelAnimationFrame: () => {}
    });
    found = true;
    mutation();
    frame();
    assert.equal(observed, parent);
    assert.equal(subtree, undefined);
    assert.equal(clock.pending.size, 0);
});

test("backup and changelog subscribe only to their rendered settings", () => {
    const cases = [
        ["src/components/settings/tabs/sync/BackupAndRestoreTab.tsx", 1, ["experimentalDataStoreExport"]],
        ["src/components/settings/tabs/changelog/NewPluginsSection.tsx", 2, ["plugins.*"]]
    ] as const;
    for (const [path, count, expected] of cases) {
        const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        const subscriptions: unknown[] = [];
        function visit(node: ts.Node) {
            if (ts.isCallExpression(node) && node.expression.getText(source) === "useSettings") {
                assert.equal(node.arguments.length, 1);
                const args = JSON.parse(node.arguments[0].getText(source));
                subscriptions.push(args);
                assert.deepEqual(args, expected);
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
        assert.equal(subscriptions.length, count);
    }
});
