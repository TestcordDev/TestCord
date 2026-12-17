/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const root = new URL("../", import.meta.url);
const read = (path: string) => process.env.TESTCORD_PERF_BASELINE === "1"
    ? execFileSync("git", ["--no-optional-locks", "show", `HEAD:${path}`], { cwd: root, encoding: "utf8" })
    : readFileSync(new URL(path, root), "utf8");
const run = (source: string, context: Record<string, unknown>) => runInNewContext(transformSync(source, { loader: "ts" }).code, context);

test("ImageZoom reads one rectangle per active mouse event and preserves positions", () => {
    const source = read("src/plugins/imageZoom/components/Magnifier.tsx");
    const handler = source.slice(source.indexOf("const updateMousePosition ="), source.indexOf("const onMouseDown ="));
    let reads = 0;
    let lens: unknown;
    let image: unknown;
    let opacity = 0;
    const instance = { state: { mouseOver: true, mouseDown: true } };
    const update = run(`${handler}; updateMousePosition;`, {
        instance,
        element: { current: { getBoundingClientRect() { reads++; return { left: 10, top: 20 }; } } },
        size: { current: 100 }, zoom: { current: 2 },
        setLensPosition: (value: unknown) => { lens = value; },
        setImagePosition: (value: unknown) => { image = value; },
        setOpacity: (value: number) => { opacity = value; }
    });
    update({ pageX: 60, pageY: 90, x: 60, y: 90 });
    assert.equal(reads, 1);
    assert.equal(JSON.stringify(lens), JSON.stringify({ x: 10, y: 40 }));
    assert.equal(JSON.stringify(image), JSON.stringify({ x: -50, y: -90 }));
    assert.equal(opacity, 1);
    instance.state.mouseDown = false;
    update({});
    assert.equal(reads, 1);
    assert.equal(opacity, 0);
});

test("VoiceStats owns one interval across start/event races and cancels stale startup", async () => {
    const source = read("src/equicordplugins/voiceStats/index.tsx");
    const declarations = source.slice(source.indexOf("const storageKey ="), source.indexOf("function getLiveSeconds"));
    const lifecycle = source.slice(source.indexOf("    async start()"), source.lastIndexOf("});"));
    let finishLoad: (value: undefined) => void = () => {};
    let load = new Promise<undefined>(resolve => { finishLoad = resolve; });
    const intervals = new Map<number, unknown>();
    let nextId = 0;
    const api = run(`${declarations}; const plugin = {${lifecycle}}; ({ plugin, startTrackingChannel, count: () => sessionStarts.size });`, {
        get: () => load, set: async () => {}, TOTALS_MAX: 100,
        setInterval: (callback: unknown) => { intervals.set(++nextId, callback); return nextId; },
        clearInterval: (id: number) => intervals.delete(id),
        UserStore: { getCurrentUser: () => ({ id: "me" }) },
        SelectedChannelStore: { getVoiceChannelId: () => "voice" },
        VoiceStateStore: { getVoiceStatesForChannel: () => ({ friend: { userId: "friend" } }) }
    });
    const start = api.plugin.start();
    api.startTrackingChannel("voice", "me");
    finishLoad(undefined);
    await start;
    assert.equal(intervals.size, 1);
    assert.equal(api.count(), 1);
    api.plugin.stop();
    assert.equal(intervals.size, 0);
    load = new Promise<undefined>(resolve => { finishLoad = resolve; });
    const stale = api.plugin.start();
    api.plugin.stop();
    finishLoad(undefined);
    await stale;
    assert.equal(intervals.size, 0);
    api.startTrackingChannel("first", "me");
    api.startTrackingChannel("second", "me");
    assert.equal(intervals.size, 1);
    api.plugin.stop();
});

