/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

import { getLastVisibleQuickReaction } from "./quickReaction";

test("last visible quick reaction skips hidden, disabled and unrelated buttons without clicking", () => {
    const previous = { getComputedStyle: globalThis.getComputedStyle, innerWidth: globalThis.innerWidth, innerHeight: globalThis.innerHeight };
    Object.assign(globalThis, { innerWidth: 1000, innerHeight: 800, getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }) });
    function button(label: string, id: string, top = 10, disabled = false) {
        return {
            getAttribute: (key: string) => key === "aria-label" ? label : null,
            hasAttribute: () => disabled,
            getBoundingClientRect: () => ({ width: 20, height: 20, top, bottom: top + 20, left: 10, right: 30 }),
            querySelector: () => ({ src: `https://cdn.discordapp.com/emojis/${id}.gif`, alt: ":party~2:" })
        };
    }
    const buttons = [button("React with :first:", "1"), button("Add :party:", "222222222222222222"), button("React with :hidden:", "3", 900), button("React with :disabled:", "4", 10, true), button("Copy emoji", "5"), button("2 reactions, react with :pill:", "6")];
    const root = { querySelectorAll: () => buttons } as unknown as ParentNode;
    try {
        assert.equal(getLastVisibleQuickReaction(root, (name, id) => `${name}:${id}`), "party:222222222222222222");
        assert.equal(getLastVisibleQuickReaction(root, () => null) ?? "💀", "💀");
        assert.equal(getLastVisibleQuickReaction({ querySelectorAll: () => [] } as unknown as ParentNode, () => "bad") ?? "💀", "💀");
    } finally {
        Object.assign(globalThis, previous);
    }
});

test("actual configured reaction resolver falls back on lookup failure and keeps normalized additional emojis", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    const functions = source.slice(source.indexOf("function normalizeEmoji("), source.indexOf("const canSend ="));
    const config = { reactionSource: "quick-menu", reactEmoji: "<a:party:1234567890123456789>", addAdditionalReacts: true, additionalReactEmojis: "party:1234567890123456789, 👍" };
    const context = {
        settings: { store: config }, document: {}, MAX_ADDITIONAL_REACT_EMOJIS: 8,
        getLastVisibleQuickReaction: () => { throw new Error("unavailable picker"); },
        logger: { warn() {} }
    };
    const { code } = transformSync(`${functions}\ngetConfiguredReactionEmojis()`, { loader: "ts" });
    assert.deepEqual(Array.from(vm.runInNewContext(code, context)), ["party:1234567890123456789", "👍"]);
});
