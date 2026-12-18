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

const cosmeticsSource = readFileSync(new URL("../src/plugins/_api/cosmetics/personalCosmetics.ts", import.meta.url), "utf8");
const layoutsSource = readFileSync(new URL("../src/plugins/_api/badges/personalLayouts.ts", import.meta.url), "utf8");
const badgesSource = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
const helperSource = readFileSync(new URL("../src/testcordplugins/TestcordHelper/index.tsx", import.meta.url), "utf8");
const vencordTabSource = readFileSync(new URL("../src/components/settings/tabs/vencord/index.tsx", import.meta.url), "utf8");

function loadSnippet<T>(snippet: string, context: Record<string, unknown>, expression: string, loader: "ts" | "tsx" = "ts"): T {
    const js = transformSync(snippet, { loader }).code;
    return runInNewContext(`${js}\n${expression}`, context) as T;
}

type CosmeticsGates = {
    getVisibleSharedCosmetics(userId: string | null | undefined): unknown;
    getVisibleSharedNameStyle(userId: string | null | undefined): unknown;
    getVisibleSharedCosmeticsAndNameStyle(userId: string | null | undefined): { cosmetics?: unknown; nameStyle?: unknown; } | undefined;
};

function loadCosmeticsGates(settings: Record<string, unknown>): CosmeticsGates {
    const start = cosmeticsSource.indexOf("export function getVisibleSharedCosmetics(");
    const end = cosmeticsSource.indexOf("\nasync function sendCosmeticsRequest", start);
    assert.ok(start >= 0 && end > start, "cosmetics visibility gates not found");
    const snippet = cosmeticsSource.slice(start, end).replace(/^export /gm, "");
    const cosmetics = { version: 1, banner: "https://cdn.discordapp.com/shared.png", nameStyle: { fontId: 3 } };
    const entry = {
        cosmetics,
        bothView: { cosmetics, nameStyle: cosmetics.nameStyle },
        cosmeticsOnlyView: { cosmetics },
        nameStyleOnlyView: { nameStyle: cosmetics.nameStyle },
    };
    return loadSnippet<CosmeticsGates>(snippet, {
        PlainSettings: { plugins: { TestcordHelper: settings } },
        resolveLookupId: (userId: string) => userId === "self" ? null : userId,
        syncedCosmetics: new Map([["friend", entry]]),
    }, "({ getVisibleSharedCosmetics, getVisibleSharedNameStyle, getVisibleSharedCosmeticsAndNameStyle })");
}

test("shared profile cosmetics and name styles honor the master toggle and keep individual flags working", () => {
    const defaults = loadCosmeticsGates({});
    assert.ok(defaults.getVisibleSharedCosmetics("friend"));
    assert.ok(defaults.getVisibleSharedNameStyle("friend"));
    const both = defaults.getVisibleSharedCosmeticsAndNameStyle("friend");
    assert.ok(both?.cosmetics && both.nameStyle);

    const disabled = loadCosmeticsGates({ showTestcordProfileCustomizations: false });
    assert.equal(disabled.getVisibleSharedCosmetics("friend"), undefined);
    assert.equal(disabled.getVisibleSharedNameStyle("friend"), undefined);
    assert.equal(disabled.getVisibleSharedCosmeticsAndNameStyle("friend"), undefined);

    const noCosmetics = loadCosmeticsGates({ showSharedProfileCosmetics: false });
    assert.equal(noCosmetics.getVisibleSharedCosmetics("friend"), undefined);
    assert.ok(noCosmetics.getVisibleSharedNameStyle("friend"));
    const nameOnly = noCosmetics.getVisibleSharedCosmeticsAndNameStyle("friend");
    assert.equal(nameOnly?.cosmetics, undefined);
    assert.ok(nameOnly?.nameStyle);

    const noNameStyles = loadCosmeticsGates({ showSharedNameStyles: false });
    assert.ok(noNameStyles.getVisibleSharedCosmetics("friend"));
    assert.equal(noNameStyles.getVisibleSharedNameStyle("friend"), undefined);
    const cosmeticsOnly = noNameStyles.getVisibleSharedCosmeticsAndNameStyle("friend");
    assert.ok(cosmeticsOnly?.cosmetics);
    assert.equal(cosmeticsOnly?.nameStyle, undefined);
});

