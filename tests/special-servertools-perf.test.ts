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

import type { Change, Snapshot } from "../src/testcordplugins/serverDiff/types";

const dir = new URL("../src/testcordplugins/serverDiff/", import.meta.url);
function load(file: string, dependencies: Record<string, unknown>, extra = "", globals: Record<string, unknown> = {}) {
    const module = { exports: {} };
    const source = readFileSync(new URL(file, dir), "utf8");
    const { code } = transformSync(source + extra, { loader: "ts", format: "cjs" });
    runInNewContext(code, {
        module, exports: module.exports, ...globals,
        require(id: string) {
            assert.ok(id in dependencies, `Unexpected import ${id}`);
            return dependencies[id];
        }
    });
    return module.exports;
}
const util = load("util.ts", {
    "@utils/lazy": { proxyLazy: (fn: () => unknown) => fn() },
    "@webpack/common": { PermissionsBits: { VIEW_CHANNEL: 1n, ADMINISTRATOR: 8n } }
});

function snapshot(n: number): Snapshot {
    return {
        guildId: "guild", ts: 1, hash: "",
        guild: {
            name: "Guild", icon: null, banner: null, splash: null, description: null, verification: 0,
            contentFilter: 0, notifications: 0, afkChannelId: null, afkTimeout: 0, systemChannelId: null,
            rulesChannelId: null, updatesChannelId: null, vanity: null, features: [], ownerId: null,
            boostTier: 0, locale: null, nsfwLevel: 0, mfa: 0
        },
        channels: Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, {
            id: `c${i}`, name: `channel${i}`, type: 0, parentId: null, position: i,
            topic: null, nsfw: false, slowmode: 0, bitrate: null, userLimit: null, rtcRegion: null, overwrites: []
        }])),
        roles: Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, {
            id: `r${i}`, name: `role${i}`, color: 0, permissions: "0", position: i,
            hoist: false, mentionable: false, managed: false, icon: null, emoji: null
        }])),
        events: {}, emojis: {}, stickers: {}
    };
}

test("large role and channel reorder keeps output and avoids quadratic indexOf scans", () => {
    let searches = 0;
    const api = load("diff.ts", { "./util": util, "@webpack/common": { UserStore: { getUser: () => undefined } } }, `
const originalIndexOf = Array.prototype.indexOf;
Array.prototype.indexOf = function (...args) { countSearch(); return originalIndexOf.apply(this, args); };
`, { countSearch: () => searches++ }) as { diffSnapshots(a: Snapshot, b: Snapshot): Change[]; };
    const before = snapshot(1500);
    const after = structuredClone(before);
    for (let i = 0; i < 1500; i++) {
        after.roles[`r${i}`].position = 1499 - i;
        after.channels[`c${i}`].position = 1499 - i;
    }
    const changes = api.diffSnapshots(before, after);
    assert.equal(changes.length, 2);
    assert.equal(changes[0].summary, "Role order changed (1500 affected)");
    assert.equal(changes[1].summary, "Channel order changed at top level (1500 affected)");
    for (const change of changes) {
        assert.equal(change.fields.length, 12);
        for (let i = 0; i < 12; i++) {
            assert.equal(change.fields[i].from, `#${1500 - i}`);
            assert.equal(change.fields[i].to, `#${i + 1}`);
        }
        assert.equal(change.revert?.[0].t, change.kind === "role" ? "rolePositions" : "channelPositions");
        assert.equal((change.revert?.[0] as { items: unknown[]; }).items.length, 1500);
    }
    assert.equal(searches, 0, "order comparison must not scan an order array once per entry");
    assert.equal(api.diffSnapshots(before, structuredClone(before)).length, 0);
});

test("engine snapshot cache is dropped on stop and not repopulated afterwards", async () => {
    let reads = 0;
    let pending: ((value: unknown[]) => void) | undefined;
    let delayed = false;
    const flux: string[] = [];
    const engine = load("engine.ts", {
        "@api/DataStore": { get: () => { reads++; return delayed ? new Promise<unknown[]>(resolve => { pending = resolve; }) : Promise.resolve([{ ts: 1 }]); }, set: async () => { }, del: async () => { }, keys: async () => [] },
        "@utils/Logger": { Logger: class { error() {} warn() {} info() {} } },
        "./diff": { diffSnapshots: () => [], sevRank: () => 0 },
        "./notify": { notifyRun() {}, showBanner() { return () => { }; } },
        "./settings": { settings: { store: {} } },
        "./snapshot": { getMemberCount: () => null, takeSnapshot: () => null },
        "./types": {},
        "./util": { rid: () => "id", sleep: () => Promise.resolve(), snowflakeTs: () => 0 },
        "@webpack/common": {
            FluxDispatcher: { subscribe: (e: string) => flux.push(e), unsubscribe() { } },
            GuildStore: { getGuildIds: () => [] }, PermissionsBits: {}, PermissionStore: {}, React: {},
            RestAPI: {}, UserStore: { getCurrentUser: () => undefined }
        }
    }, "", { setTimeout, clearTimeout, setInterval, clearInterval, console }) as {
        start(): void; stop(): void; getSnaps(gid: string): Promise<Snapshot[]>; getMembers(gid: string): Promise<[number, number][]>;
    };
    engine.start();
    await engine.getSnaps("g1");
    await engine.getSnaps("g1");
    assert.equal(reads, 1, "running engine reuses cached snapshots");
    engine.stop();
    await engine.getSnaps("g1");
    assert.equal(reads, 2, "stopped engine must not keep or repopulate snapshots");
    await engine.getSnaps("g1");
    assert.equal(reads, 3, "stopped reads must not repopulate snapshots");
    engine.start();
    await engine.getMembers("g1");
    await engine.getMembers("g1");
    assert.equal(reads, 4, "running engine reuses member history");
    delayed = true;
    const inFlight = engine.getSnaps("g2");
    engine.stop();
    pending?.([{ ts: 2 }]);
    await inFlight;
    delayed = false;
    await engine.getSnaps("g2");
    await engine.getMembers("g1");
    assert.equal(reads, 7, "stopped async reads cannot repopulate caches and member history is dropped");
});

test("destroyBanners cancels pending banner timers and closes once", () => {
    const timers = new Map<number, { fn: () => void; ms: number; }>();
    let next = 0;
    const makeEl = (): any => ({
        className: "", id: "", textContent: "", onclick: null,
        classList: { add() { } }, children: [], appendChild(child: unknown) { this.children.push(child); },
        remove() { }
    });
    const host = makeEl();
    const document = { createElement: makeEl, body: { appendChild() { } }, getElementById: () => host };
    const notify = load("notify.ts", {
        "@webpack/common": { Toasts: {} }, "./settings": { settings: { store: {} } }, "./types": {}, "./util": util
    }, "", {
        document,
        setTimeout: (fn: () => void, ms: number) => { const id = ++next; timers.set(id, { fn, ms }); return id; },
        clearTimeout: (id: number) => { timers.delete(id); },
        AudioContext: class { }
    }) as { showBanner(o: { title: string; lines: string[]; severity: string; }): () => void; destroyBanners(): void; };
    const close = notify.showBanner({ title: "t", lines: [], severity: "info" });
    assert.equal(timers.size, 1);
    close();
    assert.equal(timers.size, 1, "fade timer replaces the dismiss timer");
    close();
    assert.equal(timers.size, 1, "closing again must not schedule a second fade");
    notify.destroyBanners();
    assert.equal(timers.size, 0, "teardown cancels pending banner timers");
});
