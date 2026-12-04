/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

import { build, transformSync } from "esbuild";

async function fixture() {
    const output = await build({
        entryPoints: [new URL("./selection.tsx", import.meta.url).pathname], bundle: true, write: false,
        format: "cjs", platform: "node", jsx: "transform", jsxFactory: "React.createElement",
        plugins: [{ name: "fixture-boundaries", setup(build) {
            build.onResolve({ filter: /^@/ }, args => ({ path: args.path, external: true }));
        } }]
    });
    let copied, refused = false;
    const toasts = [];
    const store = new Map();
    const channels = { "10": { id: "10", name: "fixture", type: 1, recipients: ["7"] } };
    const common = {
        ChannelStore: { getChannel: id => channels[id], getSortedPrivateChannels: () => Object.values(channels) },
        SelectedChannelStore: { getChannelId: () => "10" },
        UserStore: { getUser: () => ({ id: "7", username: "Fixture" }) },
        MessageStore: { getMessage: (channel, id) => store.get(id) },
        showToast: toast => toasts.push(toast),
        Menu: { MenuItem: "MenuItem" },
        React: { createElement: (type, props, ...children) => ({ type, props, children }) },
        RestAPI: new Proxy({}, { get() { throw new Error("No Discord API allowed"); } })
    };
    const selectionSettings = { selectionFormat: "json" };
    const require = createRequire(import.meta.url);
    const exports = {};
    const Element = class Element { closest() { return null; } };
    const context = {
        exports, module: { exports }, structuredClone, console, URL, Date, Set, Map,
        Element,
        require(id) {
            if (id === "@webpack/common") return common;
            if (id === "@components/Button") return { Button: "Button" };
            if (id === "@utils/clipboard") return { copyToClipboard: async text => { if (refused) throw Error("clipboard refused"); copied = text; } };
            if (id === "@utils/types") return { OptionType: {} };
            if (id === "@api/Settings") return { definePluginSettings: () => ({ store: selectionSettings }) };
            return require(id);
        }
    };
    vm.runInNewContext(output.outputFiles[0].text, context);
    return { api: context.module.exports, store, common, toasts, Element, copied: () => copied, setFormat: format => { selectionSettings.selectionFormat = format; }, refuse: () => { refused = true; } };
}

const message = (id, content) => ({
    id, channel_id: "10", type: 0, author: { id: "7", username: "Fixture" },
    content, timestamp: new Date("2026-01-01T00:00:00Z"),
    attachments: [{ id: "3", url: "https://example.invalid/original.png", filename: "original.png", size: 1 }]
});

test("selected snapshots survive virtual-scroll eviction, sort snowflakes and keep data on clipboard refusal", async () => {
    const f = await fixture();
    const newest = message("1000000000000000000", "newer");
    const oldest = message("999999999999999999", "older");
    f.store.set(newest.id, newest);
    f.store.set(oldest.id, oldest);
    f.api.beginMessageSelection("10");
    let prevented = 0;
    const event = { button: 0, detail: 1, target: null, preventDefault: () => prevented++, stopPropagation() {} };
    assert.equal(f.api.handleSelectionClick(newest, { id: "10" }, event), true);
    f.api.toggleSelectedMessage(oldest);
    assert.equal(prevented, 1);
    newest.content = "mutated";
    newest.attachments[0].filename = "mutated.png";
    f.store.clear();
    await f.api.copySelectedMessages();
    const parsed = JSON.parse(f.copied());
    assert.deepEqual(parsed.messages.map(m => m.id), [oldest.id, newest.id]);
    assert.equal(parsed.messages[1].content, "newer");
    assert.equal(parsed.messages[1].attachments[0].fileName, "original.png");
    assert.equal(f.api.handleSelectionClick(oldest, { id: "99" }, event), false);
    const button = new f.Element();
    button.closest = () => button;
    f.api.handleSelectionClick(oldest, { id: "10" }, { ...event, target: { parentElement: button } });
    await f.api.copySelectedMessages();
    assert.equal(JSON.parse(f.copied()).messages.length, 2);
    f.setFormat("md");
    await f.api.copySelectedMessages();
    assert.match(f.copied(), /\*\*Fixture\*\*/);
    f.setFormat("txt");
    await f.api.copySelectedMessages();
    assert.match(f.copied(), /Messages: 2/);
    f.refuse();
    await f.api.copySelectedMessages();
    assert.match(f.toasts.at(-1).text, /selection is kept/);
    f.api.toggleSelectedMessage(oldest);
    f.api.endMessageSelection();
    assert.equal(f.api.isSelectingMessages(), false);
});

test("MessageClickActions cannot execute a queued destructive gesture once a selection session starts", async () => {
    const source = readFileSync(new URL("../../plugins/messageClickActions/index.ts", import.meta.url), "utf8");
    const execute = source.slice(source.indexOf("async function executeAction("), source.indexOf("export default definePlugin("));
    const { code } = transformSync(`${execute}\nexecuteAction("DELETE", {}, { id: "10" }, {})`, { loader: "ts" });
    await vm.runInNewContext(code, {
        isSelectingMessages: id => id === "10",
        AuthenticationStore: { getId() { assert.fail("selection must return before destructive gesture work"); } }
    });
});
