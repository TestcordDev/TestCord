/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

function source(path: string) {
    return process.env.BATCH_00_BASELINE
        ? execFileSync("git", ["show", `bd50d146f:${path}`], { encoding: "utf8" })
        : readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

for (const idle of [true, false]) {
    test(`BetterRoleContext cancels deferred enable on stop (${idle ? "idle" : "timeout"})`, () => {
        const text = source("src/plugins/betterRoleContext/index.tsx");
        const pending = new Map<number, () => void>();
        let id = 0;
        let writes = 0;
        const schedule = (cb: () => void) => { pending.set(++id, cb); return id; };
        const cancel = (key: number) => { pending.delete(key); };
        const lifecycle = text.slice(text.indexOf("    start() {"), text.indexOf("    contextMenus: {", text.indexOf("    start() {")));
        const code = `let cancelEnable; globalThis.plugin = { ${lifecycle} };`;
        const ctx = vm.runInNewContext(transformSync(code, { loader: "ts" }).code + "\nglobalThis;", {
            window: idle ? { requestIdleCallback: schedule, cancelIdleCallback: cancel } : {},
            setTimeout: schedule, clearTimeout: cancel,
            DeveloperMode: { getSetting: () => false, updateSetting: () => writes++ }
        });
        ctx.plugin.start();
        assert.equal(pending.size, 1);
        ctx.plugin.stop?.();
        assert.equal(pending.size, 0);
        assert.equal(writes, 0);
        ctx.plugin.start();
        const [key, callback] = pending.entries().next().value!;
        pending.delete(key);
        callback();
        assert.equal(writes, 1);
        ctx.plugin.stop?.();
        assert.equal(pending.size, 0);
    });
}

for (const restart of [false, true]) {
    test(`RoundedVCPFP pending failure cannot recreate retries after stop${restart ? " and restart" : ""}`, async () => {
        const text = source("src/testcordplugins/RoundedVcPfp/implementation.tsx");
        const queue = text.slice(text.indexOf("const bannerFetchAttempts"), text.indexOf("// Participant types:"));
        const lifecycle = text.slice(text.indexOf("    start() {"), text.indexOf("    patches: {", text.indexOf("    start() {")) > 0
            ? text.indexOf("    patches: {", text.indexOf("    start() {")) : text.indexOf("    patches: [", text.indexOf("    start() {")));
        const pending = new Map<number, () => void>();
        let id = 0;
        let reject: (error: Error) => void = () => {};
        const profile = new Promise<void>((_resolve, fail) => { reject = fail; });
        const ctx = vm.runInNewContext(transformSync(queue + `\nglobalThis.plugin = { ${lifecycle} };\nglobalThis.state = () => ({ attempts: bannerFetchAttempts.size, timers: bannerRetryTimers.size, running: bannerFetchRunning });`, { loader: "ts" }).code + "\nglobalThis;", {
            fetchUserProfile: () => profile,
            setTimeout: (cb: () => void) => { pending.set(++id, cb); return id; },
            clearTimeout: (key: number) => pending.delete(key),
            window: { addEventListener() {}, removeEventListener() {} },
            onAudioActivityChange() {},
            UserProfileStore: { getUserProfile: () => undefined }, UserStore: { getUser: () => undefined }
        });
        ctx.plugin.start();
        ctx.getProfileBannerUrl("user");
        ctx.plugin.stop();
        if (restart) ctx.plugin.start();
        reject(new Error("offline fixture"));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        assert.equal(ctx.state().attempts, 0);
        assert.equal(ctx.state().timers, 0);
        assert.equal(ctx.state().running, false);
        assert.equal(pending.size, 0);
    });
}

for (const artwork of [null, "https://example.com/art-large"]) {
    test(`SoundCloud resolves each asset once (${artwork ? "artwork" : "fallback"})`, async () => {
        const text = source("src/testcordplugins/soundcloudRichPresence/index.tsx");
        const fn = text.slice(text.indexOf("async function getActivity("), text.indexOf("async function updatePresence("));
        const calls: string[] = [];
        const ctx = vm.runInNewContext(transformSync(fn, { loader: "ts" }).code + "\nglobalThis;", {
            settings: { store: { discordAppId: "app", showSongLink: true, shareProfile: true, useListeningStatus: true } },
            active: true, generation: 1, lastTrackUrl: "", trackStart: 0,
            fetchCurrentTrack: async () => ({ track: { permalink_url: "track", artwork_url: artwork, title: "Title", duration: 100, user: { username: "User", permalink_url: "profile" } }, playedAt: 123 }),
            getAsset: async (_app: string, key: string) => { calls.push(key); return `asset:${key}`; },
            ActivityFlags: { INSTANCE: 1 }, ActivityType: { LISTENING: 2, PLAYING: 0 }
        });
        const activity = await ctx.getActivity(new AbortController().signal, 1);
        assert.equal(calls.filter(key => key === "soundcloud").length, 1);
        assert.equal(calls.length, artwork ? 2 : 1);
        assert.equal(activity.assets.large_image, `asset:${artwork?.replace("-large", "-t500x500") ?? "soundcloud"}`);
        assert.equal(activity.assets.small_image, "asset:soundcloud");
        assert.equal(activity.timestamps.start, 123);
        assert.equal(activity.buttons.length, 2);
    });
}
