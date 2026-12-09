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

function harness() {
    const loads = new Map<string, (value: string) => void>();
    const played: string[] = [];
    const categories: Record<string, { src: string; volume: number; }> = { dm: { src: "f:first", volume: 100 } };
    const files = { first: { name: "First", size: 1, added: 0 }, second: { name: "Second", size: 1, added: 0 } };
    let stopped = 0;
    const store = { categories, sounds: {}, files, masterVolume: 100 };
    const imports: Record<string, unknown> = {
        "./styles.css": {},
        "@api/AudioPlayer": { playAudio: (audio: string) => { played.push(audio); return { stop: () => stopped++ }; } },
        "@api/DataStore": {
            get: (key: string) => new Promise<string>(resolve => loads.set(key, resolve)),
            del: async () => { }
        },
        "@api/Settings": { definePluginSettings: () => ({ store }) },
        "@utils/constants": { TestcordDevs: { visiuun: {} } },
        "@utils/Logger": { Logger: class { error(message: string, error: unknown) { throw new Error(message, { cause: error }); } } },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} },
        "@webpack/common": { FluxDispatcher: { addInterceptor() { } } }
    };
    const source = readFileSync(new URL("../src/testcordplugins/notificationSounds/index.tsx", import.meta.url), "utf8");
    const module = { exports: {} };
    const { code } = transformSync(`${source}\nexport { loadFile, resolveSource, preview, stopPreview, removeFile };`, { loader: "tsx", format: "cjs" });
    vm.runInNewContext(code, { module, require: (id: string) => { assert.ok(id in imports, `Unexpected import: ${id}`); return imports[id]; } });
    const { default: plugin, ...helpers } = module.exports as {
        default: { start(): void; stop(): void; };
        loadFile(id: string): Promise<string | null>;
        resolveSource(src: string): string | null | undefined;
        preview(config: { src: string; volume: number; }): Promise<void>;
        stopPreview(): void;
        removeFile(id: string): Promise<void>;
    };
    plugin.start();
    const audio = { ...helpers, stopAudio: () => plugin.stop() };
    return {
        audio, played, stopped: () => stopped,
        finish(id: string, value = "data:audio/mp3;base64,AAAA") {
            const resolve = loads.get(`NotificationSounds_file_${id}`);
            assert.ok(resolve);
            resolve(value);
        }
    };
}

test("File loading is deduplicated and plugin shutdown prevents stale cache repopulation", async () => {
    const h = harness();
    const first = h.audio.loadFile("first");
    assert.equal(h.audio.loadFile("first"), first);
    h.audio.stopAudio();
    h.finish("first");
    await first;
    assert.equal(h.audio.resolveSource("f:first"), undefined);
    h.audio.stopAudio();
});

test("Closing the settings preview does not discard notification audio", async () => {
    const h = harness();
    const load = h.audio.loadFile("first");
    h.finish("first");
    await load;
    await h.audio.preview({ src: "f:first", volume: 100 });
    h.audio.stopPreview();
    assert.equal(h.stopped(), 1);
    assert.equal(h.audio.resolveSource("f:first"), "data:audio/mp3;base64,AAAA");
});

test("Async previews cannot play after shutdown or overtake a newer preview", async () => {
    const h = harness();
    const pending = h.audio.preview({ src: "f:first", volume: 100 });
    await h.audio.preview({ src: "d:message2", volume: 100 });
    h.finish("first");
    await pending;
    assert.deepEqual(h.played, ["message2"]);
    const second = h.audio.preview({ src: "f:second", volume: 100 });
    h.audio.stopAudio();
    h.finish("second");
    await second;
    assert.deepEqual(h.played, ["message2"]);
    await h.audio.preview({ src: "d:message1", volume: 0 });
    assert.deepEqual(h.played, ["message2"]);
});

test("Deleting a loaded sound resets referencing rules and removes cached audio", async () => {
    const h = harness();
    const load = h.audio.loadFile("first");
    h.finish("first");
    await load;
    await h.audio.removeFile("first");
    assert.equal(h.audio.resolveSource("f:first"), undefined);
    h.audio.stopAudio();
});
