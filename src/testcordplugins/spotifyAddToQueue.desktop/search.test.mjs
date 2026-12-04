/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import ts from "typescript";

const id = "4uLU6hMCjMI75M1A2tKUQC";
const url = `https://open.spotify.com/track/${id}`;
const track = { id, name: "A track", artists: [{ name: "An artist" }], external_urls: { spotify: "https://untrusted.invalid" } };
let socket = { accountId: "account", accessToken: "fixture-token" };
let response = { tracks: { items: [track] } };
let rejectSearch = false;
let resolveSearch;
let resolveSend;
let failSend = false;
const calls = { searches: [], sends: [], bot: [], toasts: [], posts: [], modals: [], closes: [], listeners: [] };
const jsx = (type, props) => ({ type, props });
const common = {
    showToast: (...args) => calls.toasts.push(args),
    Toasts: { Type: { MESSAGE: "message", SUCCESS: "success", FAILURE: "failure" } },
    Modal: "Modal", MaskedLink: "MaskedLink",
    closeModal: key => calls.closes.push(key),
    openModal(render, options, contextKey) {
        calls.modals.push({ render, options, contextKey });
        return `modal-${calls.modals.length}`;
    },
    useState: initial => [initial, () => {}],
    useRef: initial => ({ current: initial })
};
const api = {
    async get(accountId, accessToken, request) {
        calls.searches.push({ accountId, accessToken, request });
        if (rejectSearch) throw new Error("private server error");
        if (resolveSearch === null) await new Promise(resolve => { resolveSearch = resolve; });
        return { body: response };
    },
    async post(...args) { calls.posts.push(args); }
};
const stubs = {
    "@api/Commands": {
        ApplicationCommandInputType: { BUILT_IN: 0 },
        ApplicationCommandOptionType: { STRING: 3 },
        findOption: (args, name, fallback) => args.find(arg => arg.name === name)?.value ?? fallback,
        sendBotMessage: (...args) => calls.bot.push(args)
    },
    "@api/Settings": { definePluginSettings: def => ({ plain: Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default])) }) },
    "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: { NUMBER: 1, BOOLEAN: 2 } },
    "@utils/constants": { TestcordDevs: { x2b: {} } },
    "@webpack": { findByPropsLazy: prop => prop === "getActiveSocketAndDevice" ? { getActiveSocketAndDevice: () => ({ socket }) } : api },
    "@webpack/common": common,
    "@components/Button": { Button: "Button" },
    "@components/Text": { Text: "Text" },
    "@utils/misc": { isObject: value => typeof value === "object" && value !== null && !Array.isArray(value) },
    "@utils/discord": { async sendMessage(...args) {
        calls.sends.push(args);
        if (failSend) throw new Error("send failed");
        if (resolveSend === null) await new Promise(resolve => { resolveSend = resolve; });
        return { body: { id: "sent-message" } };
    } },
    "react/jsx-runtime": { jsx, jsxs: jsx }
};
function load(file) {
    const module = { exports: {} };
    const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
    }).outputText;
    vm.runInNewContext(source, {
        module, exports: module.exports,
        require: name => {
            if (name === "./search") return search;
            assert.ok(name in stubs, `Unexpected import: ${name}`);
            return stubs[name];
        },
        window: {
            addEventListener: (...args) => calls.listeners.push(["add", ...args]),
            removeEventListener: (...args) => calls.listeners.push(["remove", ...args])
        },
        Date
    });
    return module.exports;
}
const search = load("./search.tsx");
const plugin = load("./index.ts").default;
const command = plugin.commands[0];
const execute = query => command.execute([{ name: "query", value: query }], { channel: { id: "original-channel" } });
const tick = () => new Promise(resolve => setImmediate(resolve));

assert.equal(plugin.name, "SpotifyAddToQueue");
assert.equal(command.name, "spotify");
assert.equal(command.inputType, 0);
assert.equal(command.options[0].required, true);
assert.equal(plugin.dependencies[0], "CommandsAPI");
assert.equal(search.parseTracks({ tracks: { items: [] } }).length, 0);
for (const malformed of [null, {}, { tracks: null }, { tracks: { items: {} } }])
    assert.throws(() => search.parseTracks(malformed), /Invalid Spotify search response/);