function loadLayoutGate(settings: Record<string, unknown>) {
    const start = layoutsSource.indexOf("export function getVisibleBadgeLayoutCosmetics(");
    const end = layoutsSource.indexOf("\nexport function getSharedCosmeticBadges", start);
    assert.ok(start >= 0 && end > start, "badge layout cosmetics gate not found");
    const snippet = layoutsSource.slice(start, end).replace(/^export /gm, "");
    const layout = { cosmetics: [{ key: "cosmetic:discord:18", name: "Account Age" }] };
    return loadSnippet<(userId: string) => typeof layout.cosmetics>(snippet, {
        PlainSettings: { plugins: { TestcordHelper: settings } },
        getLayoutOwnerId: () => "owner",
        UserStore: { getCurrentUser: () => ({ id: "viewer" }) },
        getPersonalBadgeLayout: () => layout,
        EMPTY_SHARED_COSMETICS: [],
    }, "getVisibleBadgeLayoutCosmetics");
}

test("shared cosmetic badges honor the master toggle without hiding your own layout", () => {
    const defaults = loadLayoutGate({});
    assert.equal(defaults("friend").length, 1);

    const disabled = loadLayoutGate({ showTestcordProfileCustomizations: false });
    assert.equal(disabled("friend").length, 0);
    assert.equal(disabled("owner").length, 1);
    assert.equal(disabled("viewer").length, 1);

    const individualOff = loadLayoutGate({ showSharedCosmeticBadges: false });
    assert.equal(individualOff("friend").length, 0);
    assert.equal(individualOff("owner").length, 1);
});

function loadGlobalSpoofs(settings: Record<string, unknown>) {
    const start = badgesSource.indexOf("function globalSpoofsVisible(");
    const end = badgesSource.indexOf("\nfunction sharedCosmeticsFor", start);
    assert.ok(start >= 0 && end > start, "globalSpoofsVisible not found");
    return loadSnippet<(userId: string) => boolean>(badgesSource.slice(start, end), {
        PlainSettings: { plugins: { TestcordHelper: settings } },
        UserStore: { getCurrentUser: () => ({ id: "self" }) },
        getLayoutOwnerId: () => "owner",
    }, "globalSpoofsVisible");
}

test("shared badge spoofs are hidden by the master toggle for other users only", () => {
    const visible = loadGlobalSpoofs({ showGlobalSpoofedBadges: true });
    assert.equal(visible("friend"), true);
    assert.equal(visible("self"), true);

    const disabled = loadGlobalSpoofs({ showGlobalSpoofedBadges: true, showTestcordProfileCustomizations: false });
    assert.equal(disabled("friend"), false);
    assert.equal(disabled("self"), true);
    assert.equal(disabled("owner"), true);
});

function loadCustomBadges(settings: Record<string, unknown>) {
    const start = badgesSource.indexOf("    getTestCordCustomBadges(userId: string) {");
    const end = badgesSource.indexOf("\n    },", start);
    assert.ok(start >= 0 && end > start, "getTestCordCustomBadges not found");
    const snippet = "function " + badgesSource.slice(start, end).trimStart() + "\n}";
    return loadSnippet<(userId: string) => Array<{ description?: string; }>>(snippet, {
        PlainSettings: { plugins: { TestcordHelper: settings } },
        getEncryptedCustomBadgesSync: () => [{ tooltip: "Owner", badge: "owner.png" }],
        TestcordCustomBadges: {},
        getTbadgesAssetUrls: (badge: string) => [badge],
        activeTbadgesRawBase: "https://example.com",
        TESTCORD_ARTIST_BADGE: "artist.png",
        TESTCORD_ARTIST_BADGE_URLS: [],
        TESTCORD_CONTRIBUTOR_BADGE_URLS: [],
        BadgePosition: { START: 0 },
        safeCosmeticIcon: () => false,
        withImageFallbackProps: () => ({}),
        ContextMenuApi: {},
        BadgeContextMenu: () => null,
        UserStore: {},
        openContributorModal: () => {},
    }, "getTestCordCustomBadges", "tsx");
}

