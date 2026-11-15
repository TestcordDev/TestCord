/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";

const root = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), "utf8");

test("timestamp conversion is copy-on-write", () => {
    const module = { exports: {} as Record<string, unknown> };
    const sandbox = {
        module,
        exports: module.exports,
        console,
        require(id: string) {
            if (id === "@utils/cacheLimits") return { CACHED_MESSAGES_MAX: 100 };
            if (id === "@webpack") {
                return {
                    findLazy: () => function () { },
                    findByCodeLazy: () => (_channel: string, _message: string, embed: unknown) => ({ ...embed as object, sanitized: true })
                };
            }
            if (id === "@webpack/common") return { moment: (value: unknown) => value, UserStore: { getUser: () => undefined } };
            if (id === "./types") return {};
            if (id === "./utils") return { withValidEmbedTimestamps: (value: unknown) => value };
            throw new Error(`Unexpected require: ${id}`);
        }
    };
    const compiled = esbuild.transformSync(source("src/testcordplugins/messageLoggerTestcord/render.ts"), {
        loader: "ts", format: "cjs", target: "es2022"
    }).code;
    vm.runInNewContext(compiled, sandbox);
    const mapTimestamp = module.exports.mapTimestamp as (value: any) => any;
    const original = {
        id: "1",
        channel_id: "c",
        timestamp: "2026-01-01T00:00:00.000Z",
        editedTimestamp: "2026-01-02T00:00:00.000Z",
        embeds: [{ title: "test" }]
    };
    const mapped = mapTimestamp(original);
    assert.notEqual(mapped, original);
    assert.notEqual(mapped.embeds, original.embeds);
    assert.equal(mapped.embeds[0].sanitized, true);
    assert.equal(original.embeds[0].sanitized, undefined);
    assert.equal(original.timestamp, "2026-01-01T00:00:00.000Z");
    assert.equal(original.editedTimestamp, "2026-01-02T00:00:00.000Z");
    assert.equal(Object.prototype.toString.call(mapped.timestamp), "[object Date]");
    assert.equal(Object.prototype.toString.call(mapped.editedTimestamp), "[object Date]");
});

test("raid retries average observed delays without dropping channels", async () => {
    const file = source("src/testcordplugins/testcordosinttoolkit/index.tsx");
    const start = file.indexOf("async function raidLoop");
    const end = file.indexOf("async function resumeRaid", start);
    assert.ok(start >= 0 && end > start);
    const compiled = esbuild.transformSync(file.slice(start, end), { loader: "ts", format: "cjs", target: "es2022" }).code;
    const attempts: string[] = [];
    const waits: number[] = [];
    const deleted: string[] = [];
    const harness = {
        raiding: true,
        settings: { store: { persistentRaid: false } },
        DataStore: {
            set: async () => { throw new Error("persistent state must stay off"); },
            del: async (key: string) => { deleted.push(key); }
        },
        sendRaidContent: async (channelId: string) => {
            attempts.push(channelId);
            if (attempts.length <= 2) throw { status: 403 };
            if (attempts.length === 3) throw { status: 429, body: { retry_after: 2 } };
            if (attempts.length === 4) throw { status: 429, body: { retry_after: 4 } };
            harness.raiding = false;
        },
        logger: { error() { } },
        sleep: async (ms: number) => { waits.push(ms); },
        RAID_STATE_KEY: "raid-test"
    };
    vm.runInNewContext(`${compiled}\nraidLoop(["dead"], "x");`, harness);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts.length, 5);
    assert.ok(attempts.every(channel => channel === "dead"));
    assert.deepEqual(waits, [1000, 1000, 1333, 2000]);
    assert.ok(waits.every(ms => ms <= 2000));
    assert.equal(harness.raiding, false);
    assert.deepEqual(deleted, []);
    assert.ok(file.includes('FluxDispatcher.subscribe("CONNECTION_OPEN", resumeRaid)'));
    assert.ok(file.includes('FluxDispatcher.unsubscribe("CONNECTION_OPEN", resumeRaid)'));
    const persistent = file.match(/persistentRaid:\s*\{[\s\S]*?default:\s*(true|false)/);
    assert.equal(persistent?.[1], "true");
});
