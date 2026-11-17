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

const dataSource = readFileSync(new URL("./data.ts", import.meta.url), "utf8");

function loadDataModule() {
    const compiled = transformSync(dataSource, { loader: "ts", format: "cjs", target: "es2022" }).code;
    const module = { exports: {} as any };
    const settings = { store: {} as any };
    const sandbox: any = {
        module,
        exports: module.exports,
        console,
        localStorage: { getItem: () => null, setItem: () => undefined },
        require(id: string) {
            const stubs: Record<string, any> = {
                "@api/index": { DataStore: { get: async () => null, set: async () => undefined } },
                "@api/Settings": { definePluginSettings: () => settings },
                "@utils/discord": { fetchUserProfile: async () => ({}) },
                "@utils/Logger": { Logger: class { warn() {} error() {} debug() {} } },
                "@utils/types": { OptionType: { BOOLEAN: "boolean", STRING: "string", SELECT: "select" } },
                "@webpack/common": {
                    SnowflakeUtils: { extractTimestamp: () => 0 },
                    UserProfileStore: { getUserProfile: () => ({ premiumType: 2, premiumSince: "2020-01-01T00:00:00Z" }) },
                    UserStore: {
                        getCurrentUser: () => ({ id: "me", premiumType: 2, premiumSince: "2020-01-01T00:00:00Z" }),
                        getUser: () => ({ id: "me", premiumType: 2, premiumSince: "2020-01-01T00:00:00Z" }),
                    },
                    UserUtils: { getUser: async () => null },
                },
            };
            if (!(id in stubs)) throw new Error(`Unexpected import: ${id}`);
            return stubs[id];
        },
    };
    runInNewContext(compiled, sandbox);
    return { api: module.exports, settings };
}

const { api: data } = loadDataModule();

test("current Nitro tiers have distinct native popout and customizer assets", () => {
    const levels = Array.from(data.NITRO_LEVELS) as any[];
    assert.equal(levels.length, 9);
    assert.equal(levels[0].icon, "https://cdn.discordapp.com/badge-icons/7294f50817c5fe9fd98631d230ac2e5d.png");
    assert.equal(new Set(levels.map(l => l.menuIcon)).size, levels.length);
    for (const level of levels) {
        assert.match(level.menuIcon, /\.svg$/);
        assert.match(level.icon, /\.png$/);
        assert.match(level.complexIcon, /\.svg$/);
        assert.ok(!level.icon.includes("2ba85e8026a8614b640c2837bcdfe21b"));
    }
});

test("native Nitro catalog clone uses the selected tier without mutating the real badge", () => {
    const levels = Array.from(data.NITRO_LEVELS) as any[];
    const base = {
        badge_id: 1,
        progress: [{ current: 16 }],
        tiers: levels.map((level, i) => ({ key: level.key, owned: i === 0 })),
    };
    const before = JSON.stringify(base);
    const badge = data.buildNitroDirectoryBadge(base, 3, new Date("2026-10-31T12:00:00Z"));

    assert.equal(badge.badge_id, 1);
    assert.equal(badge.current_tier, "gold");
    assert.equal(badge.next_tier, "platinum");
    assert.equal(badge.simple_icon_url, levels[3].menuIcon);
    assert.equal(badge.simple_icon_raster_url, levels[3].icon);
    assert.equal(badge.complex_icon_static_url, levels[3].complexIcon);
    assert.equal(badge.complex_icon_animated_url, levels[3].animatedIcon);
    assert.equal(badge.info_label, "Subscriber since 10/31/26");
    assert.equal(badge.owned, true);
    assert.equal(badge.hidden, false);
    assert.deepEqual(Array.from(badge.tiers, (t: any) => t.owned), levels.map((_, i) => i <= 3));
    assert.equal(badge.progress, base.progress);
    assert.equal(JSON.stringify(base), before);
});

