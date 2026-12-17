/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

import { DEFAULT_OPTIONS, type ExMessage } from "../src/testcordplugins/exporterEnhanced/types";

async function load(path: string, fixture: Record<string, unknown>, stubs: Record<string, string>, expose = "") {
    const source = process.env.SPECIAL_MSGS_BASELINE
        ? execFileSync("git", ["show", `bd50d146f:${path}`], { encoding: "utf8" })
        : readFileSync(resolve(path), "utf8");
    const output = await build({
        stdin: { contents: `${source}\n${expose}`, resolveDir: resolve(path, ".."), loader: path.endsWith("tsx") ? "tsx" : "ts" },
        bundle: true, write: false, format: "cjs", platform: "node", jsxFactory: "React.createElement",
        plugins: [{ name: "fixtures", setup(b) {
            b.onResolve({ filter: /.*/ }, args => Object.hasOwn(stubs, args.path) ? { path: args.path, namespace: "fixture" } : undefined);
            b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ contents: stubs[args.path], loader: "js" }));
        } }]
    });
    const module = { exports: {} };
    runInNewContext(output.outputFiles[0].text, { module, exports: module.exports, fixture, structuredClone, TextEncoder, TextDecoder, AbortController, console });
    return module.exports as Record<string, (...args: unknown[]) => any>;
}
const storage = { "@api/DataStore": "export const get=async()=>fixture.stored;export const set=async()=>{};" };

test("private history append preserves snapshots, order, deduplication and the existing 1000 row ceiling", async () => {
    const api = await load("src/testcordplugins/e2eeChat/store.ts", {}, storage);
    const first = { id: "0", content: "first", timestamp: 1, outgoing: false };
    api.replaceMessages("chat", [first]);
    const snapshot = api.messagesFor("chat");
    for (let i = 1; i <= 1000; i++) api.appendMessage("chat", { ...first, id: String(i) });
    assert.equal(snapshot.length, 1);
    assert.equal(snapshot[0], first);
    const messages = api.messagesFor("chat");
    assert.equal(messages.length, 1000);
    assert.equal(messages[0].id, "1");
    assert.equal(messages[999].id, "1000");
    api.appendMessage("chat", { ...first, id: "1000", content: "duplicate" });
    assert.equal(api.messagesFor("chat"), messages);
    api.clearStore();
    assert.equal(api.messagesFor("chat").length, 0);
});

test("private retention polling does not replace history or redraw unchanged chats", async () => {
    const kept = { id: "new", content: "kept", timestamp: Date.now(), outgoing: false };
    const fixture = { user: { id: "account" }, conversations: [{ channelId: "chat", hiddenBefore: 1, autoDeleteSeconds: 0 }], messages: [kept], replacements: 0 };
    const api = await load("src/testcordplugins/e2eeChat/controller.ts", fixture, {
        "@api/Notifications": "export const showNotification=()=>{};",
        "@webpack/common": "export const UserStore={getCurrentUser:()=>fixture.user};",
        "./backend": "export const stopAll=()=>{};export const pollProviders=async()=>({});export const providerContacts=()=>[];export const providerStatus=()=>({connected:false});export const providerHistory=async()=>({});export const sendProviderMessage=async()=>({});export const openLocalConversation=async()=>({});",
        "./store": "export const loadStore=async()=>{};export const clearStore=()=>{};export const allConversations=()=>fixture.conversations;export const messagesFor=()=>fixture.messages;export const replaceMessages=(id,rows)=>{fixture.replacements++;fixture.messages=rows};export const conversationByChannel=()=>{};export const conversationByProvider=()=>{};export const appendMessage=()=>{};export const clearHistory=async()=>{};export const saveStore=async()=>{};export const upsertConversation=async()=>{};",
        "./ChatView": "export const showChat=()=>{};",
        "./invitations": "export const handleControl=()=>{};"
    });
    await api.initStore();
    let changes = 0;
    api.subscribeUi(() => changes++);
    const original = fixture.messages;
    for (let i = 0; i < 10; i++) api.purgeExpired();
    assert.deepEqual(fixture.messages, original);
    assert.equal(fixture.replacements, 0);
    assert.equal(changes, 0);
    fixture.messages = [{ ...kept, id: "old", timestamp: 1 }, kept];
    api.purgeExpired();
    assert.equal(fixture.messages.length, 1);
    assert.equal(fixture.messages[0], kept);
    assert.equal(changes, 1);
});

