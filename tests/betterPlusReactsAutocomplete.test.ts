/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { ModuleKind, transpileModule } from "typescript";

interface TestMessage {
    id: string;
}

interface TestPlugin {
    message: TestMessage | null;
    getMsgReference(): TestMessage | null;
    setMsgReference(plusses: string, channelId: string): void;
    patches: Array<{
        find: string;
        replacement: Array<{ match: RegExp; replace: string; }>;
    }>;
}

for (const path of ["equicordplugins/betterPlusReacts", "testcordplugins/betterplusreacts"]) {
    const source = readFileSync(new URL(`../src/${path}/index.ts`, import.meta.url), "utf8");

    function loadPlugin(messages: TestMessage[] = []) {
        let lookups = 0;
        const MessageStore = {
            getMessages(channelId: string) {
                assert.equal(this, MessageStore);
                assert.equal(channelId, "channel");
                lookups++;
                return { length: messages.length, getByIndex: (index: number) => messages[index] };
            }
        };
        const exports: { default?: TestPlugin; } = {};
        const { outputText } = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS } });
        runInNewContext(outputText, {
            exports,
            require(id: string) {
                switch (id) {
                    case "@utils/constants": return { Devs: { Joona: {} } };
                    case "@utils/types": return { __esModule: true, default: (plugin: TestPlugin) => plugin };
                    case "@webpack/common": return { MessageStore };
                    default: throw new Error(`Unexpected import ${id}.`);
                }
            }
        });
        const plugin = exports.default;
        assert.ok(plugin);
        return { plugin, lookups: () => lookups };
    }

    test(`${path}: ordinary autocomplete does not look up a reaction target`, () => {
        const { plugin, lookups } = loadPlugin([{ id: "message" }]);
        for (const word of ["/", "/help", ":", ":smile", "@", "@someone", "#channel", "", "text", "+text", "+@someone"]) {
            plugin.message = { id: "stale" };
            plugin.setMsgReference(word.split(":")[0], "channel");
            assert.equal(plugin.message, null, word);
        }
        assert.equal(lookups(), 0);
    });

    test(`${path}: plus reactions select the nth most recent message`, () => {
        const messages = [{ id: "oldest" }, { id: "middle" }, { id: "newest" }];
        const { plugin, lookups } = loadPlugin(messages);
        for (const [index, plusses] of ["+", "++", "+++"].entries()) {
            plugin.setMsgReference(plusses, "channel");
            assert.equal(plugin.message, messages[messages.length - index - 1]);
            assert.equal(plugin.getMsgReference(), messages[messages.length - index - 1]);
            assert.equal(plugin.message, null);
        }
        assert.equal(lookups(), 3);
    });

    test(`${path}: an empty channel or out of range target has no message`, () => {
        const { plugin } = loadPlugin([{ id: "message" }]);
        plugin.setMsgReference("+", "channel");
        plugin.setMsgReference("++", "channel");
        assert.equal(plugin.getMsgReference(), null);

        const empty = loadPlugin();
        empty.plugin.setMsgReference("+", "channel");
        assert.equal(empty.plugin.getMsgReference(), null);
    });

    test(`${path}: the shared autocomplete patch reaches native query handling`, () => {
        const { plugin, lookups } = loadPlugin([{ id: "message" }]);
        const patch = plugin.patches.find(p => p.find === "this.props.activeCommandOption,");
        assert.ok(patch);
        const original = "function(){if(null==this.props.editorRef.current)return;return {currentWord:this.props.currentWord,activeCommandOption:this.props.activeCommandOption}}";
        const patched = patch.replacement.reduce((code, replacement) => {
            const next = code.replace(replacement.match, replacement.replace);
            assert.notEqual(next, code);
            return next;
        }, original);
        const query: (this: { props: { editorRef: { current: object | null; }; currentWord: string; channel: { id: string; }; }; }) => { currentWord: string; } | undefined = runInNewContext(`(${patched})`, { $self: plugin });

        for (const word of ["/", "/help", ":smile", "@", "@someone"]) {
            assert.equal(query.call({ props: { editorRef: { current: {} }, currentWord: word, channel: { id: "channel" } } })?.currentWord, word);
        }
        assert.equal(lookups(), 0);
        assert.equal(query.call({ props: { editorRef: { current: {} }, currentWord: "++:smile", channel: { id: "channel" } } })?.currentWord, "+:smile");
        assert.equal(lookups(), 1);
        assert.equal(query.call({ props: { editorRef: { current: null }, currentWord: "@", channel: { id: "channel" } } }), undefined);
        assert.equal(lookups(), 1);
    });
}