const parsed = search.parseTracks({ tracks: { items: [null, { id: "../bad", name: "bad" }, track, track, { id, name: 1 }] } });
assert.equal(parsed.length, 1);
assert.equal(parsed[0].url, url);
assert.equal(parsed[0].artists, "An artist");
assert.equal(search.parseTracks({ tracks: { items: Array.from({ length: 8 }, (_, i) => ({ id: `${i}`.padStart(22, "0"), name: "Track" })) } }).length, 5);

await execute(" ");
assert.equal(calls.searches.length, 0);
socket = null;
await execute("a song");
assert.match(calls.bot.at(-1)[1].content, /Connect Spotify/);
socket = { accountId: "account", accessToken: "fixture-token" };
await execute(`  ${"a".repeat(250)}  `);
assert.equal(calls.searches[0].request.url, "https://api.spotify.com/v1/search");
assert.equal(calls.searches[0].request.query.q.length, 200);
assert.equal(calls.searches[0].request.query.type, "track");
assert.equal(calls.searches[0].request.query.limit, 5);
assert.equal(calls.sends.length, 0);
assert.equal(calls.modals.length, 1);
let closed = 0;
const modal = calls.modals[0];
const picker = modal.render({ transitionState: 1, onClose: () => closed++ });
const tree = picker.type(picker.props);
const sendButton = tree.props.children[0].props.children[1];
resolveSend = null;
sendButton.props.onClick();
sendButton.props.onClick();
assert.equal(calls.sends.length, 1);
assert.equal(calls.sends[0][0], "original-channel");
assert.equal(calls.sends[0][1].content, url);
assert.equal(closed, 0);
resolveSend();
await tick();
assert.equal(closed, 1);

const retryPicker = modal.render({ transitionState: 1, onClose: () => closed++ });
const retryButton = retryPicker.type(retryPicker.props).props.children[0].props.children[1];
failSend = true;
retryButton.props.onClick();
await tick();
assert.match(calls.toasts.at(-1)[0], /Couldn't send/);
assert.equal(closed, 1);
failSend = false;
retryButton.props.onClick();
await tick();
assert.equal(closed, 2);

response = { tracks: { items: [] } };
await execute("nothing");
assert.match(calls.bot.at(-1)[1].content, /No Spotify tracks/);
rejectSearch = true;
await execute("error");
assert.match(calls.bot.at(-1)[1].content, /Spotify search failed/);
assert.ok(!calls.bot.at(-1)[1].content.includes("private server error"));
rejectSearch = false;
response = { tracks: { items: [track] } };
resolveSearch = null;
const pending = execute("pending");
await execute("duplicate");
assert.match(calls.toasts.at(-1)[0], /already running/);
plugin.stop();
const modalCount = calls.modals.length;
resolveSearch();
await pending;
assert.equal(calls.modals.length, modalCount);
assert.equal(calls.closes[0], "modal-1");
const stoppedPicker = modal.render({ transitionState: 1, onClose: () => closed++ });
const sentCount = calls.sends.length;
stoppedPicker.type(stoppedPicker.props).props.children[0].props.children[1].props.onClick();
await tick();
assert.equal(calls.sends.length, sentCount);

plugin.start();
const onMessage = calls.listeners.at(-1)[2];
onMessage({ origin: "https://evil.invalid", data: `vc-spotifyaddtoqueue__${id}` });
onMessage({ origin: "https://open.spotify.com", data: "vc-spotifyaddtoqueue__../bad" });
assert.equal(calls.posts.length, 0);
onMessage({ origin: "https://open.spotify.com", data: `vc-spotifyaddtoqueue__${id}` });
await tick();
assert.equal(calls.posts.length, 1);
assert.equal(calls.posts[0][2].query.uri, `spotify:track:${id}`);
plugin.stop();
assert.equal(calls.listeners.at(-1)[0], "remove");
assert.equal(calls.listeners.at(-1)[2], onMessage);
console.log("SpotifyAddToQueue assertions passed: search, validation, selection, send/retry, lifecycle, embed queue.");
