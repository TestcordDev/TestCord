/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import type { EncryptedBadgeRecord } from "../src/plugins/_api/badges/badgeCrypto";

const cacheSource = readFileSync(new URL("../src/plugins/_api/badges/encryptedBadges.ts", import.meta.url), "utf8");
const pluginSource = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");

function compile(source: string): string {
    return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.React } }).outputText;
}

test("encrypted badge cache and compatibility mirror preserve the server order and all metadata", () => {
    const body = cacheSource.slice(cacheSource.indexOf("function setCachedUserBadges("), cacheSource.indexOf("async function performHandshake("));
    const helpers = cacheSource.slice(cacheSource.indexOf("const VISIBLE_BADGE_KEYS"), cacheSource.indexOf("let activeSession"));
    const mirror: Record<string, EncryptedBadgeRecord[]> = {};
    const cache = new Map<string, { badges: EncryptedBadgeRecord[]; expiresAt: number; }>();
    const setCached: (userId: string, badges: EncryptedBadgeRecord[]) => void = runInNewContext(`${compile(helpers)}\n${compile(body)}\nsetCachedUserBadges;`, {
        decryptedCache: cache, badgesMirrorTarget: mirror, MAX_CACHE_ENTRIES: 2000, CACHE_TTL_MS: 60_000, EMPTY_CACHE_TTL_MS: 30_000
    });
    const badges = [
        { tooltip: "Cat", badge: "cat.png", rarity: 0, detail: "Hello" },
        { tooltip: "Owner", badge: "owner.png", obtainedAt: "2026-11-13", rarity: 5 }
    ];
    setCached("123", badges);
    assert.deepEqual(cache.get("123")?.badges, badges);
    assert.equal(JSON.stringify(mirror["123"]), JSON.stringify(badges));
    setCached("123", badges.toReversed());
    assert.deepEqual(cache.get("123")?.badges, badges.toReversed());
    assert.equal(JSON.stringify(mirror["123"]), JSON.stringify(badges.toReversed()));
    setCached("123", []);
    assert.equal(mirror["123"], undefined);
});

test("assigned profile badges show with global spoofs off and keep their saved order and stable ids", () => {
    const start = pluginSource.indexOf("    getTestCordCustomBadges(userId: string) {");
    const end = pluginSource.indexOf("\n    },", start);
    const source = "function " + pluginSource.slice(start, end).trimStart() + "\n}";
    let records: EncryptedBadgeRecord[] = [
        { tooltip: "Owner", badge: "owner.png", rarity: 5 },
        { tooltip: "Cat", badge: "cat.png", rarity: 0 },
        { tooltip: "Rare cat", badge: "cat.png", rarity: 2 }
    ];
    const mirror: Record<string, EncryptedBadgeRecord[]> = {};
    const helperSettings = { enableCustomBadges: true, showGlobalSpoofedBadges: false };
    const render: (userId: string) => Array<{ id: string; description: string; rarity?: number; }> = runInNewContext(`${compile(source)}\ngetTestCordCustomBadges;`, {
        Settings: { plugins: { TestcordHelper: helperSettings } },
        PlainSettings: { plugins: { TestcordHelper: helperSettings } },
        globalSpoofsVisible: () => helperSettings.showGlobalSpoofedBadges,
        getEncryptedCustomBadgesSync: () => records,
        TestcordCustomBadges: mirror, getTbadgesAssetUrls: (badge: string) => [badge],
        activeTbadgesRawBase: "https://example.com", BadgePosition: { START: 0 },
        safeCosmeticIcon: () => false,
        withImageFallbackProps: () => ({})
    });
    const before = render("123");
    assert.equal(JSON.stringify(before.map(badge => badge.description)), JSON.stringify(records.map(badge => badge.tooltip)));
    assert.equal(new Set(before.map(badge => badge.id)).size, 3);
    records = [records[2], records[0], records[1]];
    const after = render("123");
    assert.equal(JSON.stringify(after.map(badge => badge.id)), JSON.stringify([before[2].id, before[0].id, before[1].id]));
    assert.equal(after[2].rarity, 0);
    mirror["123"] = records;
    records = [];
    assert.equal(JSON.stringify(render("123")), JSON.stringify(after));
    helperSettings.enableCustomBadges = false;
    assert.equal(render("123").length, 0);
});

test("opening another profile refreshes assigned badges with global spoofs off", () => {
    const start = pluginSource.indexOf("        USER_PROFILE_FETCH_START(");
    const end = pluginSource.indexOf("\n    },", start);
    const helperSettings = { enableCustomBadges: true, showGlobalSpoofedBadges: false };
    const lookups: [string, boolean, boolean][] = [];
    const { USER_PROFILE_FETCH_START, USER_PROFILE_MODAL_OPEN, BADGE_DIRECTORY_FETCH_START } = runInNewContext(
        `${compile(`const flux = {${pluginSource.slice(start, end)}};`)}\nflux;`,
        {
            Settings: { plugins: { TestcordHelper: helperSettings } },
            PlainSettings: { plugins: { TestcordHelper: helperSettings } },
            globalSpoofsVisible: () => helperSettings.showGlobalSpoofedBadges,
            enqueueEncryptedBadgeLookup: (id: string, force = false, priority = false) => lookups.push([id, force, priority]),
        }
    );
    const profile = { userId: "123" };
    USER_PROFILE_FETCH_START(profile);
    USER_PROFILE_MODAL_OPEN(profile);
    BADGE_DIRECTORY_FETCH_START(profile);
    assert.deepEqual(lookups, [["123", false, false], ["123", true, true], ["123", false, true]]);

    helperSettings.enableCustomBadges = false;
    USER_PROFILE_FETCH_START(profile);
    USER_PROFILE_MODAL_OPEN(profile);
    BADGE_DIRECTORY_FETCH_START(profile);
    assert.equal(lookups.length, 3);
});

test("profile and badge directory paths do not sort the server ordered custom badges", () => {
    const apiSource = readFileSync(new URL("../src/api/Badges.ts", import.meta.url), "utf8");
    assert.match(apiSource, /appendBadges\(out, testcordCustomBadges, args, offset\)/);
    const custom = pluginSource.slice(pluginSource.indexOf("    getTestCordCustomBadges(userId: string) {"));
    assert.doesNotMatch(custom, /\.sort\(|\.toSorted\(|\.reverse\(/);
    const directory = pluginSource.slice(pluginSource.indexOf("    getDirectoryBadges(userId: string) {"), pluginSource.indexOf("    openBadgeLayoutEditor() {"));
    assert.match(directory, /return \[\.\.\.own, \.\.\.sharedCustom\]\.map\(b => toDirectoryBadge\(b, userId\)\);/);
    assert.doesNotMatch(directory, /\.sort\(|\.toSorted\(|\.reverse\(/);
});