test("native Nitro replacement is first, unique, and works without an original Nitro badge", () => {
    const original = [{ badge_id: 1 }, { badge_id: 2 }, { badge_id: 12 }];
    const fake = { badge_id: 1, current_tier: "starter" };
    const replaced = data.replaceNitroDirectoryBadges(original, fake);
    assert.deepEqual(Array.from(replaced, (b: any) => b.badge_id), [1, 2, 12]);
    assert.equal(replaced[0], fake);
    assert.equal(replaced.filter((b: any) => b.badge_id === 1).length, 1);

    const added = data.replaceNitroDirectoryBadges([{ badge_id: 2 }], fake);
    assert.deepEqual(Array.from(added, (b: any) => b.badge_id), [1, 2]);
    assert.deepEqual(Array.from(data.replaceNitroDirectoryBadges(original, null), (b: any) => b.badge_id), [2, 12]);
});

test("generic native badges clone the selected tier and override account-specific metadata", () => {
    const base = {
        badge_id: 20,
        name: "Game Time",
        info_label: "4 hours of games played",
        tiers: [
            { key: "casual", simple_icon_url: "casual.svg", simple_icon_raster_url: "casual.png", owned: true },
            { key: "eternal", simple_icon_url: "eternal.svg", simple_icon_raster_url: "eternal.png", owned: false },
        ],
    };
    const badge = data.buildNativeDirectoryBadge(base, 20, 1, { infoLabel: "5,000 hours of games played", obtainedAt: "" });
    assert.equal(badge.current_tier, "eternal");
    assert.equal(badge.simple_icon_url, "eternal.svg");
    assert.equal(badge.simple_icon_raster_url, "eternal.png");
    assert.equal(badge.info_label, "5,000 hours of games played");
    assert.equal(badge.obtained_at, null);
    assert.equal(badge.owned, true);
    assert.equal(badge.hidden, false);
    assert.deepEqual(Array.from(badge.tiers, (t: any) => t.owned), [true, true]);
});

function loadDynamicBadge() {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("const FLAG_BADGES");
    const end = source.indexOf("function buildFakeMessage", start);
    assert.ok(start >= 0 && end > start);
    const compiled = transformSync(source.slice(start, end), { loader: "tsx", format: "cjs", target: "es2022" }).code;
    const module = { exports: {} as any };
    const settings = { store: { spoofBadges: true } };
    const state = { active: true, target: null as any };
    const sandbox: any = {
        module,
        exports: module.exports,
        BadgePosition: { START: 0, END: 1 },
        settings,
        getCachedTarget: () => state.target,
        isActive: () => state.active,
        isCurrentUser: (id: string) => id === "me",
        NITRO_LEVELS: data.NITRO_LEVELS,
        buildNativeDirectoryBadge: data.buildNativeDirectoryBadge,
        buildNitroDirectoryBadge: data.buildNitroDirectoryBadge,
        replaceNitroDirectoryBadges: data.replaceNitroDirectoryBadges,
        UserStore: { getCurrentUser: () => ({ id: "me" }) },
        makeDateForUser: data.makeDateForUser,
        makeDateInRange: () => new Date("2026-01-02T00:00:00Z"),
        GAME_TIME_TIERS: data.GAME_TIME_TIERS,
        GAME_VARIETY_TIERS: data.GAME_VARIETY_TIERS,
        STREAMING_TIERS: data.STREAMING_TIERS,
        SnowflakeUtils: { extractTimestamp: () => 0 },
        waitFor: () => undefined,
        console, Date, Math, BigInt,
    };
    runInNewContext(`${compiled}\nmodule.exports.dynamicBadge = dynamicBadge; module.exports.clearBadgeCache = clearBadgeCache; module.exports.getFakeDirectoryBadges = getFakeDirectoryBadges; module.exports.injectFakeStatus = injectFakeStatus; module.exports.setNativeBase = fn => { originalGetDirectoryBadgeById = fn; BadgeDirectoryStore = {}; };`, sandbox);
    return { dynamicBadge: module.exports.dynamicBadge, clearBadgeCache: module.exports.clearBadgeCache, getFakeDirectoryBadges: module.exports.getFakeDirectoryBadges, injectFakeStatus: module.exports.injectFakeStatus, setNativeBase: module.exports.setNativeBase, prioritizeFakeBadges: module.exports.prioritizeFakeBadges, settings, state };
}

