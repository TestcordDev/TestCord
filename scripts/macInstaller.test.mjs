/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { extractFile, uncache } from "@electron/asar";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { findMacDiscords, patchMacDiscord } from "./macInstaller.mjs";

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), "testcord mac test "));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const app = join(root, "Discord.app");
    const resources = join(app, "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, "app.asar"), "original Discord");
    const patcher = join(root, "patcher.js");
    writeFileSync(patcher, "");
    return { root, app, resources, patcher };
}

test("discovers Stable and Canary bundles, including patched installs", t => {
    const { root, app } = fixture(t);
    const user = join(root, "user Applications");
    const canary = join(user, "Discord Canary.app");
    mkdirSync(join(canary, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(canary, "Contents", "Resources", "_app.asar"), "original");
    assert.deepEqual(findMacDiscords([root, user]), [
        { branch: "stable", path: app },
        { branch: "canary", path: canary }
    ]);
});

test("reinjection changes the checkout while preserving the original archive", async t => {
    const { root, app, resources, patcher } = fixture(t);
    await patchMacDiscord(app, patcher);
    const other = join(root, "another checkout.js");
    writeFileSync(other, "");
    await patchMacDiscord(app, other);
    uncache(join(resources, "app.asar"));
    assert.equal(extractFile(join(resources, "app.asar"), "index.js").toString(), `require(${JSON.stringify(other)});\n`);
    assert.equal(readFileSync(join(resources, "_app.asar"), "utf8"), "original Discord");
    await patchMacDiscord(app, patcher, true);
    assert.equal(readFileSync(join(resources, "app.asar"), "utf8"), "original Discord");
    assert.equal(existsSync(join(resources, "_app.asar")), false);
});

test("replaces legacy directory hooks and repairs missing hooks", async t => {
    const { app, resources, patcher } = fixture(t);
    const archive = join(resources, "app.asar");
    await patchMacDiscord(app, patcher);
    rmSync(archive);
    mkdirSync(archive);
    writeFileSync(join(archive, "index.js"), "old hook");
    await patchMacDiscord(app, patcher);
    rmSync(archive);
    await patchMacDiscord(app, patcher);
    uncache(archive);
    assert.equal(extractFile(archive, "index.js").toString(), `require(${JSON.stringify(patcher)});\n`);
    await patchMacDiscord(app, patcher, true);
    assert.equal(readFileSync(archive, "utf8"), "original Discord");
});

test("keeps a Discord update as the original instead of a stale backup", async t => {
    const { app, resources, patcher } = fixture(t);
    await patchMacDiscord(app, patcher);
    const updated = Buffer.alloc(1_000_001, 42);
    writeFileSync(join(resources, "app.asar"), updated);
    await patchMacDiscord(app, patcher);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(join(resources, "app.asar")), updated);
});

test("missing builds and backups leave Discord unchanged", async t => {
    const { app, resources, patcher } = fixture(t);
    await assert.rejects(patchMacDiscord(app, `${patcher}.missing`), /not been built/);
    await assert.rejects(patchMacDiscord(app, patcher, true), /backup is missing/);
    assert.equal(readFileSync(join(resources, "app.asar"), "utf8"), "original Discord");
});

test("macOS entry point supports explicit locations without the downloaded CLI", { skip: process.platform !== "darwin" }, t => {
    const { app } = fixture(t);
    const runner = fileURLToPath(new URL("./runInstaller.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [runner, "--", "--install", "--location", `${app}.missing`], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid Discord install/);
    assert.doesNotMatch(result.stdout, /Downloading|Now running Installer/);
    const uninstall = spawnSync(process.execPath, [runner, "--", "--uninstall", "--location", app], { encoding: "utf8" });
    assert.equal(uninstall.status, 1);
    assert.match(uninstall.stderr, /backup is missing/);
});