test("ChannelTabs resize listeners are removed on repeated drag, mouseup and unmount", () => {
    const source = read("src/equicordplugins/channelTabs/components/ChannelTab.tsx");
    const handler = source.slice(source.indexOf("    const ref = useRef<HTMLDivElement>"), source.indexOf("    const [, drag]"));
    const listeners = new Map<string, Set<(event?: unknown) => void>>();
    const settings = { store: { tabWidthScale: 100 } };
    let unmount = () => {};
    const style = { setProperty() {}, removeProperty() {} };
    const start = run(`${handler}; handleResizeStart;`, {
        useRef: (value: unknown) => ({ current: value === null ? { getBoundingClientRect: () => ({ width: 192 }), style } : value }),
        useEffect: (effect: () => () => void) => { unmount = effect(); },
        settings,
        document: {
            body: { style: { cursor: "", userSelect: "" } },
            addEventListener: (type: string, fn: (event?: unknown) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)?.add(fn); },
            removeEventListener: (type: string, fn: (event?: unknown) => void) => listeners.get(type)?.delete(fn)
        }
    });
    const event = { preventDefault() {}, stopPropagation() {}, clientX: 0 };
    start(event);
    start(event);
    assert.equal(listeners.get("mousemove")?.size, 1);
    assert.equal(listeners.get("mouseup")?.size, 1);
    listeners.get("mousemove")?.forEach(fn => fn({ clientX: 48 }));
    listeners.get("mouseup")?.forEach(fn => fn());
    assert.equal(settings.store.tabWidthScale, 125);
    assert.equal(listeners.get("mousemove")?.size, 0);
    start(event);
    unmount();
    assert.equal(listeners.get("mousemove")?.size, 0);
    assert.equal(listeners.get("mouseup")?.size, 0);
});

test("SongSpotlight releases active audio on unmount without stopping another player's audio", () => {
    const source = read("src/equicordplugins/songSpotlight.desktop/ui/components/AudioPlayer.tsx");
    const cleanupEffect = source.slice(source.indexOf("    useEffect(() => () =>"), source.indexOf("    return (\n        <div"));
    let paused = 0;
    const node = { pause() { paused++; } };
    const audioRef = { current: node as typeof node | undefined };
    let unmount = () => {};
    const context = {
        audioRef, globalPlaying: node as typeof node | undefined,
        useEffect: (effect: () => () => void) => { unmount = effect(); }
    };
    run(cleanupEffect, context);
    unmount();
    assert.equal(paused, 1);
    assert.equal(context.globalPlaying, undefined);
    assert.equal(audioRef.current, undefined);
    const other = { pause() { throw new Error("Other player must not pause"); } };
    context.globalPlaying = other;
    audioRef.current = node;
    unmount();
    assert.equal(context.globalPlaying, other);
    assert.equal(audioRef.current, undefined);
    assert.equal(paused, 1);
});

test("RecentDMSwitcher does not install listeners after async start races with stop", async () => {
    const source = read("src/equicordplugins/recentDMSwitcher/index.tsx");
    const lifecycle = source.slice(source.indexOf("    async start()"), source.lastIndexOf("});"));
    let finishLoad: (value: string[]) => void = () => {};
    const saved = new Promise<string[]>(resolve => { finishLoad = resolve; });
    const listeners = new Set();
    const plugin = run(`let generation = 0, rmdsDmChannelIds = [], isCyclingSessionActive = false, suppressRdmsWhileCycling = false, cycleSnapshot = [], cycleIndex = -1; ({${lifecycle}});`, {
        DataStore: { get: () => saved }, STORAGE_KEY: "history", sanitizeHistory: (ids: string[]) => ids,
        SelectedChannelStore: { getChannelId: () => "dm" }, isDirectMessageChannel: () => false,
        settings: { store: {} }, onKeyDown() {}, onKeyUp() {},
        document: { addEventListener: (type: string) => listeners.add(type), removeEventListener: (type: string) => listeners.delete(type) }
    });
    const pending = plugin.start();
    plugin.stop();
    finishLoad([]);
    await pending;
    assert.equal(listeners.size, 0);
    await plugin.start();
    assert.equal(listeners.size, 2);
    plugin.stop();
    assert.equal(listeners.size, 0);
});