test("manual None does not inherit the real account's Nitro subscription", () => {
    const { api, settings } = loadDataModule();
    const saved = api.saveManualProfile({
        ...api.getManualProfile(),
        id: "me",
        username: "fake",
        premiumType: 0,
        nitroLevel: -1,
    });
    assert.equal(saved.user.premiumType, 0);
    assert.equal(saved.profile.premiumType, 0);
    assert.equal(saved.user.premiumSince, null);
    assert.equal(saved.profile.premiumSince, null);
    assert.equal(settings.store.targetMode, "manual");
});

test("manual collectible configs keep native effects, frames, nameplates and decoration SKUs", () => {
    const { api } = loadDataModule();
    const profileEffectConfig = { skuId: "effect", type: 1, effects: [{ src: "effect.webp", loop: true }] };
    const profileFrameConfig = { skuId: "frame", label: "Frame", layers: [{ id: "layer", type: "staple", order: "front", anchor: "top", responsive: false }], innerWidth: 1200 };
    const saved = api.saveManualProfile({
        ...api.getManualProfile(),
        id: "me",
        username: "fake",
        avatarDecoration: "a_decoration",
        avatarDecorationSkuId: "123456789012345678",
        nameplateAsset: "nameplates/test/123456789012345678/",
        nameplateSkuId: "123456789012345678",
        profileEffectId: "effect",
        profileEffectAsset: "effect",
        profileEffectConfig,
        profileFrameConfig,
    });
    assert.equal(saved.profile.profileEffect, profileEffectConfig);
    assert.equal(saved.profile.profileFrame, profileFrameConfig);
    assert.equal(saved.user.avatarDecorationData.skuId, "123456789012345678");
    assert.deepEqual(Array.from(saved.user.collectibles, (c: any) => c.type).sort(), [1, 2, 3]);
});

test("spoofed profile Nitro uses native id, asset, tooltip and no forced dimensions", () => {
    const { dynamicBadge, settings, state } = loadDynamicBadge();
    state.target = {
        user: { id: "target", premiumType: 2, premiumSince: "2026-10-31T01:42:22.344Z", publicFlags: 0 },
        profile: {
            premiumType: 2,
            premiumSince: "2026-10-31T01:42:22.344Z",
            badges: [{ id: "premium", description: "Subscriber since Oct 31, 2026", icon: "7294f50817c5fe9fd98631d230ac2e5d", link: "https://discord.com/settings/premium" }],
        },
        manualProfile: { nitroLevel: 0, showAccountAgeBadge: false, gameTimeHours: -1, streamHours: -1, gameVarietyCount: -1, giftingBadgeIds: [], boostMonths: -1 },
    };
    settings.store.spoofBadges = true;
    const badges = dynamicBadge.getBadges({ userId: "me", guildId: "" });
    assert.equal(badges[0].id, "premium");
    assert.equal(badges[0].key, "fakeUserProfile-nitro");
    assert.equal(badges[0].description, "Subscriber since Oct 31, 2026");
    assert.equal(badges[0].iconSrc, "https://cdn.discordapp.com/badge-icons/7294f50817c5fe9fd98631d230ac2e5d.png");
    assert.equal(badges[0].link, "https://discord.com/settings/premium");
    assert.equal(badges[0].props, undefined);
    assert.equal(badges.filter((b: any) => b.id === "premium").length, 1);
});

