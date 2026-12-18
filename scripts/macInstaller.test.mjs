/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createPackageFromStreams, extractFile, uncache } from "@electron/asar";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { findMacDiscords, patchMacDiscord } from "./macInstaller.mjs";

async function writeArchive(path, main, extra = "", entry = "index.js") {
    const normalizedEntry = entry.replace(/^\.\//, "");
    const prefix = normalizedEntry.includes("/") ? `${normalizedEntry.slice(0, normalizedEntry.lastIndexOf("/"))}/` : "";
    await createPackageFromStreams(path, [
        ["package.json", JSON.stringify({ name: "discord", main: entry })],
        [normalizedEntry, main],
        ["extra.txt", extra],
        [`${prefix}splash/index.html`, "splash"]
    ].map(([name, content]) => ({
        path: name,
        type: "file",
        unpacked: false,
        stat: { size: Buffer.byteLength(content), mode: 0o644 },
        streamGenerator: () => Readable.from([content])
    })));
    uncache(path);
}

const discordMain = "require('discord_desktop_core'); require('./build_info.json');";

async function fixture(t) {
    const root = mkdtempSync(join(process.env.OPENCODE_TEST_TMPDIR || tmpdir(), "testcord mac test "));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const app = join(root, "Discord.app");
    const resources = join(app, "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    await writeArchive(join(resources, "app.asar"), discordMain);
    const original = readFileSync(join(resources, "app.asar"));
    const patcher = join(root, "dist", "desktop", "patcher.js");
    mkdirSync(join(root, "dist", "desktop"), { recursive: true });
    writeFileSync(patcher, "");
    return { root, app, resources, patcher, original };
}

test("discovers Stable and Canary bundles, including patched installs", async t => {
    const { root, app } = await fixture(t);
    const user = join(root, "user Applications");
    const canary = join(user, "Discord Canary.app");
    mkdirSync(join(canary, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(canary, "Contents", "Resources", "_app.asar"), "original");
    assert.deepEqual(findMacDiscords([root, user]), [
        { branch: "stable", path: app },
        { branch: "canary", path: canary }
    ]);
});

test("discovers nested, renamed, no-space, and extra-path Discord bundles while ignoring other Electron apps", async t => {
    const { root, app } = await fixture(t);
    const apps = join(root, "Apps");
    const nestedCanary = join(apps, "Chat", "DiscordCanary.app");
    mkdirSync(join(nestedCanary, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(nestedCanary, "Contents", "Resources", "app.asar"), "discord");

    const renamedPtb = join(apps, "My Custom Client.app");
    mkdirSync(join(renamedPtb, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(renamedPtb, "Contents", "Resources", "app.asar"), "discord");
    writeFileSync(join(renamedPtb, "Contents", "Info.plist"), "<plist><dict><key>CFBundleIdentifier</key><string>com.hnc.DiscordPTB</string></dict></plist>");

    const otherElectron = join(apps, "Visual Studio Code.app");
    mkdirSync(join(otherElectron, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(otherElectron, "Contents", "Resources", "app.asar"), "vscode");
    writeFileSync(join(otherElectron, "Contents", "Info.plist"), "<plist><dict><key>CFBundleIdentifier</key><string>com.microsoft.VSCode</string></dict></plist>");

    const externalDev = join(root, "Elsewhere", "Discord Development.app");
    mkdirSync(join(externalDev, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(externalDev, "Contents", "Resources", "app.asar"), "discord");

    assert.deepEqual(findMacDiscords([apps], { extraPaths: [app, externalDev, nestedCanary] }), [
        { branch: "stable", path: app },
        { branch: "canary", path: nestedCanary },
        { branch: "ptb", path: renamedPtb },
        { branch: "dev", path: externalDev }
    ]);
});

test("discovers the newest usable Application Support app-<version> bundle ahead of Applications", async t => {
    const { root, app } = await fixture(t);
    const appSupport = join(root, "Application Support");
    const older = join(appSupport, "discord", "app-0.0.99", "Discord.app");
    const newer = join(appSupport, "discord", "app-0.0.382", "Discord.app");
    const emptyNewest = join(appSupport, "discord", "app-0.0.400", "Discord.app");
    mkdirSync(join(older, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(older, "Contents", "Resources", "app.asar"), "old");
    mkdirSync(join(newer, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(newer, "Contents", "Resources", "app.asar"), "new");
    mkdirSync(join(emptyNewest, "Contents", "Resources"), { recursive: true });

    const canaryUpdated = join(appSupport, "discordcanary", "app-0.0.1000", "Discord Canary.app");
    mkdirSync(join(canaryUpdated, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(canaryUpdated, "Contents", "Resources", "_app.asar"), "canary");

    assert.deepEqual(findMacDiscords([root], appSupport), [
        { branch: "stable", path: newer },
        { branch: "stable", path: app },
        { branch: "canary", path: canaryUpdated }
    ]);
});

test("reinjection changes the checkout while preserving the original archive", async t => {
    const { root, app, resources, patcher, original } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const other = join(root, "another checkout", "dist", "desktop", "patcher.js");
    mkdirSync(join(root, "another checkout", "dist", "desktop"), { recursive: true });
    writeFileSync(other, "");
    await patchMacDiscord(app, other);
    uncache(join(resources, "app.asar"));
    assert.equal(extractFile(join(resources, "app.asar"), "index.js").toString(), `require(${JSON.stringify(other)});\n`);
    assert.deepEqual(readFileSync(join(resources, "_app.asar")), original);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(join(resources, "app.asar")), original);
    assert.equal(existsSync(join(resources, "_app.asar")), false);
});

test("recognizes a Discord bootstrap in a nested directory", async t => {
    const { app, resources, patcher } = await fixture(t);
    const archive = join(resources, "app.asar");
    await writeArchive(archive, "require('./Constants').NEW_UPDATE_ENDPOINT;", "", "./app_bootstrap/index.js");
    const original = readFileSync(archive);
    await patchMacDiscord(app, patcher);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), original);
});

test("replaces legacy directory hooks and repairs missing hooks", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    const archive = join(resources, "app.asar");
    await patchMacDiscord(app, patcher);
    rmSync(archive);
    mkdirSync(archive);
    writeFileSync(join(archive, "package.json"), JSON.stringify({ name: "discord", main: "index.js" }));
    writeFileSync(join(archive, "index.js"), "require('/testcord/dist/desktop/patcher.js');");
    await patchMacDiscord(app, patcher);
    rmSync(archive);
    await patchMacDiscord(app, patcher);
    uncache(archive);
    assert.equal(extractFile(archive, "index.js").toString(), `require(${JSON.stringify(patcher)});\n`);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), original);
});

test("reinjection after a Discord update replaces the stale backup with the updated archive", async t => {
    const { app, resources, patcher } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    const backup = join(resources, "_app.asar");
    await writeArchive(archive, `${discordMain} // updated`);
    const updated = readFileSync(archive);
    await patchMacDiscord(app, patcher);
    uncache(archive);
    assert.equal(extractFile(archive, "index.js").toString(), `require(${JSON.stringify(patcher)});\n`);
    assert.deepEqual(readFileSync(backup), updated);
    assert.equal(existsSync(join(resources, "_app.asar.testcord-old")), false);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), updated);
    assert.equal(existsSync(backup), false);
});

test("uninstall after a Discord update keeps the updated archive and removes the stale backup", async t => {
    const { app, resources, patcher } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    const backup = join(resources, "_app.asar");
    await writeArchive(archive, `${discordMain} // updated`);
    const updated = readFileSync(archive);
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), updated);
    assert.equal(existsSync(backup), false);
});