test("empty provider polls do not redraw private chats, while message and control events still do", async () => {
    const fixture = { user: { id: "account" }, events: [] as Array<Record<string, unknown>>, appended: 0, controls: 0 };
    const api = await load("src/testcordplugins/e2eeChat/controller.ts", fixture, {
        "@api/Notifications": "export const showNotification=()=>{};",
        "@webpack/common": "export const UserStore={getCurrentUser:()=>fixture.user};",
        "./backend": "export const stopAll=()=>{};export const pollProviders=async()=>({messages:{simplex:{messages:fixture.events}}});export const providerContacts=()=>[];export const providerStatus=()=>({connected:false});export const providerHistory=async()=>({});export const sendProviderMessage=async()=>({});export const openLocalConversation=async()=>({});",
        "./store": "export const loadStore=async()=>{};export const clearStore=()=>{};export const allConversations=()=>[];export const messagesFor=()=>[];export const replaceMessages=()=>{};export const conversationByChannel=()=>{};export const conversationByProvider=()=>({channelId:'chat'});export const appendMessage=()=>{fixture.appended++};export const clearHistory=async()=>{};export const saveStore=async()=>{};export const upsertConversation=async()=>{};",
        "./ChatView": "export const showChat=()=>{};",
        "./invitations": "export const handleControl=async()=>{fixture.controls++};"
    });
    api.configureController(() => ({ notifications: false }));
    await api.initStore();
    let changes = 0;
    api.subscribeUi(() => changes++);
    for (let i = 0; i < 10; i++) await api.pump();
    assert.equal(changes, 0);
    fixture.events = [{ conversationId: "peer", providerMessageId: "1", text: "hello", timestamp: new Date().toISOString() }];
    await api.pump();
    assert.equal(fixture.appended, 1);
    assert.equal(changes, 1);
    fixture.events = [{ conversationId: "peer", text: "e2e-control:ack" }];
    await api.pump();
    assert.equal(fixture.controls, 1);
    assert.equal(changes, 2);
});

function hookFixture() {
    let values: unknown[] = [], deps: unknown[][] = [], cleanups: Array<(() => void) | undefined> = [], cursor = 0;
    let effects: Array<() => void> = [];
    return {
        begin() { cursor = 0; effects = []; },
        flush() { effects.forEach(effect => effect()); },
        unmount() { cleanups.forEach(cleanup => cleanup?.()); },
        state(initial: unknown) {
            const index = cursor++;
            if (!(index in values)) values[index] = initial;
            return [values[index], (value: unknown) => { values[index] = value; }];
        },
        effect(effect: () => (() => void) | undefined, next?: unknown[]) {
            const index = cursor++;
            if (next && deps[index] && next.length === deps[index].length && next.every((v, i) => Object.is(v, deps[index][i]))) return;
            effects.push(() => { cleanups[index]?.(); cleanups[index] = effect(); });
            deps[index] = next ?? [];
        }
    };
}

const hookStub = "export const useState=v=>fixture.hooks.state(v);export const useEffect=(f,d)=>fixture.hooks.effect(f,d);";

test("message tooltip fetch is render-stable, keyed and ignores unmounted results", async () => {
    const pending: Array<(value: unknown) => void> = [];
    const fixture = { hooks: hookFixture(), calls: 0, received: 0, cached: undefined };
    const api = await load("src/equicordplugins/messageLinkTooltip/index.tsx", fixture, {
        "./style.css": "",
        "@api/index": "export const TestcordRequestCoordinator={fetchMessageAround:()=>{fixture.calls++;return new Promise(r=>fixture.pending.push(r))}};",
        "@api/Settings": "export const definePluginSettings=()=>({store:{}});",
        "@api/UserSettings": "export const getUserSettingLazy=()=>({});",
        "@components/ErrorBoundary": "export default {wrap:f=>f};",
        "@utils/constants": "export const Devs={};",
        "@utils/types": "export default x=>x;export const OptionType={BOOLEAN:0,SELECT:1};",
        "@webpack": "export const findComponentByCodeLazy=()=>null;",
        "@webpack/common": `${hookStub}export const useStateFromStores=(stores,get)=>get();export const ChannelStore={};export const Tooltip=()=>null;export const MessageStore={getMessage:()=>fixture.cached,getMessages:()=>({receiveMessage:m=>{fixture.received++;return {get:()=>m}}})};`
    }, "export { useMessage as checkMessage };");
    Object.assign(fixture, { pending });
    const render = (channel: string, id: string) => { fixture.hooks.begin(); const message = api.checkMessage(channel, id); fixture.hooks.flush(); return message; };
    render("a", "1"); render("a", "1"); render("a", "1");
    assert.equal(fixture.calls, 1);
    render("b", "2");
    assert.equal(fixture.calls, 2);
    pending[0]({ id: "1" });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(fixture.received, 0);
    pending[1]({ id: "2" });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(render("b", "2")?.id, "2");
    render("c", "3");
    fixture.hooks.unmount();
    pending[2]({ id: "3" });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(fixture.received, 1);
});

test("collapsed HTML full-view control releases its local document and reuses the bounded cache", async () => {
    const fixture = { hooks: hookFixture(), calls: 0 };
    const api = await load("src/testcordplugins/HtmlViewer/useArtifact.ts", fixture, {
        "@webpack/common": hookStub,
        "./fetchArtifact": "export const fetchArtifact=async()=>{fixture.calls++;return '<html>artifact</html>'};"
    });
    const render = (enabled: boolean) => { fixture.hooks.begin(); const value = api.useArtifactHtml("id", "https://cdn.discordapp.com/file", enabled); fixture.hooks.flush(); return value; };
    render(true);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(render(true).html, "<html>artifact</html>");
    render(false);
    assert.equal(render(false).html, undefined);
    render(true);
    assert.equal(render(true).html, "<html>artifact</html>");
    assert.equal(fixture.calls, 1);
    fixture.hooks.unmount();
});

