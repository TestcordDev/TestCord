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
import ts from "typescript";

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

function patch(path: string, source: string) {
    const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
    const exported = file.statements.find(ts.isExportAssignment)?.expression;
    assert.ok(exported && ts.isCallExpression(exported));
    const [definition] = exported.arguments;
    assert.ok(ts.isObjectLiteralExpression(definition));
    const prop = definition.properties.find(p => p.name?.getText(file) === "patches");
    assert.ok(prop && ts.isPropertyAssignment(prop));
    const patches: Patch[] = runInNewContext(`(${prop.initializer.getText(file)})`);
    const candidates = patches.filter(({ find }) => {
        const match = canonicalizeMatch(find);
        return typeof match === "string" ? source.includes(match) : match.test(source);
    });
    assert.equal(candidates.length, 1, "Expected one patch to target the fixture");
    for (const { match, replace } of [candidates[0].replacement].flat()) {
        const re = canonicalizeMatch(match);
        assert.ok(typeof re !== "string" && typeof replace === "string");
        assert.equal([...source.matchAll(new RegExp(re.source, "g"))].length, 1, String(match));
        const next = source.replace(re, canonicalizeReplace(replace, "plugin"));
        assert.notEqual(next, source);
        source = next;
    }
    return source;
}

test("everytwo recognizes the exact mention without affecting native mentions", () => {
    const source = 'let mention={match(e){return /^<@!?(\\d+)>|^(@(?:everyone|here))/.exec(e)},parse:e=>({everyoneOrHere:e[2]})};';
    const matches = runInNewContext(`${patch("testcordplugins/everytwo/index.tsx", source)}mention.match`);
    assert.equal(matches("@everytwo!")?.[2], "@everytwo");
    assert.equal(matches("@everytwosome"), null);
    assert.equal(matches("@everyone")?.[2], "@everyone");
    assert.equal(matches("@here")?.[2], "@here");
    assert.equal(matches("<@123>")?.[1], "123");
});

test("BetterAudioPlayer retains the video render argument and inserts the visualizer next to audio", () => {
    const source = 'class Player{other(){}renderPlayIcon(){}render(t){return [this.props.type==="AUDIO"?this.renderAudio():this.renderVideo(t),"controls"]}}';
    const player = runInNewContext(`${patch("equicordplugins/betterAudioPlayer.desktop/index.tsx", source)};new Player`, {
        plugin: { renderVisualizer: ({ props }: { props: { type: string; }; }) => props.type === "AUDIO" ? "visualizer" : null }
    });
    player.renderAudio = () => "audio";
    player.renderVideo = (t: boolean) => t;
    player.props = { type: "AUDIO" };
    assert.deepEqual(Array.from(player.render(false)), ["audio", "visualizer", "controls"]);
    player.props = { type: "VIDEO" };
    assert.deepEqual(Array.from(player.render(true)), [true, null, "controls"]);
});

test("VoiceMessagesInBackground wraps playing, not mute, drag or measurement state", () => {
    const source = 'function(e){let{playbackCacheKey:k}=e,u=23,j=r.useMemo(()=>store.getPlaybackPosition(k)),[p,P]=r.useState(j>0),[i,I]=r.useState(j),[d,D]=r.useState(u),[m,M]=r.useState(!1),[w,W]=r.useState(!1),[g,G]=r.useState(!1);let[hasPlayed,H]=r.useState(!1),[preload,R]=r.useState("none");return [m,w,g,hasPlayed,preload]}';
    const args = { src: "voice.ogg", playbackCacheKey: "cached" };
    const setters = Array.from({ length: 8 }, () => () => {});
    let slot = 0;
    let calls = 0;
    const render = runInNewContext(`(${patch("equicordplugins/voiceMessagesInBackground/index.tsx", source)})`, {
        store: { getPlaybackPosition: () => 14 },
        r: { useMemo: (fn: () => unknown) => fn(), useState: (value: unknown) => [value, setters[slot++]] },
        plugin: {
            useBackgroundPlayback([playing, setPlaying]: [boolean, unknown], position: number, src: string, key: string, seek: unknown) {
                calls++;
                assert.equal(playing, false);
                assert.equal(setPlaying, setters[4]);
                assert.equal(seek, setters[1]);
                assert.deepEqual([position, src, key], [14, args.src, args.playbackCacheKey]);
                return [true, setPlaying];
            }
        }
    });
    assert.deepEqual(Array.from(render(args)), [false, true, false, false, "none"]);
    assert.equal(calls, 1);
});

test("DeadMembers wraps the username after other plugins extend it", () => {
    const name = `rename(arguments[0])??([renderAvatar(arguments[0]),"${"username".repeat(40)}"])`;
    assert.ok(name.length > 300);
    const source = `function(e){return {onContextMenu:c,children:${name},"data-text":"unchanged",draggable:!0,"data-username-has-gradient":!0}}`;
    const props = { message: {} };
    const render = runInNewContext(`(${patch("testcordplugins/DeadMembers/index.tsx", source)})`, {
        c: () => {}, rename: () => null, renderAvatar: () => "avatar",
        plugin: { wrapMessageAuthor: (p: unknown, text: unknown) => ({ p, text }) }
    });
    const result = render(props);
    assert.equal(result.children.p, props);
    assert.deepEqual(Array.from(result.children.text), ["avatar", "username".repeat(40)]);
    assert.equal(result["data-text"], "unchanged");
    assert.equal(result.draggable, true);
    assert.equal(result["data-username-has-gradient"], true);
});

