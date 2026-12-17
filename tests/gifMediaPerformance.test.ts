/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { transformSync } from "esbuild";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function loadFastGifPicker() {
    const images: FakeImage[] = [];
    class FakeImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = "";
        decoding = "";
        constructor() { images.push(this); }
        removeAttribute(name: string) { if (name === "src") this.src = ""; }
    }
    const source = readFileSync(new URL("../src/testcordplugins/FastGifPicker/index.tsx", import.meta.url), "utf8");
    const module = { exports: {} as { default: { preloadGifList(gifs: { src: string; }[]): void; stop(): void; }; } };
    const store = { preloadAllInBackground: true, backgroundPreloadConcurrency: 1, previewMode: "webp" };
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module,
        exports: module.exports,
        URL,
        Image: FakeImage,
        require(name: string) {
            if (name === "@api/Settings") return { __esModule: true, definePluginSettings: () => ({ store }) };
            if (name === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} };
            return {};
        }
    });
    return { plugin: module.exports.default, images };
}

test("stopping GIF preloads detaches pending decoders and ignores late completions", () => {
    const { plugin, images } = loadFastGifPicker();
    plugin.preloadGifList([{ src: "https://media.tenor.com/one/preview.gif" }, { src: "https://media.tenor.com/two/preview.gif" }]);
    assert.equal(images.length, 1);
    const lateLoad = images[0].onload;
    plugin.stop();
    assert.equal(images[0].onload, null);
    assert.equal(images[0].onerror, null);
    assert.equal(images[0].src, "");
    lateLoad?.();
    assert.equal(images.length, 1);
    plugin.preloadGifList([{ src: "https://media.tenor.com/one/preview.gif" }]);
    assert.equal(images.length, 2, "late completion must not repopulate the cleared ready cache");
});