test("table parser rejects pipe-free prose before allocating line and fence arrays", async () => {
    const fixture = { scans: 0 };
    const api = await load("src/equicordplugins/markdownTables/parser.ts", fixture, {}, "const scan=sourceLines;sourceLines=(text)=>{fixture.scans++;return scan(text)};");
    const prose = "A plain line with no table delimiters.\n".repeat(1000);
    assert.equal(api.parseMarkdownTableMatch(prose), null);
    assert.equal(api.parseMarkdownTableBlock(prose), null);
    assert.equal(api.parseMarkdownTables(prose).length, 0);
    assert.equal(fixture.scans, 0);
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    assert.equal(api.parseMarkdownTableMatch(table)?.table.rows[0][1], "2");
    assert.equal(api.parseMarkdownTableMatch(`\`\`\`\n${table}\n\`\`\``), null);
    assert.equal(api.parseMarkdownTableMatch("\\| a \\| b \\|\n\\| --- \\| --- \\|\n\\| 1 \\| 2 \\|")?.table.rows[0][1], "2");
});

test("disabled export parts do not clone messages that have nothing to remove", async () => {
    const { applyContentToggles } = await load("src/testcordplugins/exporterEnhanced/filters.ts", {}, {});
    const message = { attachments: [], embeds: [], reactions: [], stickers: [], forwarded: null, replyPreview: null, replyMissing: false, poll: null } as unknown as ExMessage;
    const opts = { ...DEFAULT_OPTIONS, includeAttachments: false, includeEmbeds: false, includeReactions: false, includeStickers: false, includeReplies: false, includePolls: false };
    assert.equal(applyContentToggles(message, opts), message);
    const rich = { ...message, attachments: [{ id: "file" }], forwarded: { attachments: [{ id: "forwarded-file" }] }, replyMissing: true, poll: { question: "poll" } } as unknown as ExMessage;
    const changed = applyContentToggles(rich, opts);
    assert.notEqual(changed, rich);
    assert.equal(changed.attachments.length, 0);
    assert.equal(changed.forwarded?.attachments.length, 0);
    assert.equal(changed.replyMissing, false);
    assert.equal(changed.poll, null);
    assert.equal(rich.attachments.length, 1);
});

test("legacy encrypted messages round-trip all 400 techniques without repeated hex parsing", async () => {
    const fixture = { parsed: 0, boxes: 0 };
    const api = await load("src/testcordplugins/encryptedMessage/index.tsx", fixture, {
        "@api/ChatButtons": "export const ChatBarButton=()=>null;",
        "@api/ContextMenu": "export const addContextMenuPatch=()=>{};export const removeContextMenuPatch=()=>{};",
        "@api/HeaderBar": "export const addChannelToolbarButton=()=>{};export const addHeaderBarButton=()=>{};export const ChannelToolbarButton=()=>null;export const HeaderBarButton=()=>null;export const removeChannelToolbarButton=()=>{};export const removeHeaderBarButton=()=>{};",
        "@api/Settings": "export const definePluginSettings=()=>({store:{}});",
        "@utils/constants": "export const TestcordDevs={x2b:{}};",
        "@utils/types": "export default x=>x;export const OptionType={SELECT:0};",
        "@webpack/common": "export const React={};export const Menu={};export const Parser={};export const Toasts={};export const useEffect=()=>{};export const useState=()=>{};"
    }, "const makeBox=makeSBox;makeSBox=(seed)=>{fixture.boxes++;return makeBox(seed)};export { encrypt as encodeForCheck, autoDecrypt as decodeForCheck }; const parseHex=parseInt; globalThis.parseInt=(...args)=>{fixture.parsed++;return parseHex(...args)};");
    const text = "Hello 🔒 café\nsecond line";
    for (let technique = 0; technique < 400; technique++) {
        const cipher = api.encodeForCheck(text, technique);
        const before = fixture.parsed;
        const decoded = api.decodeForCheck(cipher);
        assert.equal(decoded?.text, text);
        assert.equal(decoded?.technique, technique);
        assert.equal(fixture.parsed - before, new TextEncoder().encode(`NC:${text}`).length);
    }
    assert.equal(fixture.boxes, 800, "inverse boxes are built only once per technique");
    const cipher = api.encodeForCheck(text, 399);
    const boxes = fixture.boxes;
    assert.equal(api.decodeForCheck(cipher)?.text, text);
    assert.equal(fixture.boxes, boxes);
    assert.equal(api.decodeForCheck("ordinary text"), null);
    assert.equal(api.decodeForCheck("\u200B\u200C\u200Dz"), null);
    assert.equal(api.decodeForCheck("\u200B\u200C\u200D0"), null);
});
