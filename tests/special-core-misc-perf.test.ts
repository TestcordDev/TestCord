/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const root = new URL("../src/plugins/_core/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), "utf8");
const compile = (source: string) => transformSync(source, { loader: "tsx", format: "cjs" }).code;
const between = (source: string, start: string, end: string) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
};

test("settings sidebar sync coalesces retries, preserves tab updates and cancels on teardown", () => {
    const source = read("settings.tsx");
    const frames = new Map<number, () => void>();
    let nextId = 0;
    let queries = 0;
    let sidebar: { querySelectorAll(): object[]; } | null = null;
    const context = {
        requestAnimationFrame(callback: () => void) { frames.set(++nextId, callback); return nextId; },
        cancelAnimationFrame(id: number) { frames.delete(id); },
        document: { querySelector() { queries++; return sidebar; } },
        TESTCORD_MAIN_ENTRY_KEY: "main",
        result: undefined as unknown
    };
    const helpers = between(source, "function orderTestcordTabs", "function showTestcordUndoToast")
        + "\nlet cancelSidebarSync;\n"
        + between(source, "function syncVisibleTestcordSidebarTabs", "function TestcordTabsEditor");
    runInNewContext(compile(`${helpers}\nresult = syncVisibleTestcordSidebarTabs;`), context);
    const sync = context.result as (tabs: object[], visible: string[], order: string[], pinned: string[]) => () => void;
    const tick = () => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach(callback => callback());
    };
    const tabs = [{ key: "plugins", title: "Plugins" }];
    const staleCancel = sync(tabs, [], ["plugins"], []);
    tick();
    assert.equal(queries, 1);
    sync(tabs, ["plugins"], ["plugins"], []);
    assert.equal(frames.size, 1);
    staleCancel();
    assert.equal(frames.size, 1);
    let hidden = true;
    const style = { order: "" };
    sidebar = { querySelectorAll: () => [{
        closest: () => null, textContent: " Plugins ", style,
        classList: { add() { }, toggle(_className: string, value: boolean) { hidden = value; } }
    }] };
    tick();
    assert.equal(hidden, false);
    assert.equal(style.order, "0");
    assert.equal(frames.size, 0);
    sidebar = null;
    const cancel = sync(tabs, [], ["plugins"], []);
    tick();
    cancel();
    assert.equal(frames.size, 0);
    const previousQueries = queries;
    sync(tabs, [], ["plugins"], []);
    while (frames.size) tick();
    assert.equal(queries - previousQueries, 11);
    assert.match(source, /stop\(\)\s*\{\s*cancelSidebarSync\?\.\(\)/);
    assert.match(source, /useEffect\(\(\) => \(\) => cancelSidebarSync\?\.\(\), \[\]\)/);
});

test("NoTrack counter preserves leading-edge batching and releases timers and hooks on stop", () => {
    const source = read("noTrack.ts");
    const increments: number[] = [];
    const listeners = new Map<string, () => void>();
    const timers = new Map<number, () => void>();
    let nextId = 0;
    const context = {
        window: {
            addEventListener(type: string, callback: () => void) { listeners.set(type, callback); },
            removeEventListener(type: string, callback: () => void) { if (listeners.get(type) === callback) listeners.delete(type); }
        },
        VencordNative: { privacy: { incrementCounter(_type: string, count: number) { increments.push(count); } } },
        setTimeout(callback: () => void) { timers.set(++nextId, callback); return nextId; },
        clearTimeout(id: number) { timers.delete(id); },
        result: undefined as unknown
    };
    const helpers = between(source, "let pendingTrackingCount", "export default definePlugin");
    const stop = between(source, "    stop() {", "\n\n    start() {");
    runInNewContext(compile(`${helpers}\nresult = { queue: queueTrackingCounterIncrement, ${stop} };`), context);
    const api = context.result as { queue(): void; stop(): void; };
    api.queue();
    api.queue();
    api.queue();
    assert.deepEqual(increments, [1]);
    assert.equal(timers.size, 1);
    assert.equal(listeners.size, 2);
    api.stop();
    assert.deepEqual(increments, [1, 2]);
    assert.equal(timers.size, 0);
    assert.equal(listeners.size, 0);
    api.stop();
    assert.deepEqual(increments, [1, 2]);
    api.queue();
    assert.equal(listeners.size, 2);
    listeners.get("pagehide")?.();
    assert.deepEqual(increments, [1, 2, 1]);
    assert.equal(timers.size, 0);
    api.stop();
});

