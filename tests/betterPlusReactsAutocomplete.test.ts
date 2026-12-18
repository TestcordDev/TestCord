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
    setMsgReference(plusses?: string | null, channelId?: string | null): void;
    patches: Array<{
        find: string;
        replacement: Array<{ match: RegExp; replace: string; }>;
    }>;
}

function canonicalizeMatch(match: RegExp): RegExp {
    const canonSource = match.source.replaceAll(/(\\*)\\i/g, (m, leadingEscapes) =>
        leadingEscapes.length % 2 === 0
            ? `${leadingEscapes}(?:[A-Za-z_$][\\w$]*)`
            : m.slice(1)
    );
    return new RegExp(canonSource, match.flags);
}

for (const path of ["equicordplugins/betterPlusReacts", "testcordplugins/betterplusreacts"]) {
    const source = readFileSync(new URL(`../src/${path}/index.ts`, import.meta.url), "utf8");

    function loadPlugin(messages: TestMessage[] | null = []) {
        let lookups = 0;
        const MessageStore = {
            getMessages(channelId: string) {
                assert.equal(this, MessageStore);
                assert.equal(channelId, "channel");
                lookups++;
                return messages ? { length: messages.length, getByIndex: (index: number) => messages[index] } : undefined;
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
        for (const word of ["/", "/help", ":", ":smile", "@", "@someone", "#channel", "", "text", "+text", "+@someone", null, undefined]) {
            plugin.message = { id: "stale" };
            plugin.setMsgReference(typeof word === "string" ? word.split(":")[0] : word, "channel");
            assert.equal(plugin.message, null, String(word));
        }
        plugin.setMsgReference("+", null);
        plugin.setMsgReference("+", undefined);
        assert.equal(plugin.message, null);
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

    test(`${path}: an empty channel, missing list, or out of range target has no message`, () => {
        const { plugin } = loadPlugin([{ id: "message" }]);
        plugin.setMsgReference("+", "channel");
        plugin.setMsgReference("++", "channel");
        assert.equal(plugin.getMsgReference(), null);

        const empty = loadPlugin([]);
        empty.plugin.setMsgReference("+", "channel");
        assert.equal(empty.plugin.getMsgReference(), null);

        const missing = loadPlugin(null);
        missing.plugin.setMsgReference("+", "channel");
        assert.equal(missing.plugin.getMsgReference(), null);
    });

    test(`${path}: the shared autocomplete patch reaches native query handling`, () => {
        const { plugin, lookups } = loadPlugin([{ id: "message" }]);
        const patch = plugin.patches.find(p => p.find === "this.props.activeCommandOption,");
        assert.ok(patch);
        const original = "function(){if(null==this.props.editorRef.current)return;return {currentWord:this.props.currentWord,activeCommandOption:this.props.activeCommandOption}}";
        const patched = patch.replacement.reduce((code, replacement) => {
            const next = code.replace(canonicalizeMatch(replacement.match), replacement.replace);
            assert.notEqual(next, code);
            return next;
        }, original);
        const query: (this: {
            props: {
                editorRef: { current: object | null; };
                currentWord?: string | null;
                channel?: { id: string; } | null;
                activeCommandOption?: unknown;
            };
        }) => { currentWord?: string | null; } | undefined = runInNewContext(`(${patched})`, { $self: plugin });

        for (const word of ["/", "/help", ":smile", "@", "@someone", "#", "#channel", null, undefined]) {
            assert.equal(query.call({ props: { editorRef: { current: {} }, currentWord: word, channel: { id: "channel" } } })?.currentWord, word);
        }
        assert.equal(query.call({ props: { editorRef: { current: {} }, currentWord: "++:smile", channel: null } })?.currentWord, "+:smile");
        assert.equal(lookups(), 0);
        assert.equal(query.call({ props: { editorRef: { current: {} }, currentWord: "++:smile", channel: { id: "channel" } } })?.currentWord, "+:smile");
        assert.equal(lookups(), 1);
        assert.equal(query.call({ props: { editorRef: { current: null }, currentWord: "@", channel: { id: "channel" } } }), undefined);
        assert.equal(lookups(), 1);
    });

    test(`${path}: the reaction command patch matches 1+ plusses and reads the 80-char Discord emoji context`, () => {
        const { plugin } = loadPlugin([{ id: "oldest" }, { id: "newest" }]);
        const patch = plugin.patches.find(p => p.find === ".SLASH_COMMAND_USED,");
        assert.ok(patch);
        const original =
            "({match:/^\\+:(.+?): *$/,action(e,t){let{isEdit:n,channel:s}=t;if(n||!h.A.hasPresent(s.id))return;" +
            "let i=h.A.getMessages(s.id).last();if(null==i||null==i.id)return;" +
            "let a=r.Ay.getDisambiguatedEmojiContext(s.guild_id).getByName(e.trim().slice(2,-1));" +
            "if(null!=a)return(0,c.BB)(s.id,i.id,(0,u.jq)(a)),{content:\"\"}}})";
        const patched = patch.replacement.reduce((code, replacement) => {
            const next = code.replace(canonicalizeMatch(replacement.match), replacement.replace);
            assert.notEqual(next, code);
            return next;
        }, original);

        const reacted: Array<[string, string, string]> = [];
        const reaction: {
            match: RegExp;
            action(content: string, ctx: { isEdit: boolean; channel: { id: string; guild_id: string; }; }): unknown;
        } = runInNewContext(patched, {
            $self: plugin,
            h: { A: { hasPresent: () => true } },
            r: { Ay: { getDisambiguatedEmojiContext: () => ({ getByName: (name: string) => ({ name }) }) } },
            c: { BB: (channelId: string, msgId: string, emoji: string) => reacted.push([channelId, msgId, emoji]) },
            u: { jq: (emoji: { name: string; }) => emoji.name }
        });

        assert.equal(reaction.match.test(":smile:"), false);
        assert.equal(reaction.match.test("+:smile:"), true);
        assert.equal(reaction.match.test("++:smile:"), true);

        plugin.setMsgReference("++", "channel");
        const result = reaction.action("++:smile:", { isEdit: false, channel: { id: "channel", guild_id: "guild" } }) as { content?: string; };
        assert.equal(result?.content, "");
        assert.deepEqual(reacted, [["channel", "oldest", "smile"]]);
        assert.equal(plugin.message, null);
    });

    test(`${path}: the reaction command patch still matches after MessageLogger rewrites getMessages().last()`, () => {
        const { plugin } = loadPlugin([{ id: "oldest" }, { id: "newest" }]);
        const patch = plugin.patches.find(p => p.find === ".SLASH_COMMAND_USED,");
        assert.ok(patch);
        const afterMessageLogger =
            "({match:/^\\+:(.+?): *$/,action(e,t){let{isEdit:n,channel:s}=t;if(n||!h.A.hasPresent(s.id))return;" +
            "let i=Vencord.Plugins.plugins.MessageLogger.getReactionTarget(s.id);if(null==i||null==i.id)return;" +
            "let a=r.Ay.getDisambiguatedEmojiContext(s.guild_id).getByName(e.trim().slice(2,-1));" +
            "if(null!=a)return(0,c.BB)(s.id,i.id,(0,u.jq)(a)),{content:\"\"}}})";
        const patched = patch.replacement.reduce((code, replacement) => {
            const next = code.replace(canonicalizeMatch(replacement.match), replacement.replace);
            assert.notEqual(next, code);
            return next;
        }, afterMessageLogger);
        assert.ok(patched.includes("let i=$self.getMsgReference();"));
    });
}
