/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

const repo = new URL("../", import.meta.url);
const source = (path: string) => process.env.TESTCORD_NAVIGATION_BASELINE
    ? execFileSync("git", ["show", `${process.env.TESTCORD_NAVIGATION_BASELINE}:${path}`], { cwd: repo, encoding: "utf8" })
    : readFileSync(new URL(path, repo), "utf8");

function load<T>(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const module = { exports: {} };
    vm.runInNewContext(transformSync(source(path), { loader: path.endsWith(".tsx") ? "tsx" : "ts", format: "cjs" }).code, {
        ...globals, module, exports: module.exports,
        require(id: string) {
            assert.ok(id in imports, `Unexpected import ${id}`);
            return imports[id];
        }
    });
    return module.exports as T;
}

function dragify() {
    const reads = { attributes: 0, style: 0, stores: 0, matches: 0 };
    class Element {
        parentElement: Element | null = null;
        constructor(readonly attrs: Record<string, string> = {}) { }
        getAttribute(name: string) { reads.attributes++; return this.attrs[name] ?? null; }
        get style() { reads.style++; return { backgroundImage: "" }; }
        matches(selectors: string) {
            reads.matches++;
            return selectors.split(",").some(selector => {
                const match = /^\[([^=\]^]+)(?:(\^?=)"([^"]*)")?\]$/.exec(selector);
                if (!match) throw Error(`Unexpected selector ${selector}`);
                const value = this.attrs[match[1]];
                return value !== undefined && (!match[2] || (match[2] === "^=" ? value.startsWith(match[3]) : value === match[3]));
            });
        }
        getBoundingClientRect() { throw Error("Drag hit-testing must not read layout"); }
    }
    const context = {
        ChannelStore: { getChannel: () => { reads.stores++; return null; } },
        UserStore: { getUser: () => { reads.stores++; return null; } },
        GuildStore: { getGuild: () => { reads.stores++; return null; } }
    };
    const utils = load("src/equicordplugins/dragify/utils.ts", {});
    const targets = load<{ inspectDragEvent: (event: object, context: object) => { hasMessageInput: boolean; hasChatBody: boolean; }; }>(
        "src/equicordplugins/dragify/targets.ts", { "./utils": utils }, { HTMLElement: Element }
    );
    let inputDrag = false;
    interface Plugin {
        settings: { store: { allowChatBodyDrop: boolean; }; };
        start(): void;
        stop(): void;
        globalDragOver(event: object): void;
        isMessageInputEvent(event: object): boolean;
    }
    const { default: plugin } = load<{ default: Plugin; }>("src/equicordplugins/dragify/index.tsx", {
        "./style.css": {},
        "@api/Settings": { definePluginSettings: () => ({ store: { allowChatBodyDrop: false } }) },
        "@utils/constants": { EquicordDevs: { justjxke: {} } },
        "@utils/discord": {},
        "@utils/Logger": { Logger: class { } },
        "@utils/types": { __esModule: true, default: (value: unknown) => value, OptionType: { SELECT: 1, BOOLEAN: 2 } },
        "@vencord/discord-types/enums": { ChannelType: {} },
        "@webpack/common": context,
        "./dragState": { hasActiveDrag: () => true, isInputDragSource: () => inputDrag, startDragWatchdog() { }, stopDragState() { } },
        "./ghost": { mountGhost() { }, unmountGhost() { } },
        "./invite": { clearInviteCache() { } },
        "./targets": targets,
        "./utils": utils
    }, { window: { addEventListener() { }, removeEventListener() { } } });
    plugin.start();
    const event = (target: Element, path: Element[] = [target]) => {
        let prevented = 0;
        return {
            target, composedPath: () => path,
            dataTransfer: { files: [] as object[], types: ["application/dragify"], dropEffect: "move" },
            preventDefault: () => { prevented++; }, stopPropagation() { }, prevented: () => prevented
        };
    };
    return { plugin, reads, Element, event, targets, context, inputDrag: (value: boolean) => { inputDrag = value; } };
}

test("Dragify's real server dragover path does not resolve source metadata or stores", () => {
    const h = dragify();
    const server = new h.Element({ "data-list-item-id": "guildsnav___123456789012345678" });
    const ancestors = [server];
    for (let i = 0; i < 20; i++) {
        const parent = new h.Element();
        ancestors.at(-1)!.parentElement = parent;
        ancestors.push(parent);
    }
    const event = h.event(server, ancestors);
    for (let i = 0; i < 25; i++) h.plugin.globalDragOver(event);
    assert.equal(event.prevented(), 0, "server sorting is not intercepted");
    assert.equal(h.reads.attributes, 0, "destination eligibility must not resolve source ids/URLs on every dragover");
    assert.equal(h.reads.style, 0, "destination eligibility must not inspect avatar/attachment backgrounds");
    assert.equal(h.reads.stores, 0);
    h.plugin.stop();
});