test("a missing backup never turns a hook into the original archive", async t => {
    const { app, resources, patcher } = await fixture(t);
    await patchMacDiscord(app, patcher);
    rmSync(join(resources, "_app.asar"));
    const archive = join(resources, "app.asar");
    const hook = readFileSync(archive);
    await assert.rejects(patchMacDiscord(app, patcher), /backup is missing/);
    assert.deepEqual(readFileSync(archive), hook);
    assert.equal(existsSync(join(resources, "_app.asar")), false);
});

test("large unknown archives are never substituted for the backup", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    await writeArchive(archive, "require('/other/mod.js');", "x".repeat(1_000_001));
    const unknown = readFileSync(archive);
    await assert.rejects(patchMacDiscord(app, patcher), /unrecognized/);
    await assert.rejects(patchMacDiscord(app, patcher, true), /unrecognized/);
    assert.deepEqual(readFileSync(archive), unknown);
    assert.deepEqual(readFileSync(join(resources, "_app.asar")), original);
});

test("standalone installer hooks pointing to desktop/mod asars can be replaced and uninstalled", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    for (const target of [
        "/Users/test/Library/Application Support/TestCord/desktop.asar",
        "/Users/test/Library/Application Support/Equicord/equicord.asar",
        "/Users/test/Library/Application Support/Vencord/patcher.js"
    ]) {
        await writeArchive(archive, `require(${JSON.stringify(target)});\n`);
        await patchMacDiscord(app, patcher);
        uncache(archive);
        assert.equal(extractFile(archive, "index.js").toString(), `require(${JSON.stringify(patcher)});\n`);
        assert.deepEqual(readFileSync(join(resources, "_app.asar")), original);
    }
    await writeArchive(archive, "require('/Users/test/Library/Application Support/TestCord/testcord.asar');\n");
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), original);
    assert.equal(existsSync(join(resources, "_app.asar")), false);
});

