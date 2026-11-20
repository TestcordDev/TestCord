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

type TestElement = { type: unknown; props: Record<string, any>; };

function findElement(root: TestElement, predicate: (element: TestElement) => boolean): TestElement | undefined {
    if (predicate(root)) return root;
    const children = Array.isArray(root.props.children) ? root.props.children : [root.props.children];
    for (const child of children) {
        if (!child || typeof child !== "object") continue;
        const match = findElement(child, predicate);
        if (match) return match;
    }
}

function harness() {
    const live = { position: 1, duration: 10, paused: false, speed: 1, volume: 1, muted: false };
    const states: unknown[] = [];
    const effects: Array<{ deps: readonly unknown[]; cleanup?: () => void; }> = [];
    const pendingEffects: Array<() => void> = [];
    const module = { exports: {} as Record<string, any> };
    const Component = () => null;
    let cursor = 0;
    let renders = 0;
    let player: TestElement;
    let intervalCallback: (() => void) | undefined;
    let intervalDelay: number | undefined;

    const source = {
        kind: "voice",
        key: "source",
        title: "Voice message",
        channelId: "channel",
        canVolume: false,
        isVisible: () => true,
        read: () => ({ ...live }),
        toggle: () => {
            live.paused = !live.paused;
            render();
        },
        seek() { },
        setSpeed() { },
        setVolume() { },
        toggleMute() { },
        stop() { }
    };

    function useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void] {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index] as T, value => {
            states[index] = typeof value === "function" ? (value as (previous: T) => T)(states[index] as T) : value;
            render();
        }];
    }

    function useEffect(create: () => void | (() => void), deps: readonly unknown[]) {
        const index = cursor++;
        const previous = effects[index];
        if (previous && previous.deps.length === deps.length && previous.deps.every((dep, i) => Object.is(dep, deps[i]))) return;
        previous?.cleanup?.();
        effects[index] = { deps };
        pendingEffects.push(() => {
            const cleanup = create();
            if (cleanup) effects[index].cleanup = cleanup;
        });
    }

    function render() {
        renders++;
        cursor = 0;
        const { AudioInBackgroundPlayer } = module.exports;
        player = AudioInBackgroundPlayer();
        for (const effect of pendingEffects.splice(0)) effect();
    }

    const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
    const documentStub = { visibilityState: "visible" };
    const sandbox = {
        document: documentStub,
        module,
        exports: module.exports,
        setInterval(callback: () => void, delay: number) {
            intervalCallback = callback;
            intervalDelay = delay;
            return 1;
        },
        clearInterval() { },
        require(id: string) {
            if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
            if (id === "@components/Button") return { Button: Component };
            if (id === "@components/Icons") return { Microphone: Component };
            if (id === "@utils/css") return { classNameFactory: () => (...names: string[]) => names.join(" ") };
            if (id === "@utils/text") return { formatDuration: (milliseconds: number) => String(milliseconds / 1000) };
            if (id === "@webpack/common") return {
                Button: Component,
                ChannelStore: {},
                SelectedChannelStore: { getChannelId: () => "channel" },
                Slider: Component,
                Tooltip: Component,
                useEffect,
                UserStore: {},
                useState,
                useStateFromStores: (_stores: unknown[], read: () => unknown) => read()
            };
            if (id === "./core") return {
                channelLabel: () => "Chat",
                nextSpeed: () => 1.25,
                openOrigin() { },
                useCurrentSource: () => source
            };
            if (id === "./settings") return { settings: { use: () => ({ skipSeconds: 5 }) } };
            throw new Error(`Unexpected require: ${id}`);
        }
    };
    const { url } = import.meta;
    const { code } = transformSync(readFileSync(new URL("./player.tsx", url), "utf8"), {
        loader: "tsx", format: "cjs", target: "es2022", jsx: "automatic"
    });
    vm.runInNewContext(code, sandbox);
    render();

    return {
        get player() { return player; },
        get renders() { return renders; },
        get intervalDelay() { return intervalDelay; },
        tick: () => intervalCallback?.(),
        nativeSeek(position: number) { live.position = position; },
        setVisibility(value: "visible" | "hidden") { documentStub.visibilityState = value; },
        control(label: string) {
            const control = findElement(player, element => element.props.label === label);
            assert.ok(control, `Missing ${label} control`);
            return control;
        },
        position() {
            const slider = findElement(player, element => element.props["aria-label"] === "Position");
            assert.ok(slider, "Missing position slider");
            return slider.props.value;
        }
    };
}

test("timeline pump keeps playing updates smooth without rendering while paused", () => {
    const h = harness();
    assert.equal(h.intervalDelay, 250);
    assert.equal(h.position(), 1);

    const playingRenders = h.renders;
    h.tick();
    assert.equal(h.renders, playingRenders + 1);

    h.control("Pause").props.onClick();
    assert.ok(h.control("Resume"));
    const pausedRenders = h.renders;
    h.tick();
    h.tick();
    assert.equal(h.renders, pausedRenders, "paused playback must not schedule timeline renders");

    h.control("Resume").props.onClick();
    assert.ok(h.control("Pause"));
    const resumedRenders = h.renders;
    h.tick();
    assert.equal(h.renders, resumedRenders + 1);
});

test("hidden windows do not render timeline ticks", () => {
    const h = harness();
    h.setVisibility("hidden");
    const hiddenRenders = h.renders;

    h.tick();
    h.tick();
    assert.equal(h.renders, hiddenRenders, "hidden windows must not render timeline ticks");

    h.setVisibility("visible");
    h.tick();
    assert.equal(h.renders, hiddenRenders + 1);
});

test("paused native seeks refresh once then stop rendering", () => {
    const h = harness();
    h.control("Pause").props.onClick();
    const pausedRenders = h.renders;

    h.nativeSeek(5);
    h.tick();
    assert.equal(h.renders, pausedRenders + 1);
    assert.equal(h.position(), 5);

    h.tick();
    h.tick();
    assert.equal(h.renders, pausedRenders + 1, "a stationary paused position must not keep rendering");
});
