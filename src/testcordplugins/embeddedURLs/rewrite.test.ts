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

function loadPlugin() {
    const module = { exports: {} as { default?: any; } };
    runInNewContext(transformSync(readFileSync(new URL("./index.ts", import.meta.url), "utf8"), { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports, URL,
        require(id: string) {
            if (id === "@utils/types") return { __esModule: true, default: (p: unknown) => p, OptionType: {} };
            if (id === "@api/Settings") return { definePluginSettings: (def: Record<string, { default: unknown; }>) => ({ def, store: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) }) };
            throw new Error(`Unexpected host access: ${id}`);
        }
    });
    return module.exports.default;
}

function rewrite(plugin: any, content: string) {
    const message = { content };
    plugin.onBeforeMessageSend("unused", message);
    return message.content;
}

test("keeps the original raw URL defaults and providers", () => {
    const plugin = loadPlugin();
    assert.equal(plugin.settings.store.rewriteInMessages, false);
    assert.equal(plugin.settings.store.enableReddit, false);
    assert.equal(plugin.settings.store.enableBluesky, false);
    for (const [input, output] of [
        ["https://x.com/a/status/1?x=2#fragment", "https://www.fxtwitter.com/a/status/1?x=2"],
        ["https://www.twitter.com/a/status/1", "https://www.fxtwitter.com/a/status/1"],
        ["https://www.instagram.com/p/1", "https://www.kkinstagram.com/p/1"],
        ["https://vt.tiktok.com/1", "https://www.tnktok.com/1"]
    ]) assert.equal(rewrite(plugin, input), output);
    for (const content of ["Look https://x.com/a/status/1", "https://reddit.com/r/test", "https://bsky.app/profile/a", "https://twitter.com/a"]) {
        assert.equal(rewrite(plugin, content), content);
    }
});

test("rewrites every enabled site with configured providers without touching prose or code", () => {
    const plugin = loadPlugin();
    Object.assign(plugin.settings.store, { rewriteInMessages: true, enableReddit: true, enableBluesky: true, twitterProvider: "fixupx.com" });
    const before = "See (https://x.com/a/status/1?x=2#part), https://reddit.com/r/test and https://bsky.app/profile/a/post/1. <https://x.com/skip> `https://x.com/code`\n```ts\nhttps://reddit.com/r/code\n```\n[post](https://twitter.com/a/status/2)";
    const after = "See (https://fixupx.com/a/status/1?x=2#part), https://vxreddit.com/r/test and https://bskye.app/profile/a/post/1. <https://x.com/skip> `https://x.com/code`\n```ts\nhttps://reddit.com/r/code\n```\n[post](https://fixupx.com/a/status/2)";
    assert.equal(rewrite(plugin, before), after);
    assert.equal(rewrite(plugin, "http://x.com/a"), "https://fixupx.com/a");
    for (const content of ["``https://x.com/code`inside``", "```\nhttps://x.com/unclosed\nhttps://reddit.com/code", "`https://x.com/unclosed", "~~~ts\nhttps://x.com/code\nhttps://reddit.com/code\n~~~", "~~~\nhttps://x.com/code\nhttps://reddit.com/unclosed", "https://x.com.evil.test/a", "https://user:pass@x.com/a"]) assert.equal(rewrite(plugin, content), content);
    plugin.settings.store.enableTwitter = false;
    assert.equal(rewrite(plugin, "https://x.com/a"), "https://x.com/a");
});

test("rejects invalid provider settings without damaging the message", () => {
    const plugin = loadPlugin();
    plugin.settings.store.rewriteInMessages = true;
    for (const provider of ["https://bad.test", "bad.test/path", "bad.test:443", "user@bad.test", "", "bad test", 123, null, {}]) {
        assert.notEqual(plugin.settings.def.twitterProvider.isValid(provider), true);
        plugin.settings.store.twitterProvider = provider;
        assert.equal(rewrite(plugin, "https://x.com/a"), "https://x.com/a");
    }
});