test("invalid backups are left untouched", async t => {
    const { app, resources, patcher } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    const backup = join(resources, "_app.asar");
    writeFileSync(backup, "invalid backup");
    const hook = readFileSync(archive);
    await assert.rejects(patchMacDiscord(app, patcher), /backup is invalid/);
    await assert.rejects(patchMacDiscord(app, patcher, true), /backup is invalid/);
    assert.deepEqual(readFileSync(archive), hook);
    assert.equal(readFileSync(backup, "utf8"), "invalid backup");
});

test("unrecognized directories are never removed", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    rmSync(archive);
    mkdirSync(archive);
    writeFileSync(join(archive, "index.js"), "unknown hook");
    await assert.rejects(patchMacDiscord(app, patcher), /unrecognized/);
    await assert.rejects(patchMacDiscord(app, patcher, true), /unrecognized/);
    assert.equal(readFileSync(join(archive, "index.js"), "utf8"), "unknown hook");
    assert.deepEqual(readFileSync(join(resources, "_app.asar")), original);
});

test("existing installer staging paths are preserved", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    for (const tempName of ["app.asar.testcord-new", "_app.asar.testcord-old"]) {
        const tempPath = join(resources, tempName);
        writeFileSync(tempPath, "existing file");
        await assert.rejects(patchMacDiscord(app, patcher), /temporary installer path/);
        assert.equal(readFileSync(tempPath, "utf8"), "existing file");
        assert.deepEqual(readFileSync(join(resources, "app.asar")), original);
        assert.equal(existsSync(join(resources, "_app.asar")), false);
        rmSync(tempPath);
    }
});

test("uninstall restores a backup from a legacy directory hook", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    await patchMacDiscord(app, patcher);
    const archive = join(resources, "app.asar");
    rmSync(archive);
    mkdirSync(archive);
    writeFileSync(join(archive, "package.json"), JSON.stringify({ name: "discord", main: "index.js" }));
    writeFileSync(join(archive, "index.js"), "require('/testcord/dist/desktop/patcher.js');");
    await patchMacDiscord(app, patcher, true);
    assert.deepEqual(readFileSync(archive), original);
    assert.equal(existsSync(join(resources, "app.asar.testcord-old")), false);
});

test("missing builds and backups leave Discord unchanged", async t => {
    const { app, resources, patcher, original } = await fixture(t);
    await assert.rejects(patchMacDiscord(app, `${patcher}.missing`), /not been built/);
    await assert.rejects(patchMacDiscord(app, patcher, true), /backup is missing/);
    assert.deepEqual(readFileSync(join(resources, "app.asar")), original);
});

test("macOS entry point supports explicit locations without the downloaded CLI", { skip: process.platform !== "darwin" }, async t => {
    const { app } = await fixture(t);
    const runner = fileURLToPath(new URL("./runInstaller.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [runner, "--", "--install", "--location", `${app}.missing`], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid Discord install/);
    assert.doesNotMatch(result.stdout, /Downloading|Now running Installer/);
    const uninstall = spawnSync(process.execPath, [runner, "--", "--uninstall", "--location", app], { encoding: "utf8" });
    assert.equal(uninstall.status, 1);
    assert.match(uninstall.stderr, /backup is missing/);
});