test("Dragify preserves input/chat-body and composed-path eligibility", () => {
    const h = dragify();
    const cases: Record<string, string>[] = [
        { "data-slate-editor": "true" }, { role: "textbox" }, { contenteditable: "true" },
        { "aria-label": "Message #general" }, { role: "log" }, { "data-list-id": "chat-messages___123" }, {}
    ];
    for (const attrs of cases) {
        const parent = new h.Element(attrs);
        const child = new h.Element({ "data-text": "true" });
        child.parentElement = parent;
        // Include an otherwise disconnected composed-path node, as with a retargeted event.
        const target = new h.Element();
        const event = h.event(target, [target, child, parent]);
        const inspection = h.targets.inspectDragEvent(event, { ...h.context, getDmRecipientId: () => null });
        for (const allowChatBodyDrop of [false, true]) {
            h.plugin.settings.store.allowChatBodyDrop = allowChatBodyDrop;
            const expected = inspection.hasMessageInput || (allowChatBodyDrop && inspection.hasChatBody);
            assert.equal(h.plugin.isMessageInputEvent(event), expected);
            h.plugin.globalDragOver(event);
            if (expected) assert.equal(event.dataTransfer.dropEffect, "copy");
        }
    }
    h.plugin.stop();
});

test("Dragify ignores file and editor-source drags before destination traversal", () => {
    const h = dragify();
    const event = h.event(new h.Element({ role: "textbox" }));
    event.dataTransfer.files.push({});
    h.plugin.globalDragOver(event);
    event.dataTransfer.files.length = 0;
    h.inputDrag(true);
    h.plugin.globalDragOver(event);
    assert.deepEqual(h.reads, { attributes: 0, style: 0, stores: 0, matches: 0 });
    assert.equal(event.prevented(), 0);
    h.plugin.stop();
});

function hygiene() {
    let clock = 100_000;
    let channel: string | null = "first";
    let nextTimer = 1;
    const timers = new Map<number, { fn: () => void; at: number; interval?: number; }>();
    const subscribers = new Set<() => void>();
    const calls = { source: 0, resources: 0, purge: 0 };
    const timeout = (fn: () => void, ms = 0) => {
        const id = nextTimer++;
        timers.set(id, { fn, at: clock + ms });
        return id;
    };
    const advance = (ms: number) => {
        const end = clock + ms;
        while (true) {
            const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!due || due[1].at > end) break;
            const [id, timer] = due;
            clock = timer.at;
            if (timer.interval === undefined) timers.delete(id);
            else timer.at += timer.interval;
            timer.fn();
        }
        clock = end;
    };
    const api = load<{ startMemoryHygiene(callbacks: object): void; stopMemoryHygiene(): void; }>("src/utils/memoryHygiene.ts", {
        "@webpack": { clearFnSourceCache: () => { calls.source++; }, find: () => null },
        "@webpack/common": {
            SelectedChannelStore: { getChannelId: () => channel },
            FluxDispatcher: { subscribe: (_name: string, fn: () => void) => subscribers.add(fn), unsubscribe: (_name: string, fn: () => void) => subscribers.delete(fn) }
        }
    }, {
        performance: { now: () => clock },
        setTimeout: timeout, clearTimeout: (id: number) => timers.delete(id),
        setInterval(fn: () => void, ms: number) { const id = timeout(fn, ms); timers.get(id)!.interval = ms; return id; },
        clearInterval: (id: number) => timers.delete(id),
        document: { hidden: false },
        window: {
            addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; },
            DiscordNative: { processUtils: { purgeMemory: () => { calls.purge++; }, getHeapStats: () => ({ usedHeapSize: 0, totalPhysicalSize: 0 }) } }
        },
        CustomEvent: class { },
        VencordNative: { native: { clearResourceCache: () => { calls.resources++; } } },
        IS_WEB: false, IS_EXTENSION: false, IS_USERSCRIPT: false
    });
    api.startMemoryHygiene({ getLastUserInputTs: () => 0, isUserInteracting: () => false });
    return {
        advance, calls, timers, subscribers,
        select(id: string | null) { channel = id; for (const fn of subscribers) fn(); },
        stop: () => api.stopMemoryHygiene()
    };
}

for (const channel of ["second", "", null]) {
    test(`memory hygiene defers cache flushes while navigating to ${JSON.stringify(channel)}`, () => {
        const h = hygiene();
        h.advance(21_900);
        h.select(channel);
        assert.deepEqual(h.calls, { source: 0, resources: 0, purge: 0 }, "CHANNEL_SELECT itself must not flush or GC");
        h.advance(200);
        assert.deepEqual(h.calls, { source: 0, resources: 0, purge: 0 }, "no cache flush 100ms into navigation");
        h.advance(5_000);
        assert.deepEqual(h.calls, { source: 1, resources: 1, purge: 0 }, "quiet navigation still permits hygiene");
        h.advance(150);
        assert.equal(h.calls.purge, 1);
        h.stop();
        assert.equal(h.timers.size, 0);
        assert.equal(h.subscribers.size, 0);
    });

    test(`memory hygiene rechecks navigation to ${JSON.stringify(channel)} before deferred GC`, () => {
        const h = hygiene();
        h.advance(22_100);
        assert.deepEqual(h.calls, { source: 1, resources: 1, purge: 0 });
        h.select(channel);
        h.advance(100);
        assert.equal(h.calls.purge, 0, "GC must not run 50ms into navigation");
        h.advance(5_000);
        assert.equal(h.calls.purge, 1, "GC resumes after the quiet window");
        h.stop();
        assert.equal(h.timers.size, 0);
    });
}
