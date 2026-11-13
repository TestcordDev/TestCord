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

interface ActivityUpdate {
    type: string;
    socketId: string;
    activity: null | { name: string; details?: string; type: number; url: string; timestamps: { start: number; }; };
}

function harness() {
    const callbacks: (() => void)[] = [];
    const events: ActivityUpdate[] = [];
    const streamListeners = new Set<() => void>();
    const voiceListeners = new Set<() => void>();
    const store = { activityName: "Streaming", details: "", streamUrl: "https://www.twitch.tv/discord" };
    let streaming = false;
    let voice: string | null = "voice";
    let clock = 1000;
    let dispatching = false;
    const sandbox = {
        TestcordDevs: { Maltsoup: { name: "Maltsoup", id: 757734679687463022n } },
        Logger: class { info() { } },
        OptionType: { STRING: 0 },
        Date: { now: () => clock },
        parseUrl: (value: string) => { try { return new URL(value); } catch { return null; } },
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: (def: unknown) => ({ def, store }),
        ApplicationStreamingStore: {
            getCurrentUserActiveStream: () => streaming ? {} : null,
            addChangeListener: (callback: () => void) => streamListeners.add(callback),
            removeChangeListener: (callback: () => void) => streamListeners.delete(callback)
        },
        SelectedChannelStore: {
            getVoiceChannelId: () => voice,
            addChangeListener: (callback: () => void) => voiceListeners.add(callback),
            removeChangeListener: (callback: () => void) => voiceListeners.delete(callback)
        },
        FluxDispatcher: {
            wait: (callback: () => void) => callbacks.push(callback),
            dispatch: (event: ActivityUpdate) => {
                assert.equal(dispatching, false, "Activity updates must wait until Flux finishes.");
                events.push(event);
            }
        }
    };
    const source = readFileSync(new URL("../src/testcordplugins/streamingStatus/index.tsx", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source, { loader: "tsx" }).code, sandbox);
    const plugin = (sandbox as typeof sandbox & { plugin: {
        start(): void;
        stop(): void;
        flux: { CONNECTION_OPEN(): void; };
        authors: { id: bigint; }[];
        settings: { def: Record<string, { onChange(): void; isValid?(value: string): boolean | string; }>; };
    }; }).plugin;
    function flush() {
        while (callbacks.length) callbacks.shift()?.();
    }
    return {
        plugin, events, store, streamListeners, voiceListeners, flush,
        stream(value: boolean) {
            streaming = value;
            clock += 1000;
            dispatching = true;
            for (const listener of streamListeners) listener();
            dispatching = false;
            flush();
        },
        voice(value: string | null) {
            voice = value;
            for (const listener of voiceListeners) listener();
            flush();
        }
    };
}

test("StreamingStatus publishes only while streaming in voice and preserves its timestamp", () => {
    const h = harness();
    h.plugin.start();
    h.flush();
    assert.equal(h.events.length, 0);
    h.stream(true);
    const activity = h.events.at(-1)?.activity;
    assert.equal(activity?.type, 1);
    assert.equal(activity?.timestamps.start, 2000);
    h.stream(true);
    assert.equal(h.events.length, 1);
    h.store.activityName = "   ";
    h.store.details = "Hello";
    h.plugin.settings.def.activityName.onChange();
    h.flush();
    assert.equal(h.events.at(-1)?.activity?.name, "Streaming");
    assert.equal(h.events.at(-1)?.activity?.details, "Hello");
    assert.equal(h.events.at(-1)?.activity?.timestamps.start, 2000);
    h.plugin.flux.CONNECTION_OPEN();
    h.flush();
    assert.equal(h.events.length, 3);
    h.voice(null);
    assert.equal(h.events.at(-1)?.activity, null);
    h.stream(false);
    assert.equal(h.events.length, 4);
    assert.equal(h.plugin.authors[0].id, 757734679687463022n);
});

test("Stopping removes only this plugin's activity and cancels queued updates", () => {
    const h = harness();
    h.plugin.start();
    h.stream(true);
    h.plugin.settings.def.details.onChange();
    h.plugin.stop();
    h.flush();
    assert.equal(h.events.length, 2);
    assert.equal(h.events[1].activity, null);
    assert.equal(h.events[1].socketId, "StreamingStatus");
    assert.equal(h.streamListeners.size, 0);
    assert.equal(h.voiceListeners.size, 0);
    h.plugin.settings.def.details.onChange();
    h.flush();
    assert.equal(h.events.length, 2);
});

test("Streaming URLs reject lookalike hosts, credentials, ports, and non-HTTPS links", () => {
    const h = harness();
    const validate = h.plugin.settings.def.streamUrl.isValid;
    assert.ok(validate);
    for (const url of ["https://twitch.tv/a", "https://www.youtube.com/watch?v=a", "https://youtu.be/a"]) assert.equal(validate(url), true);
    for (const url of ["http://twitch.tv/a", "https://twitch.tv.evil.example/a", "https://evil.example/twitch.tv", "https://user@twitch.tv/a", "https://twitch.tv:444/a", "invalid"]) assert.equal(typeof validate(url), "string");
    h.store.streamUrl = "invalid";
    h.plugin.start();
    h.stream(true);
    assert.equal(h.events.at(-1)?.activity?.url, "https://www.twitch.tv/discord");
});