test("InviteDefaults sets the modal's initial fields without replacing user actions", () => {
    const source = 'const config={analyticsLocation:events.GUILD_CREATE_INVITE_SUGGESTION,defaultMaxAge:a};function init(e,g,t,x,i){let values={query:"",maxAgeOptions:[],maxAge:e??g??t,savedMaxAge:a,maxUses:null!=x&&0!==x?x:t.value,temporary:i??!1,networkError:void 0};return {values,setAge:age=>values.maxAge=age}}';
    const init = runInNewContext(`${patch("testcordplugins/inviteDefaults/index.tsx", source)};init`, {
        events: {}, a: 604800, plugin: { settings: { store: { inviteDuration: 0, maxUses: 10, temporaryMembership: true } } }
    });
    const { values, setAge } = init(3600, 60, { value: 0 }, 5, false);
    assert.deepEqual([values.maxAge, values.savedMaxAge, values.maxUses, values.temporary], [0, 604800, 10, true]);
    setAge(1800);
    assert.equal(values.maxAge, 1800);
});

function load(path: string, mocks: Record<string, unknown>, globals: Record<string, unknown> = {}) {
    const module = { exports: {} as Record<string, unknown> };
    runInNewContext(transformSync(read(path), { loader: "tsx", format: "cjs" }).code, {
        ...globals, module, exports: module.exports,
        require(id: string) {
            assert.ok(id in mocks, `Unmocked import: ${id}`);
            return mocks[id];
        }
    });
    return module.exports;
}

function rememberYou(get: () => Promise<unknown>) {
    const entries: Array<{ key: string; }> = [];
    const errors: unknown[][] = [];
    const writes: unknown[] = [];
    const listeners = new Set();
    const jobs = new Set<() => Promise<void>>();
    const { Data } = load("equicordplugins/iRememberYou/components/data.tsx", {
        "@api/index": { DataStore: { get, set: async (_key: string, value: unknown) => writes.push(value) } },
        "@webpack/common": { GuildStore: { getGuilds: () => ({}) }, UserStore: { getCurrentUser: () => undefined } }
    }, { setInterval: (fn: () => Promise<void>) => (jobs.add(fn), fn) });
    const { default: plugin } = load("equicordplugins/iRememberYou/index.tsx", {
        "./styles.css": {}, "./components/data": { Data }, "./components/ui": () => null,
        "@api/PluginHealth": { PluginHealth: { recordRuntimeError: (...args: unknown[]) => errors.push(args) } },
        "@api/MessageEvents": {
            addMessagePreSendListener: (fn: unknown) => (listeners.add(fn), fn),
            removeMessagePreSendListener: (fn: unknown) => listeners.delete(fn)
        },
        "@components/Icons": {}, "@plugins/_core/settings": { customEntries: entries },
        "@utils/constants": { EquicordDevs: {} }, "@utils/types": (p: unknown) => p,
        "@utils/misc": { removeFromArray: (a: typeof entries, fn: (x: typeof entries[number]) => boolean) => {
            const index = a.findIndex(fn);
            if (index !== -1) a.splice(index, 1);
        } }
    }, { clearInterval: (fn: () => Promise<void>) => jobs.delete(fn) });
    return { plugin: plugin as { start(): Promise<void>; stop(): void; }, entries, errors, writes, listeners, jobs };
}

test("IRememberYou reports an unreadable store without registering or writing over it", async () => {
    const error = new DOMException("Failed to read large IndexedDB value", "UnknownError");
    const h = rememberYou(() => Promise.reject(error));
    await assert.doesNotReject(h.plugin.start());
    assert.deepEqual(h.errors, [["IRememberYou", "load collection", error]]);
    h.plugin.stop();
    assert.deepEqual([h.entries.length, h.listeners.size, h.jobs.size, h.writes.length], [0, 0, 0, 0]);
});

test("IRememberYou saves a loaded collection and cancels startup after stop", async () => {
    const collection = { sample: { users: {} } };
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const h = rememberYou(() => promise);
    const pending = h.plugin.start();
    h.plugin.stop();
    resolve(collection);
    await pending;
    assert.deepEqual([h.entries.length, h.listeners.size, h.jobs.size], [0, 0, 0]);
    await h.plugin.start();
    assert.deepEqual([h.entries.length, h.listeners.size, h.jobs.size], [1, 1, 1]);
    await [...h.jobs][0]();
    assert.equal(h.writes[0], collection);
    h.plugin.stop();
    assert.deepEqual([h.entries.length, h.listeners.size, h.jobs.size], [0, 0, 0]);
});