test("NoTrack rejects cached webpack instances before constructing a stack", () => {
    const source = read("noTrack.ts");
    const setter = between(source, "            set(this: WebpackRequire", "\n        });");
    let stacks = 0;
    const context = {
        Error: class { stack = ""; constructor() { stacks++; } },
        result: undefined as unknown
    };
    runInNewContext(compile(`result = { ${setter} };`), context);
    const { set } = context.result as { set(this: { c?: object; d?: object; }, value: object): void; };
    const cached = { c: {} };
    const declared = {};
    set.call(cached, declared);
    assert.equal(stacks, 0);
    assert.equal(Object.getOwnPropertyDescriptor(cached, "d")?.value, declared);
    set.call({}, declared);
    assert.equal(stacks, 1);
});

test("support message rendering checks permissions only for command candidates", () => {
    const source = read("supportHelper.tsx");
    const render = between(source, "    renderMessageAccessory(props)", "\nrenderContributorDmWarningCard:");
    let permissionReads = 0;
    let allowed = false;
    const context = {
        isTestCordGuild: () => true,
        isEquicordGuild: () => false,
        isEquicordSupport: () => false,
        isSupportChannel: () => true,
        IS_UPDATER_DISABLED: true,
        PermissionStore: { can() { permissionReads++; return allowed; } },
        PermissionsBits: { SEND_MESSAGES: 1 },
        CodeBlockRe: /```snippet\n(.+?)```/s,
        Button: "Button",
        Flex: "Flex",
        React: { createElement: (type: string, props: object, ...children: unknown[]) => ({ type, props, children }) },
        result: undefined as unknown
    };
    runInNewContext(compile(`result = { ${render} };`), context);
    const { renderMessageAccessory } = context.result as { renderMessageAccessory(props: object): unknown; };
    const message = { content: "ordinary support message", channel_id: "support", author: { id: "helper" }, embeds: [] };
    const props = { channel: { id: "support" }, message };
    assert.equal(renderMessageAccessory(props), null);
    assert.equal(permissionReads, 0);
    message.content = "Please run /testcord-debug";
    assert.equal(renderMessageAccessory(props), null);
    assert.equal(permissionReads, 1);
    allowed = true;
    assert.ok(renderMessageAccessory(props));
    assert.equal(permissionReads, 2);
});

test("support list keeps output and does not rescan the enabled-plugin snapshot", () => {
    const source = read("supportHelper.tsx");
    const formatter = between(source, "function generatePluginList", "/**\n * Sends the enabled plugin list");
    const context = {
        makeCodeblock: (text: string) => `\`\`\`\n${text}\n\`\`\``,
        result: undefined as unknown
    };
    runInNewContext(compile(`${formatter}\nresult = generatePluginList;`), context);
    const format = context.result as (plugins: { stock: string[]; user: string[]; }) => string;
    assert.equal(format({ stock: ["Alpha", "Beta"], user: ["Local"] }),
        "**Enabled Plugins (2):\n```\nAlpha, Beta\n```\n\n**Enabled UserPlugins (1):\n```\nLocal\n```");
    assert.equal(format({ stock: ["Alpha"], user: [] }), "**Enabled Plugins (1):\n```\nAlpha\n```");
    const sender = between(source, "async function sendPluginList", "const checkForUpdatesOnce");
    assert.equal((sender.match(/getEnabledPlugins\(\)/g) ?? []).length, 1);
    assert.match(sender, /generatePluginList\(\{ stock, user \}\)/);
});
