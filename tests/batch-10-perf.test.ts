/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const root = new URL("../", import.meta.url);
function source(path: string) {
    return process.env.BATCH_10_BASELINE
        ? execFileSync("git", ["show", `bd50d146f:${path}`], { cwd: root, encoding: "utf8" })
        : readFileSync(new URL(path, root), "utf8");
}

function evaluate(code: string, globals: Record<string, unknown>) {
    return runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, globals);
}

test("petpet releases file object URLs on load and decode failure", async () => {
    const code = source("src/plugins/petpet/index.ts").split("function loadImage(")[1].split("async function resolveImage")[0];
    for (const succeeds of [true, false]) {
        const revoked: string[] = [];
        class File { }
        class Image {
            onload?: () => void;
            onerror?: () => void;
            set src(_url: string) { queueMicrotask(() => succeeds ? this.onload?.() : this.onerror?.()); }
        }
        const loadImage = evaluate("function loadImage(" + code + "\nloadImage;", {
            File, Image, URL: { createObjectURL: () => "blob:petpet", revokeObjectURL: (url: string) => revoked.push(url) }
        });
        if (succeeds) await loadImage(new File());
        else await assert.rejects(loadImage(new File()), /An error occurred while loading/);
        assert.deepEqual(revoked, ["blob:petpet"]);
        revoked.length = 0;
        await loadImage("https://example.invalid/frame.gif").catch(() => { });
        assert.deepEqual(revoked, []);
    }
});

test("Navidrome aborted updates cannot publish or create extra polling loops", async () => {
    const body = source("src/equicordplugins/richPresence/services/navidrome.ts").split("async function updatePresence()")[1].split("export function start")[0];
    for (const rejects of [false, true]) {
        const controller = new AbortController();
        const published: unknown[] = [];
        const timers: unknown[] = [];
        let finish: (value?: unknown) => void = () => { };
        const pending = new Promise((resolve, reject) => { finish = rejects ? reject : resolve; });
        const globals = {
            abortController: controller, updateTimer: undefined, settings: { store: { nd_refreshInterval: 10 } },
            getActivity: () => pending, setActivity: (activity: unknown) => published.push(activity),
            setTimeout: (callback: unknown) => timers.push(callback), logger: { error: () => { } }
        };
        const update = evaluate("let currentTrackId, cachedStartTimestamp, cachedPauseTimestamp, lastMinutesAgo, cachedActivity, cachedSettingsJSON, cachedTrackState; async function updatePresence()" + body + "\nupdatePresence;", globals);
        const updating = update();
        controller.abort();
        globals.abortController = new AbortController();
        finish(rejects ? Error("Failed asset lookup") : null);
        await updating;
        assert.equal(timers.length, 0);
        assert.equal(published.length, 0);
    }
    const timers: unknown[] = [];
    const published: unknown[] = [];
    const update = evaluate("let currentTrackId, cachedStartTimestamp, cachedPauseTimestamp, lastMinutesAgo, cachedActivity, cachedSettingsJSON, cachedTrackState; async function updatePresence()" + body + "\nupdatePresence;", {
        abortController: new AbortController(), updateTimer: undefined, settings: { store: { nd_refreshInterval: 10 } },
        getActivity: async () => ({ name: "Track" }), setActivity: (value: unknown) => published.push(value),
        setTimeout: (callback: unknown) => timers.push(callback)
    });
    await update();
    assert.equal(timers.length, 1);
    assert.equal(published.length, 1);
});

test("Navidrome bounds Last.fm URLs and failure entries without altering resolved art", async () => {
    const body = source("src/equicordplugins/richPresence/services/navidrome.ts").split('    const albumArtMode =')[1].split("    let largeImagePromise")[0];
    const cache = new Map<string, string | null>();
    let requests = 0;
    const resolve = evaluate('async function resolve(track, fails) { const albumArtMode =' + body + '\nreturn resolvedCoverArtUrl; }\nresolve;', {
        settings: { store: { nd_albumArtMode: "lastfm" } }, signal: undefined, nd_lastfmApiKey: "key", lastFmCache: cache,
        fetch: async () => { requests++; return { json: async () => ({ album: { image: [{ "#text": "https://art.invalid/album" }] } }) }; }
    });
    for (let id = 0; id < 300; id++) {
        assert.equal(await resolve({ id: String(id), artist: "Artist", album: "Album" }), "https://art.invalid/album");
    }
    assert.equal(cache.size, 256);
    assert.equal(cache.has("0:key"), false);
    assert.equal(cache.has("299:key"), true);
    await resolve({ id: "299", artist: "Artist", album: "Album" });
    assert.equal(requests, 300);
    const missing = evaluate('async function resolve(track) { const albumArtMode =' + body + '\nreturn resolvedCoverArtUrl; }\nresolve;', {
        settings: { store: { nd_albumArtMode: "lastfm" } }, signal: undefined, nd_lastfmApiKey: "key", lastFmCache: cache,
        fetch: async () => { throw Error("offline"); }
    });
    assert.equal(await missing({ id: "missing", artist: "Artist", album: "Album" }), null);
    assert.equal(cache.size, 256);
    assert.equal(cache.get("missing:key"), null);
});

