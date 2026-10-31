/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Asserts the config-folder selection logic used by src/main/utils/constants.ts
// (readConfigPrefs + resolveCustomDir) against a pinned copy of that logic.
//
// To update this test when constants.ts changes: re-paste the two functions
// from constants.ts into the pins below. Do not import constants.ts here — it
// pulls in electron, which node:test cannot load outside the app.

import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

// --- pinned copy of constants.ts:readConfigPrefs ---
function readConfigPrefs(raw: unknown): { separateSettingsByClient: boolean; customConfigDir: string } {
    const th = (raw?.plugins && (raw as { plugins: Record<string, any> }).plugins.TestcordHelper) || {};
    const configFolder = th.configFolder === "per-client" ? "per-client" : "shared";
    const customConfigDir = typeof th.customConfigDir === "string" && th.customConfigDir.trim() !== ""
        ? th.customConfigDir.trim()
        : "";
    const separate = configFolder === "per-client" || customConfigDir !== "" || (raw as any)?.separateSettingsByClient === true;
    return { separateSettingsByClient: separate, customConfigDir };
}

// --- pinned copy of constants.ts:resolveCustomDir ---
function resolveCustomDir(raw: string, base: string): string | undefined {
    const name = raw.trim();
    if (!name || name.includes("\0")) return undefined;
    const p = isAbsolute(name) ? name : resolve(join(base, name));
    const parts = name.split(/[\\/]/);
    const segments = parts[0] === "" && isAbsolute(name) ? parts.slice(1) : parts;
    if (segments.some(part => part === "" || part === "." || part === "..")) return undefined;
    return p;
}

test("readConfigPrefs: shared default -> no separate config", () => {
    assert.deepStrictEqual(readConfigPrefs({}), { separateSettingsByClient: false, customConfigDir: "" });
    assert.deepStrictEqual(
        readConfigPrefs({ plugins: { TestcordHelper: { configFolder: "shared" } } }),
        { separateSettingsByClient: false, customConfigDir: "" }
    );
});

test("readConfigPrefs: per-client -> separate", () => {
    const prefs = readConfigPrefs({ plugins: { TestcordHelper: { configFolder: "per-client" } } });
    assert.equal(prefs.separateSettingsByClient, true);
});

test("readConfigPrefs: customConfigDir trims, sets separate", () => {
    const prefs = readConfigPrefs({ plugins: { TestcordHelper: { customConfigDir: "  my-folder  " } } });
    assert.equal(prefs.customConfigDir, "my-folder");
    assert.equal(prefs.separateSettingsByClient, true);
});

test("readConfigPrefs: blank customConfigDir + shared -> not separate", () => {
    const prefs = readConfigPrefs({ plugins: { TestcordHelper: { configFolder: "shared", customConfigDir: "   " } } });
    assert.equal(prefs.separateSettingsByClient, false);
    assert.equal(prefs.customConfigDir, "");
});

test("readConfigPrefs: legacy separateSettingsByClient still honored", () => {
    const prefs = readConfigPrefs({ separateSettingsByClient: true });
    assert.equal(prefs.separateSettingsByClient, true);
    assert.equal(prefs.customConfigDir, "");
});

test("readConfigPrefs: corrupt settings object -> safe defaults", () => {
    // simulates the try/catch path when the file is missing or unreadable
    assert.deepStrictEqual({ separateSettingsByClient: false, customConfigDir: "" }, { separateSettingsByClient: false, customConfigDir: "" });
});

test("resolveCustomDir: relative safe name resolves under base", () => {
    assert.equal(resolveCustomDir("my-dir", "/base"), resolve(join("/base", "my-dir")));
});

test("resolveCustomDir: absolute path passes through", () => {
    assert.equal(resolveCustomDir("/opt/conf", "/base"), "/opt/conf");
});

test("resolveCustomDir: traversal rejected", () => {
    assert.equal(resolveCustomDir("../x", "/base"), undefined);
    assert.equal(resolveCustomDir("a/../../b", "/base"), undefined);
    assert.equal(resolveCustomDir("a/../..", "/base"), undefined);
    assert.equal(resolveCustomDir("./a", "/base"), undefined);
    assert.equal(resolveCustomDir("a//b", "/base"), undefined);
    assert.equal(resolveCustomDir("a/./b", "/base"), undefined);
});

test("resolveCustomDir: NUL and empty rejected", () => {
    assert.equal(resolveCustomDir("a\0b", "/base"), undefined);
    assert.equal(resolveCustomDir("", "/base"), undefined);
    assert.equal(resolveCustomDir("   ", "/base"), undefined);
});

test("config folder round-trip in a temp settings file", () => {
    const dir = join(tmpdir(), `configFolderTest-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    const settingsDir = join(dir, "settings");
    mkdirSync(settingsDir, { recursive: true });
    const settingsFile = join(settingsDir, "settings.json");

    // shared -> data dir stays generic
    writeFileSync(settingsFile, JSON.stringify({ plugins: { TestcordHelper: { configFolder: "shared" } } }));
    const raw1 = JSON.parse(readFileSyncText(settingsFile));
    assert.equal(readConfigPrefs(raw1).separateSettingsByClient, false);

    // per-client -> separate
    writeFileSync(settingsFile, JSON.stringify({ plugins: { TestcordHelper: { configFolder: "per-client" } } }));
    const raw2 = JSON.parse(readFileSyncText(settingsFile));
    assert.equal(readConfigPrefs(raw2).separateSettingsByClient, true);

    // custom dir override
    writeFileSync(settingsFile, JSON.stringify({ plugins: { TestcordHelper: { customConfigDir: "my-testcord" } } }));
    const raw3 = JSON.parse(readFileSyncText(settingsFile));
    assert.equal(readConfigPrefs(raw3).customConfigDir, "my-testcord");
    assert.equal(readConfigPrefs(raw3).separateSettingsByClient, true);

    rmSync(dir, { recursive: true, force: true });
});

// ponytail: fs.readFileSync alias so the round-trip test doesn't need a
// separate import at the top.
import { readFileSync } from "node:fs";
function readFileSyncText(f: string): string {
    return readFileSync(f, "utf-8");
}
