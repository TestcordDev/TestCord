/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";

const source = stripTypeScriptTypes(readFileSync(new URL("./index.ts", import.meta.url), "utf8"))
    .replace(/^import .*;\n/gm, "")
    .replace("export default definePlugin(", "const plugin = definePlugin(");
const MAX_BYTES = 512 * 1024;

function buffer(length, value = 1) {
    const data = new Float32Array(length).fill(value);
    return { length, getChannelData: () => data };
}

function response({ length = null, bytes = 1, ok = true } = {}) {
    return {
        ok,
        headers: { get: () => length },
        reads: 0,
        async arrayBuffer() {
            this.reads++;
            return new ArrayBuffer(bytes);
        }
    };
}

function harness({ fetch = async () => response(), saved = {}, sampleRate = 1000 } = {}) {
    const timers = new Map();
    const calls = { fetch: [], decode: [] };
    const plain = { ...saved };
    const context = vm.createContext({
        AbortController,
        Math: Object.assign(Object.create(Math), { random: () => 0 }),
        EquicordDevs: { ryanamay: {}, Mocha: {} },
        OptionType: {},
        definePlugin: plugin => plugin,
        definePluginSettings: def => ({
            def, plain,
            store: new Proxy(plain, {
                get: (target, key) => key in target ? target[key] : def[key]?.default
            })
        }),
        SelectedChannelStore: { getChannelId: () => "selected" },
        UserStore: { getCurrentUser: () => ({ id: "self" }) },
        AudioContext: class {
            sampleRate = sampleRate;
            createBuffer(_channels, frames) { return buffer(frames, 0); }
            async decodeAudioData(data) {
                calls.decode.push(data.byteLength);
                return buffer(280);
            }
        },
        async fetch(...args) {
            calls.fetch.push(args);
            return fetch(...args);
        },
        setTimeout(callback, delay) {
            const id = timers.size + 1;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout: id => timers.delete(id)
    });
    const api = vm.runInContext(`${source}\n;({ loadSound, generateAnimalese, soundBuffers, settings, plugin });`, context);
    return { ...api, calls, timers, context };
}

test("loader accepts the 512 KiB boundary and clears its 10 second timer", async () => {
    const h = harness({ fetch: async () => response({ length: String(MAX_BYTES), bytes: MAX_BYTES }) });
    const pending = h.loadSound("https://fixture.invalid/sound.wav");
    const delays = [...h.timers.values()].map(timer => timer.delay);
    await pending;
    assert.deepEqual(delays, [10000]);
    assert.ok(h.calls.fetch[0][1].signal instanceof AbortSignal);
    assert.deepEqual(h.calls.decode, [MAX_BYTES]);
    assert.equal(h.timers.size, 0);
});

test("loader rejects oversized headers before reading and oversized bodies before decoding", async () => {
    for (const length of [String(MAX_BYTES + 1), null, "1"]) {
        const reply = response({ length, bytes: MAX_BYTES + 1 });
        const h = harness({ fetch: async () => reply });
        await assert.rejects(h.loadSound("https://fixture.invalid/sound.wav"), /size limit/);
        assert.equal(reply.reads, length === String(MAX_BYTES + 1) ? 0 : 1);
        assert.equal(h.calls.decode.length, 0);
        assert.equal(h.timers.size, 0);
    }
});

test("loader aborts a hung request or body read at 10 seconds", async () => {
    for (const stall of ["request", "body"]) {
        const { promise: stalled, resolve: markStalled } = Promise.withResolvers();
        const h = harness({
            fetch: (_url, { signal } = {}) => {
                const hang = () => new Promise((_resolve, reject) => {
                    signal?.addEventListener("abort", () => reject(new Error("aborted")));
                    markStalled();
                });
                return stall === "request" ? hang() : { ...response(), arrayBuffer: hang };
            }
        });
        const pending = h.loadSound("https://fixture.invalid/sound.wav");
        await stalled;
        assert.equal(h.timers.size, 1);
        const [{ delay, callback }] = h.timers.values();
        assert.equal(delay, 10000);
        callback();
        await assert.rejects(pending, /aborted/);
        assert.equal(h.timers.size, 0);
        assert.equal(h.calls.decode.length, 0);
    }
});

function messages(saved = {}) {
    const h = harness({ saved });
    const captured = [];
    h.context.captured = captured;
    vm.runInContext("generateAnimalese = async text => { captured.push(text); return null; };", h.context);
    return {
        ...h, captured,
        receive: (content, author = "other", overrides = {}) => h.plugin.flux.MESSAGE_CREATE({
            optimistic: false, type: "MESSAGE_CREATE", channelId: "selected",
            message: { content, author: { id: author }, channel_id: "selected" }, ...overrides
        })
    };
}

test("default coverage processes the first 200 characters of long messages including URLs", async () => {
    const h = messages();
    assert.equal(h.settings.def.messageLengthLimit.default, 0);
    const content = "https://fixture.invalid/ " + "ab".repeat(150);
    await h.receive(content);
    assert.deepEqual(h.captured, [content.slice(0, 200)]);
});

test("explicitly saved shorter-message and own-message filters remain effective", async () => {
    const h = messages({ messageLengthLimit: 50, processOwnMessages: false });
    await h.receive("ab".repeat(26));
    await h.receive("my message", "self");
    await h.receive("other message");
    assert.deepEqual(h.captured, ["other message"]);
});

test("saved message-length filters retain their threshold while generated text stays capped", async () => {
    for (const messageLengthLimit of [50, 200, 300]) {
        const h = messages({ messageLengthLimit });
        const content = "ab".repeat(200);
        await h.receive(content.slice(0, messageLengthLimit + 1));
        await h.receive(content.slice(0, messageLengthLimit));
        assert.deepEqual(h.captured, [content.slice(0, Math.min(200, messageLengthLimit))]);
    }
});

test("default coverage still rejects optimistic, sending, bot and other-channel events", async () => {
    const h = messages();
    await h.receive("hello", "other", { optimistic: true });
    await h.receive("hello", "other", { type: "OTHER" });
    await h.receive("hello", "other", { channelId: "elsewhere" });
    await h.receive("hello", "other", { message: { content: "hello", state: "SENDING" } });
    await h.receive("hello", "other", { message: { content: "hello", author: { bot: true } } });
    await h.receive("", "other");
    assert.deepEqual(h.captured, []);
});

test("output allocation covers every letter and its tail at all speed and pitch markers", async () => {
    for (const sampleRate of [1000, 44100, 48000]) {
        for (const speed of [0.5, 0.75, 1, 1.25, 1.5]) {
            for (const pitch of [0.75, 0.8, 0.85, 1, 1.15, 1.25, 1.35, 1.5]) {
                const h = harness({ saved: { speed, pitch }, sampleRate });
                const lengths = [0.8, 0.28, 0.28, 0.28].map(seconds => Math.floor(sampleRate * seconds));
                lengths.forEach((length, i) => { h.soundBuffers[`sound0${i + 1}`] = buffer(length, i + 1); });
                const output = await h.generateAnimalese("abcd");
                const slot = Math.floor(sampleRate * (0.09 / speed));
                const ends = lengths.map((length, i) => i * slot + Math.floor(length / (2.8 * pitch)));
                const label = `sampleRate=${sampleRate}, speed=${speed}, pitch=${pitch}`;
                assert.ok(output.length >= Math.max(...ends), `Truncated output at ${label}`);
                assert.equal(output.getChannelData(0)[ends[3] - 1], 4, `Missing final letter at ${label}`);
            }
        }
    }
});