test("custom Testcord API badges are hidden by the master toggle", () => {
    const defaults = loadCustomBadges({});
    assert.equal(defaults("friend").length, 1);

    const disabled = loadCustomBadges({ showTestcordProfileCustomizations: false });
    assert.equal(disabled("friend").length, 0);

    const individualOff = loadCustomBadges({ enableCustomBadges: false });
    assert.equal(individualOff("friend").length, 0);
});

test("profile badge lookups skip the Testcord API when the master toggle is off", () => {
    const start = badgesSource.indexOf("        USER_PROFILE_FETCH_START({");
    const end = badgesSource.indexOf("\n    },", start);
    assert.ok(start >= 0 && end > start, "badge profile flux handlers not found");
    const snippet = `const flux = {${badgesSource.slice(start, end)}};`;

    const run = (settings: Record<string, unknown>) => {
        const lookups: Array<[string, boolean]> = [];
        const flux = loadSnippet<{
            USER_PROFILE_FETCH_START(profile: { userId: string; }): void;
            USER_PROFILE_MODAL_OPEN(profile: { userId: string; }): void;
        }>(snippet, {
            PlainSettings: { plugins: { TestcordHelper: settings } },
            enqueueEncryptedBadgeLookup: (id: string, force = false) => lookups.push([id, force]),
        }, "flux");
        flux.USER_PROFILE_FETCH_START({ userId: "123" });
        flux.USER_PROFILE_MODAL_OPEN({ userId: "123" });
        return lookups;
    };

    assert.deepEqual(run({}), [["123", false], ["123", true]]);
    assert.deepEqual(run({ showTestcordProfileCustomizations: false }), []);
    assert.deepEqual(run({ enableCustomBadges: false }), []);
});

test("TestcordHelper defines a visible master setting that emits both change events", () => {
    const start = helperSource.indexOf("    showTestcordProfileCustomizations: {");
    const end = helperSource.indexOf("\n    enableCustomBadges: {", start);
    assert.ok(start >= 0 && end > start, "showTestcordProfileCustomizations setting not found");
    const snippet = `const def = {\n${helperSource.slice(start, end)}\n};`;
    const calls = { cosmetics: 0, badges: 0 };
    const setting = loadSnippet<{
        type: unknown;
        description?: string;
        default?: boolean;
        hidden?: unknown;
        onChange?: (value: boolean) => void;
    }>(snippet, {
        OptionType: { BOOLEAN: 0 },
        emitCosmeticsChange: () => { calls.cosmetics++; },
        emitBadgeLayoutChange: () => { calls.badges++; },
    }, "def.showTestcordProfileCustomizations");

    assert.equal(setting.type, 0);
    assert.equal(setting.default, true);
    assert.equal(setting.hidden, undefined);
    assert.ok(setting.description?.trim());
    setting.onChange?.(false);
    assert.deepEqual(calls, { cosmetics: 1, badges: 1 });
});

test("main Testcord Settings tab renders the master switch and writes the setting directly", () => {
    assert.ok(vencordTabSource.includes('useSettings(["plugins.TestcordHelper.showTestcordProfileCustomizations"])'));
    assert.ok(vencordTabSource.includes('title="Testcord API Profile Customizations"'));
    assert.ok(vencordTabSource.includes("value={helperSettings.showTestcordProfileCustomizations ?? true}"));
    assert.ok(vencordTabSource.includes("helperSettings.showTestcordProfileCustomizations = v;"));
});
