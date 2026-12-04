/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { UpdateCheckResult, UpdateOutcome } from "../src/main/updater/common.ts";
import type * as Updater from "../src/utils/updater.ts";
import { loadModule } from "./updaterHarness.ts";

const changes = [{ hash: "bbbbbbb", author: "Testcord", message: "New update" }];
const ok = <T>(value: T) => ({ ok: true, value });

function fixture(isDiscordDesktop = true) {
    const settings = { updaterBranch: "main" };
    const calls: string[] = [];
    const trayStates: boolean[] = [];
    const native = {
        getUpdates: async (_branch: string) => ok<UpdateCheckResult>({ changes, diverged: false }),
        update: async (branch: string) => { calls.push(branch); return ok<UpdateOutcome>("updated"); },
        forceUpdate: async (_branch: string) => ok<UpdateOutcome>("updated"),
        rebuild: async () => { calls.push("build"); return ok(true); },
        getRepo: async () => ok("https://example.invalid/repository")
    };
    const updater = loadModule<typeof Updater>("utils/updater.ts", {
        "@api/Settings": { Settings: settings },
        "./Logger": { Logger: class { error() { } } },
        "./native": { relaunch: () => undefined }
    }, {
        IS_DISCORD_DESKTOP: isDiscordDesktop,
        VencordNative: {
            updater: native,
            ...(isDiscordDesktop ? { tray: { setUpdateState: (available: boolean) => trayStates.push(available) } } : {})
        }
    });
    return { settings, calls, native, updater, trayStates };
}

test("update checks native state even without a previous renderer check", async () => {
    const f = fixture();
    assert.equal(f.updater.isOutdated, false);
    assert.equal(await f.updater.update(), true);
    assert.deepEqual(f.calls, ["main", "build"]);
});

test("failed builds stay retryable even when a legacy native updater reports upToDate", async () => {
    const f = fixture();
    await f.updater.checkForUpdates();
    f.native.rebuild = async () => ok(false);
    await assert.rejects(f.updater.update(), /could not be built/);
    assert.equal(f.updater.isOutdated, true);
    assert.deepEqual(f.trayStates, [true]);
    assert.ok(f.updater.updateError);
    await f.updater.getRepo();
    assert.ok(f.updater.updateError);
    f.native.update = async () => ok("upToDate");
    f.native.rebuild = async () => { f.calls.push("retry build"); return ok(true); };
    assert.equal(await f.updater.update(), true);
    assert.ok(f.calls.includes("retry build"));
    assert.equal(f.updater.isOutdated, false);
    assert.equal(f.updater.updateError, undefined);
});

test("a late check for the previous branch cannot overwrite current branch state", async () => {
    const f = fixture();
    const pending = Promise.withResolvers<ReturnType<typeof ok<UpdateCheckResult>>>();
    f.native.getUpdates = () => pending.promise;
    const check = f.updater.checkForUpdates();
    await Promise.resolve();
    f.settings.updaterBranch = "dev";
    pending.resolve(ok({ changes, diverged: true }));
    assert.equal(await check, true);
    assert.equal(f.updater.isOutdated, false);
    assert.equal(f.updater.isNewer, false);
    assert.equal(f.updater.changes.length, 0);
    assert.deepEqual(f.trayStates, []);
});

test("transport failures surface and successful retries clear them", async () => {
    const f = fixture();
    f.native.getUpdates = async () => { throw new Error("IPC disconnected"); };
    await assert.rejects(f.updater.checkForUpdates(), /IPC disconnected/);
    assert.ok(f.updater.updateError instanceof Error);
    f.native.getUpdates = async () => ok({ changes: [], diverged: false });
    assert.equal(await f.updater.checkForUpdates(), false);
    assert.equal(f.updater.updateError, undefined);
});

test("declined updates do not rebuild or report success", async () => {
    const f = fixture();
    f.native.update = async () => ok("diverged");
    assert.equal(await f.updater.update(), false);
    assert.equal(f.updater.hasDiverged(), true);
    assert.deepEqual(f.calls, []);
});

test("a current-version check clears the tray update indicator", async () => {
    const f = fixture();
    await f.updater.checkForUpdates();
    f.native.getUpdates = async () => ok({ changes: [], diverged: false });
    assert.equal(await f.updater.checkForUpdates(), false);
    assert.deepEqual(f.trayStates, [true, false]);
});

test("successful updates clear the tray indicator without restarting", async () => {
    for (const action of ["update", "forceUpdate"] as const) {
        const f = fixture();
        await f.updater.checkForUpdates();
        assert.equal(await f.updater[action](), true);
        assert.equal(f.updater.isOutdated, false);
        assert.deepEqual(f.trayStates, [true, false]);
    }
});

test("an up-to-date native response also clears the indicator", async () => {
    const f = fixture();
    await f.updater.checkForUpdates();
    f.native.update = async () => ok("upToDate");
    assert.equal(await f.updater.update(), true);
    assert.deepEqual(f.trayStates, [true, false]);
});

test("failed builds leave the update indicator available", async () => {
    const f = fixture();
    await f.updater.checkForUpdates();
    f.native.rebuild = async () => ok(false);
    await assert.rejects(f.updater.update(), /could not be built/);
    assert.equal(f.updater.isOutdated, true);
    assert.deepEqual(f.trayStates, [true]);
});

test("a late check for another branch does not overwrite the indicator", async () => {
    const f = fixture();
    const pending = Promise.withResolvers<ReturnType<typeof ok<UpdateCheckResult>>>();
    f.native.getUpdates = () => pending.promise;
    const check = f.updater.checkForUpdates();
    f.settings.updaterBranch = "dev";
    pending.resolve(ok({ changes, diverged: true }));
    assert.equal(await check, true);
    assert.equal(f.updater.isOutdated, false);
    assert.deepEqual(f.trayStates, []);
});

test("updating a different branch does not clear the selected branch indicator", async () => {
    const f = fixture();
    await f.updater.checkForUpdates();
    await f.updater.update("dev");
    assert.equal(f.updater.isOutdated, true);
    assert.deepEqual(f.trayStates, [true]);
});

test("non-Discord clients do not access the Discord tray API", async () => {
    const f = fixture(false);
    await f.updater.checkForUpdates();
    assert.equal(await f.updater.update(), true);
    assert.deepEqual(f.trayStates, []);
});