test("Navidrome shares identical fallback image lookup", async () => {
    const body = source("src/equicordplugins/richPresence/services/navidrome.ts").split("    let largeImagePromise")[1].split("    assets.large_image")[0];
    for (const cover of [null, "https://art.invalid/album"]) {
        const keys: string[] = [];
        const resolve = evaluate("async function resolve() { let largeImagePromise" + body + "\nreturn [largeImage, smallImage]; }\nresolve;", {
            resolvedCoverArtUrl: cover, appId: "app", nd_showSmallImage: true, assets: {},
            getAsset: async (_app: string, key: string) => { keys.push(key); return key; }
        });
        const images = await resolve();
        assert.deepEqual(Array.from(images), [cover ?? "navidrome", "navidrome"]);
        assert.deepEqual(keys, cover ? [cover, "navidrome"] : ["navidrome"]);
    }
});

test("ZIPplus rejects an oversized folder rather than leaving its promise pending", async () => {
    const body = source("src/testcordplugins/ZIPplus/index.tsx").split("async function readDirectoryEntry(")[1].split("async function processFiles")[0];
    const readDirectoryEntry = evaluate("async function readDirectoryEntry(" + body + "\nreadDirectoryEntry;", {
        MAX_ZIP_SOURCE_BYTES: 1, MAX_ZIP_SOURCE_FILES: 10,
        readFileEntry: async () => ({ size: 2, arrayBuffer: async () => new ArrayBuffer(2) }),
        FileSystemDirectoryEntry: class { }, FileSystemFileEntry: class { },
    });
    const root = {
        createReader() {
            let read = false;
            return { readEntries(success: (entries: unknown[]) => void) {
                success(read ? [] : [{ name: "big.bin", isFile: true, isDirectory: false }]);
                read = true;
            } };
        }
    };
    await assert.rejects(readDirectoryEntry(root), /Folder is too large to zip/);
});

test("callTimer avoids repeated scans and quadratic subscription copies", () => {
    const body = source("src/plugins/callTimer/index.tsx").split("PASSIVE_UPDATE_V1(passiveUpdate: PassiveUpdateState) {")[1].split("\n        },")[0];
    const userJoinTimes = new Map<string, { channelId: string; guildId: string; time: number; }>();
    const passiveUpdate = evaluate("function passiveUpdate(passiveUpdate) {" + body + "}\npassiveUpdate;", {
        settings: { store: { watchLargeGuilds: false } }, userJoinTimes,
        addUserJoinTime(userId: string, channelId: string, guildId: string) { userJoinTimes.set(userId, { channelId, guildId, time: 123 }); },
        removeUserJoinTime(userId: string) { userJoinTimes.delete(userId); }
    });
    const states = Array.from({ length: 100 }, (_, i) => ({ userId: String(i), channelId: "c1", guildId: "g1", time: 123 }));
    for (const state of states) userJoinTimes.set(state.userId, state);
    let reads = 0;
    const scanned = new Proxy(states, { get(target, key, receiver) { if (key === "find") reads++; return Reflect.get(target, key, receiver); } });
    passiveUpdate({ guildId: "g1", voiceStates: scanned });
    assert.equal(reads, 0);
    assert.equal(userJoinTimes.size, 100);
    passiveUpdate({ guildId: "g1", voiceStates: states.slice(1) });
    assert.equal(userJoinTimes.has("0"), false);
    assert.equal(userJoinTimes.size, 99);

    const callTimerSource = source("src/plugins/callTimer/index.tsx");
    assert.match(callTimerSource, /const subscriptions = Object\.fromEntries\(guilds\.map\(id => \[id, \{ typing: true \}\]\)\);/);
    assert.doesNotMatch(callTimerSource, /guilds\.reduce\(\(acc, id\) => \(\{ \.\.\.acc/);
});
