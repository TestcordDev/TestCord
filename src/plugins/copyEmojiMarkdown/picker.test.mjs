/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

import { build } from "esbuild";

const output = await build({
    entryPoints: [new URL("./index.tsx", import.meta.url).pathname], bundle: true, write: false,
    format: "cjs", platform: "node", jsx: "transform", jsxFactory: "React.createElement",
    plugins: [{ name: "fixture-boundaries", setup(build) {
        build.onResolve({ filter: /^@/ }, args => ({ path: args.path, external: true }));
    } }]
});
const require = createRequire(import.meta.url);
const copied = [];
const context = {
    exports: {}, module: { exports: {} }, URL,
    React: { createElement: (type, props, ...children) => ({ type, props, children }) },
    require(id) {
        if (id === "@api/Settings") return { definePluginSettings: () => ({ store: { copyUnicode: true } }) };
        if (id === "@utils/types") return { __esModule: true, default: value => value, OptionType: {} };
        if (id === "@components/Icons") return { CopyIcon: "CopyIcon" };
        if (id === "@utils/constants") return { Devs: {} };
        if (id === "@utils/discord") return { copyWithToast: text => copied.push(text) };
        if (id === "@webpack") return { findByPropsLazy: () => ({ convertNameToSurrogate: () => "🙂" }) };
        if (id === "@webpack/common") return { Menu: { MenuItem: "MenuItem" } };
        return require(id);
    }
};
vm.runInNewContext(output.outputFiles[0].text, context);
const patch = context.module.exports.default.contextMenus["expression-picker"];

test("raw-ID picker action keeps snowflake precision, needs no image, and does not replace animated markdown", () => {
    const target = { dataset: { type: "emoji", id: "1234567890123456789", name: "party~2" }, firstChild: { src: "https://cdn.discordapp.com/emojis/1234567890123456789.gif" } };
    const items = [];
    patch(items, { target });
    items.find(item => item.props.id === "vc-copy-emoji-id").props.action();
    assert.equal(copied.pop(), "1234567890123456789");
    items.find(item => item.props.id === "vc-copy-emoji-markdown").props.action();
    assert.equal(copied.pop(), "<a:party:1234567890123456789>");
    patch(items, { target });
    assert.equal(items.filter(item => item.props.id === "vc-copy-emoji-id").length, 1);
    const withoutImage = [];
    patch(withoutImage, { target: { dataset: { type: "emoji", id: "1234567890123456789" } } });
    withoutImage.find(item => item.props.id === "vc-copy-emoji-id").props.action();
    assert.equal(copied.pop(), "1234567890123456789");
    for (const dataset of [{ type: "emoji", id: "" }, { type: "emoji", id: "🙂" }, { type: "sticker", id: "123" }]) {
        const children = [];
        patch(children, { target: { dataset } });
        assert.equal(children.some(item => item.props.id === "vc-copy-emoji-id"), false);
    }
});
