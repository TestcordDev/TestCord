/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

function loadPlugin<T>(path: string, extra: string, globals: Record<string, unknown> = {}, imports: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const module = { exports: {} };
    runInNewContext(transformSync(`${source}\n${extra}`, { loader: "tsx", format: "cjs" }).code, {
        module,
        exports: module.exports,
        require: (id: string) => {
            if (id in imports) return imports[id];
            if (id === "@api/Settings") return { definePluginSettings: (definition: Record<string, { default: unknown; }>) => ({ store: Object.fromEntries(Object.entries(definition).map(([key, value]) => [key, value.default])) }) };
            if (id === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} };
            return {};
        },
        ...globals
    });
    return module.exports as T;
}

test("content warning matches escaped literals without allocating regexes", () => {
    let allocations = 0;
    const plugin = loadPlugin<{ safeMatchesRegex(text: string, trigger: string): boolean; }>(
        "src/equicordplugins/contentWarning/index.tsx", "export { safeMatchesRegex };", {
            RegExp: class extends RegExp {
                constructor(pattern: string) { super(pattern); allocations++; }
            }
        }, {
            "@utils/css": { classNameFactory: () => () => "" },
            "@utils/constants": { EquicordDevs: { camila314: {} } }
        });
    const triggers = ["", "hello", "HELLO", "[a-z]", "a.b", "*", "\\", "$", "^", "😀", "\n", "a+b?", "(test)"];
    const texts = ["", "hello HELLO", "[a-z] a.b * \\ $ ^ 😀\na+b? (test)", "different"];
    for (const text of texts) {
        for (const trigger of triggers) {
            const previous = trigger !== "" && new RegExp(trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(text);
            assert.equal(Boolean(plugin.safeMatchesRegex(text, trigger)), previous);
        }
    }
    assert.equal(allocations, 0);
});

test("self-destruct only ticks while mounted badges have active countdowns", () => {
    let next = 1;
    const intervals = new Map<number, () => void>();
    const timeouts = new Map<number, () => void>();
    const deleted: string[] = [];
    const plugin = loadPlugin<{
        addTimerListener(listener: () => void): void;
        removeTimerListener(listener: () => void): void;
        scheduleDelete(channel: string, message: string, delay: number): void;
        cancelTimer(message: string): void;
        cleanup(): void;
    }>("src/testcordplugins/selfDestruct/index.tsx", "export { addTimerListener, removeTimerListener, scheduleDelete, cancelTimer, cleanup };", {
        setInterval: (fn: () => void) => { const id = next++; intervals.set(id, fn); return id; },
        clearInterval: (id: number) => intervals.delete(id),
        setTimeout: (fn: () => void) => { const id = next++; timeouts.set(id, fn); return id; },
        clearTimeout: (id: number) => timeouts.delete(id)
    }, {
        "@webpack": { findStoreLazy: () => ({}), findByPropsLazy: () => ({ deleteMessage: (_channel: string, message: string) => deleted.push(message) }) }
    });
    let updates = 0;
    const listener = () => updates++;
    plugin.addTimerListener(listener);
    assert.equal(intervals.size, 0);
    plugin.scheduleDelete("c", "m", 30);
    assert.equal(intervals.size, 1);
    [...intervals.values()][0]();
    assert.ok(updates >= 2);
    [...timeouts.values()][0]();
    timeouts.clear();
    assert.deepEqual(deleted, ["m"]);
    assert.equal(intervals.size, 0);
    plugin.scheduleDelete("c", "m2", 30);
    assert.equal(intervals.size, 1);
    plugin.cancelTimer("m2");
    assert.equal(intervals.size, 0);
    plugin.scheduleDelete("c", "m3", 30);
    plugin.removeTimerListener(listener);
    assert.equal(intervals.size, 0);
    plugin.cleanup();
    assert.equal(timeouts.size, 0);
});

test("album-art loads abort when superseded or stopped and cannot repopulate stopped cache", async () => {
    const requests: { signal?: AbortSignal; resolve: (result: unknown) => void; }[] = [];
    const spotify = { track: { album: { image: { url: "one" } } }, isPlaying: true, device: { is_active: true } };
    const plugin = loadPlugin<{
        update(): Promise<void>;
        cache: Map<string, unknown>;
        default: { stop(): void; };
    }>("src/testcordplugins/LivingAccent/index.tsx", "export { update, cache };", {
        AbortController,
        fetch: (_url: string, options?: { signal: AbortSignal; }) => new Promise(resolve => requests.push({ signal: options?.signal, resolve })),
        Image: class {
            onload?: () => void;
            set src(_value: string) { this.onload?.(); }
        },
        URL: { createObjectURL: () => "blob:test", revokeObjectURL() { } },
        document: { createElement: () => ({ getContext: () => ({ drawImage() { }, getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 255]) }) }) }) }
    }, {
        "@utils/constants": { TestcordDevs: { sirphantom89: {} } },
        "@utils/Logger": { Logger: class { warn() { } } },
        "@testcordplugins/PanelLayout/modules/musicControls/spotify/SpotifyStore": { SpotifyStore: spotify },
        "./color": { extractAccent: () => ({ accent: "red" }), mixAccent: () => ({ accent: "red" }) }
    });
    const first = plugin.update();
    spotify.track.album.image.url = "two";
    const second = plugin.update();
    assert.equal(requests[0].signal?.aborted, true);
    plugin.default.stop();
    assert.equal(requests[1].signal?.aborted, true);
    for (const request of requests) request.resolve({ ok: true, blob: async () => ({}) });
    await Promise.all([first, second]);
    assert.equal(plugin.cache.size, 0);
});

test("Securecord removes imperative header registrations on stop", () => {
    const headers = new Map<string, unknown>();
    const toolbars = new Map<string, unknown>();
    const listeners = new Set<unknown>();
    const plugin = loadPlugin<{ default: { settings: { store: { location: string; }; }; start(): void; stop(): void; }; }>(
        "src/testcordplugins/SecurecordOpossum/index.tsx", "", {}, {
            "@utils/constants": { TestcordDevs: { nnenaza: {} } },
            "@api/HeaderBar": {
                addHeaderBarButton: (key: string, render: unknown) => headers.set(key, render),
                removeHeaderBarButton: (key: string) => headers.delete(key),
                addChannelToolbarButton: (key: string, render: unknown) => toolbars.set(key, render),
                removeChannelToolbarButton: (key: string) => toolbars.delete(key)
            },
            "@api/MessageEvents": {
                addMessagePreSendListener: (listener: unknown) => listeners.add(listener),
                removeMessagePreSendListener: (listener: unknown) => listeners.delete(listener)
            }
        });
    for (const location of ["headerbar", "channeltoolbar"]) {
        plugin.default.settings.store.location = location;
        plugin.default.start();
        assert.equal(headers.size + toolbars.size, 1);
        assert.equal(listeners.size, 1);
        plugin.default.stop();
        assert.equal(headers.size + toolbars.size, 0);
        assert.equal(listeners.size, 0);
    }
});