test("all supported spoofed badges map to native IDs and tiers without Testcord metadata", () => {
    const { dynamicBadge, getFakeDirectoryBadges, setNativeBase, state } = loadDynamicBadge();
    setNativeBase((id: number) => {
        if (id === 20) return { tiers: Array.from(data.GAME_TIME_TIERS, (t: any) => ({ key: t.name.toLowerCase(), name: t.name, simple_icon_url: t.icon, simple_icon_raster_url: t.icon })) };
        if (id === 12) return { tiers: Array.from({ length: 9 }, (_, i) => ({ key: `level_${i + 1}`, name: `Level ${i + 1}` })) };
        if (id === 17) return { tiers: ["Patron", "Champion", "Luminary", "Icon", "Hero", "Legend"].map(name => ({ key: name.toLowerCase(), name })) };
        return undefined;
    });
    const target = {
        user: {
            id: "target",
            createdAt: new Date("2011-11-11T12:00:00Z"),
            premiumType: 2,
            premiumSince: "2024-11-05T12:00:00Z",
            publicFlags: (1 << 0) | (1 << 9) | (1 << 14) | (1 << 17) | (1 << 22),
        },
        profile: {
            premiumType: 2,
            premiumSince: "2024-11-05T12:00:00Z",
            badges: [{ id: "premium", description: "Subscriber since Nov 5, 2024", icon: "4f8a09a0cb53da23542326685cd8786e989e654362edf844bfeb970f3da1aa00" }],
        },
        manualProfile: {
            nitroLevel: 5,
            showAccountAgeBadge: true,
            gameTimeHours: 5000,
            streamHours: 2000,
            gameVarietyCount: 60,
            giftingBadgeIds: ["gifting-patron", "gifting-legend"],
            customBadgeIds: ["quest", "orbs", "oldname"],
            oldName: "OldUser#0001",
            boostMonths: 6,
        },
    };
    state.target = target;
    const badges = dynamicBadge.getBadges({ userId: "me", guildId: "" });
    assert.deepEqual(Array.from(badges, (b: any) => b.id), [
        "premium", "staff", "early_supporter", "bug_hunter_level_2", "verified_developer", "active_developer",
        "account_age", "game_time", "streaming", "game_variety", "gifting", "quest_completed", "orb_profile_badge",
        "legacy_username", "guild_booster_lvl7",
    ]);
    assert.equal(badges.filter((b: any) => b.id === "gifting").length, 1);
    assert.equal(badges.find((b: any) => b.id === "active_developer").infoLabel, "");

    const native = getFakeDirectoryBadges("me");
    assert.deepEqual(Array.from(native, (b: any) => b.badge_id), [1, 22, 11, 9, 10, 18, 20, 19, 21, 17, 14, 16, 13, 12]);
    assert.ok(native.every((b: any) => b.owned && !b.hidden && b.info_label !== "Testcord"));
    assert.equal(native.find((b: any) => b.badge_id === 20).current_tier, "eternal");
    assert.equal(native.find((b: any) => b.badge_id === 12).current_tier, "level_7");
    assert.equal(native.find((b: any) => b.badge_id === 17).current_tier, "legend");
});

test("empty fake status preserves the real custom status and explicit fake status replaces it", () => {
    const { injectFakeStatus, state } = loadDynamicBadge();
    const realStatus = { type: 4, name: "Custom Status", state: "real" };
    state.target = { manualProfile: { statusText: "", statusEmojiId: "", statusEmojiName: "" } };
    assert.deepEqual(Array.from(injectFakeStatus([], [realStatus]), (a: any) => a.state), ["real"]);
    state.target.manualProfile.statusText = "fake";
    const activities = injectFakeStatus([], [realStatus]);
    assert.equal(activities[0].state, "fake");
    assert.equal(activities[0].vcFakeUserProfile, true);
    assert.equal(activities.some((a: any) => a.state === "real"), false);
});

test("badge prioritization is stable and disabled spoofing hides dynamic badges", () => {
    const { dynamicBadge, prioritizeFakeBadges, settings, state } = loadDynamicBadge();
    const input = [
        { id: "testcord_og" },
        { id: "fakeUserProfile-flag-1" },
        { id: "premium", key: "fakeUserProfile-nitro" },
        { id: "testcord_user" },
    ];
    assert.deepEqual(Array.from(prioritizeFakeBadges(input), (b: any) => b.id), [
        "fakeUserProfile-flag-1", "premium", "testcord_og", "testcord_user",
    ]);

    state.target = null;
    settings.store.spoofBadges = false;
    assert.equal(dynamicBadge.shouldShow({ userId: "me", guildId: "" }), false);
    settings.store.spoofBadges = true;
    state.active = false;
    assert.equal(dynamicBadge.shouldShow({ userId: "me", guildId: "" }), false);
    state.active = true;
    assert.equal(dynamicBadge.shouldShow({ userId: "someone-else", guildId: "" }), false);
});
