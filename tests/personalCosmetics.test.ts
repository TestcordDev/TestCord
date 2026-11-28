/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import {
    decryptBadgeLayoutBlob,
    decryptProfileCosmeticsBlob,
    encryptProfileCosmeticsBlob,
    randomBytes,
} from "../src/plugins/_api/badges/badgeCrypto";
import {
    decode3y3ThemeColors,
    detectLocalCosmeticsFromInputs,
    filterCosmeticsBySelection,
    hasAnySharedCosmetic,
    MAX_INLINE_DATA_URL_LENGTH,
    parseFlexibleColorInt,
    parsePersonalCosmetics,
    type PersonalProfileCosmetics,
    safeBannerMediaUrl,
    safeCosmeticMediaUrl,
    withAvatarPalette,
} from "../src/plugins/_api/cosmetics/cosmeticsModel";
import {
    EXPERIMENTAL_API_TAB_KEYS,
    isExperimentalApiTabKey,
    resolveVisibleTestcordTabs,
} from "../src/utils/testcordTabVisibility";

function encode3y3(ascii: string): string {
    return Array.from(ascii, ch => String.fromCodePoint(ch.codePointAt(0)! + 0xe0000)).join("");
}

it("keeps Discord's non-enumerable flag method on users with shared cosmetics", () => {
    const provisionalFlag = 1 << 23;
    const botHttpInteractionsFlag = 1 << 19;
    class DiscordUser {
        banner: string | null = null;
        declare hasFlag: (flag: number) => boolean;

        constructor(readonly id: string, readonly flags: number) {
            Object.defineProperty(this, "hasFlag", { value: (flag: number) => (this.flags & flag) === flag });
        }

        get isProvisional() {
            return this.hasFlag(provisionalFlag);
        }
    }

    const users = [
        new DiscordUser("regular", 0),
        new DiscordUser("provisional", provisionalFlag),
        new DiscordUser("bot", botHttpInteractionsFlag),
    ];
    const UserStore = { getUser: (id: string) => users.find(user => user.id === id) };
    const getStatus = (id: string) => UserStore.getUser(id)?.hasFlag(botHttpInteractionsFlag) ? "unknown" : "offline";
    const banner = "https://i.imgur.com/shared.png";
    const mocks: Record<string, unknown> = {
        "@utils/constants": { Devs: {} },
        "@utils/types": { default: (plugin: unknown) => plugin, __esModule: true },
        "@webpack": { findByPropsLazy: () => ({}) },
        "@webpack/common": { UserStore },
        "../badges/encryptedBadges": {},
        "./personalCosmetics": {
            getVisibleSharedCosmetics: () => ({ version: 1, banner }),
            getVisibleSharedNameStyle: () => undefined,
            startPersonalCosmetics() {},
        },
    };
    const module = { exports: {} as { default: { start(): void; }; } };
    const source = readFileSync(new URL("../src/plugins/_api/cosmetics/index.tsx", import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module,
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        },
    });
    module.exports.default.start();

    const decoratedUsers = users.map(({ id }) => UserStore.getUser(id));
    assert.deepEqual(decoratedUsers.map(user => user?.isProvisional), [false, true, false]);
    assert.deepEqual(users.map(({ id }) => getStatus(id)), ["offline", "offline", "unknown"]);
    for (const [index, user] of decoratedUsers.entries()) {
        assert.ok(user);
        assert.equal(user.banner, banner);
        assert.equal(users[index].banner, null);
        assert.deepEqual(Object.getOwnPropertyDescriptor(user, "hasFlag"), Object.getOwnPropertyDescriptor(users[index], "hasFlag"));
    }
});

describe("Testcord Cosmetics model & sanitization", () => {
    it("accepts valid spoofed theme, banner, decoration, nameplate, effect, frame (with layers), and nameStyle", () => {
        const parsed = parsePersonalCosmetics({
            version: 1,
            themeColors: [0x5865f2, 0xeb459e],
            accentColor: 0x5865f2,
            banner: "https://cdn.discordapp.com/banners/1464279455844274188/a_banner123.gif?size=600",
            avatarDecoration: { asset: "a_deco_hash", skuId: "1234567890", animated: true },
            nameplate: { asset: "nameplates/aurora/v1", skuId: "987654321", palette: "violet", label: "Aurora" },
            profileEffect: {
                skuId: "effect_1",
                title: "Starfall",
                staticFrameSrc: "https://cdn.discordapp.com/assets/profile_effects/starfall.png",
                effects: [
                    { src: "https://cdn.discordapp.com/assets/profile_effects/layer1.png", loop: true, width: 450, height: 880, position: { x: 0, y: 0 } },
                ],
            },
            profileFrame: {
                skuId: "frame_1",
                asset: "frames/neon_ring",
                label: "Neon Ring",
                innerWidth: 300,
                layers: [
                    { src: "https://cdn.discordapp.com/assets/profile_frames/neon_top.png", width: 340, height: 120, zIndex: 2 },
                ],
            },
            nameStyle: {
                font: "sakura",
                effect: "neon",
                colors: [0xff007f, 0x00f0ff],
                chatColor1: "#8855FF",
                chatColor2: "#00DDFF",
            },
        });

        assert.ok(parsed);
        assert.equal(hasAnySharedCosmetic(parsed), true);
        assert.deepEqual(parsed.themeColors, [0x5865f2, 0xeb459e]);
        assert.equal(parsed.accentColor, 0x5865f2);
        assert.equal(parsed.banner, "https://cdn.discordapp.com/banners/1464279455844274188/a_banner123.gif?size=600");
        assert.deepEqual(parsed.avatarDecoration, { asset: "a_deco_hash", skuId: "1234567890", animated: true });
        assert.deepEqual(parsed.nameplate, { asset: "nameplates/aurora/v1", skuId: "987654321", palette: "violet", label: "Aurora" });
        assert.equal(parsed.profileEffect?.effects?.length, 1);
        assert.equal(parsed.profileFrame?.skuId, "frame_1");
        assert.equal(parsed.profileFrame?.layers?.length, 1);
        assert.deepEqual(parsed.nameStyle, {
            font: "sakura",
            effect: "neon",
            colors: [0xff007f, 0x00f0ff],
            chatColor1: "#8855ff",
            chatColor2: "#00ddff",
        });
    });

    it("rejects unsafe URLs, traversal assets, invalid colors, SVG data URLs, and oversized inline banners", () => {
        assert.equal(safeCosmeticMediaUrl("javascript:alert(1)"), undefined);
        assert.equal(safeCosmeticMediaUrl("http://cdn.discordapp.com/a.png"), undefined);
        assert.equal(safeCosmeticMediaUrl("data:image/png;base64,AAAA"), undefined);
        assert.equal(safeCosmeticMediaUrl("https://evil.example.com/tracker.png"), undefined);
        assert.equal(safeCosmeticMediaUrl("https://user:pass@cdn.discordapp.com/a.png"), undefined);
        assert.ok(safeCosmeticMediaUrl("https://i.imgur.com/abc123.png"));
        assert.ok(safeCosmeticMediaUrl("https://usrbg.is-hardly.online/usrbg/v2/1464279455844274188"));

        // safeBannerMediaUrl allows compact raster data URLs, rejects SVG and oversized data URLs
        const compactWebp = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
        assert.equal(safeBannerMediaUrl(compactWebp), compactWebp);
        assert.equal(safeBannerMediaUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), undefined);
        assert.equal(safeBannerMediaUrl("data:image/jpeg;base64," + "A".repeat(MAX_INLINE_DATA_URL_LENGTH)), undefined);

        const bad = parsePersonalCosmetics({
            version: 1,
            themeColors: [-1, 0x1ffffff],
            accentColor: Number.NaN,
            banner: "https://evil.example.com/banner.png",
            avatarDecoration: { asset: "../../etc/passwd", skuId: "1" },
            nameStyle: { font: "gg-sans", effect: "solid", colors: [] },
        });
        assert.equal(bad, null);
    });

    it("parses decimal strings, hex strings, and 3y3 bio themes", () => {
        assert.equal(parseFlexibleColorInt(0x4b4b4b), 0x4b4b4b);
        assert.equal(parseFlexibleColorInt("4934475"), 0x4b4b4b);
        assert.equal(parseFlexibleColorInt("#4b4b4b"), 0x4b4b4b);
        assert.equal(parseFlexibleColorInt("#abc"), 0xaabbcc);
        assert.equal(parseFlexibleColorInt("not-a-color"), undefined);

        const bioWith3y3 = "Hello world " + encode3y3("[#4b4b4b,#d8d8d8]");
        assert.deepEqual(decode3y3ThemeColors(bioWith3y3), [0x4b4b4b, 0xd8d8d8]);
        assert.equal(decode3y3ThemeColors("Plain bio without hidden colors"), undefined);
    });

    it("filters cosmetic categories accurately by user selection", () => {
        const full: PersonalProfileCosmetics = {
            version: 1,
            themeColors: [0x112233, 0x445566],
            accentColor: 0x112233,
            banner: "https://cdn.discordapp.com/banners/1464279455844274188/test.png",
            nameStyle: { font: "8bit", effect: "glow", colors: [0xff007f, 0x00f0ff] },
        };

        const onlyName = filterCosmeticsBySelection(full, {
            theme: false,
            banner: false,
            avatarDecoration: false,
            nameplate: false,
            profileEffect: false,
            profileFrame: false,
            nameStyle: true,
        });

        assert.deepEqual(onlyName, {
            version: 1,
            nameStyle: { font: "8bit", effect: "glow", colors: [0xff007f, 0x00f0ff] },
        });
    });
});

describe("Local cosmetics detection across plugins", () => {
    const ownerId = "1464279455844274188";

    it("detects FakeUserSwitcher overlaySelf uploaded banner, decimal colors, decoration, effect, and frame without flagging fake identity", () => {
        const bigUploadedBanner = "data:image/jpeg;base64," + "A".repeat(20_000);
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            currentUser: { id: ownerId },
            effectiveUser: { id: ownerId },
            effectiveProfile: undefined,
            plugins: {
                FakeUserSwitcher: {
                    enabled: true,
                    spoofActive: true,
                    overlaySelf: true,
                    spoofAvatarDecoration: true,
                    spoofNameplate: true,
                    spoofProfileEffect: true,
                    spoofProfileFrame: true,
                    manualOverlayBannerDataUrl: bigUploadedBanner,
                    manualAccentColor: "4934475",
                    manualAccentColor2: "14211288",
                    manualAvatarDecoration: "a_eclipse_ring",
                    manualAvatarDecorationSkuId: "1234567890",
                    manualNameplateAsset: "nameplates/dark_moon",
                    manualNameplateSkuId: "55555",
                    manualNameplatePalette: "onyx",
                    manualNameplateLabel: "Dark Moon",
                    manualProfileEffectConfig: JSON.stringify({
                        skuId: "effect_99",
                        title: "Eclipse",
                        effects: [{ src: "https://cdn.discordapp.com/assets/profile_effects/eclipse.png", loop: true }],
                    }),
                    manualProfileFrameConfig: JSON.stringify({
                        skuId: "frame_77",
                        label: "Manga Frame",
                        inner_width: 300,
                        layers: [{ src: "https://cdn.discordapp.com/assets/profile_frames/manga.png", zIndex: 3 }],
                    }),
                },
            },
        });

        assert.equal(detected.isFakeIdentityActive, false);
        assert.equal(detected.warnings.length, 0);
        assert.equal(detected.notes.length, 1);
        assert.equal(detected.pendingBannerDataUrl, bigUploadedBanner);
        assert.equal(detected.previewBannerUrl, bigUploadedBanner);
        assert.equal(detected.sources.banner, "FakeUserSwitcher");
        assert.deepEqual(detected.cosmetics.themeColors, [4934475, 14211288]);
        assert.equal(detected.cosmetics.accentColor, 4934475);
        assert.equal(detected.sources.theme, "FakeUserSwitcher");
        assert.deepEqual(detected.cosmetics.avatarDecoration, { asset: "a_eclipse_ring", skuId: "1234567890", animated: true });
        assert.equal(detected.cosmetics.nameplate?.label, "Dark Moon");
        assert.equal(detected.cosmetics.profileEffect?.title, "Eclipse");
        assert.equal(detected.cosmetics.profileFrame?.label, "Manga Frame");
        assert.equal(detected.cosmetics.profileFrame?.layers?.length, 1);
    });

    it("falls back to hydrated real Nitro themeColors in overlaySelf mode when FakeUserSwitcher colors are blank", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            currentUser: { id: ownerId },
            effectiveUser: { id: ownerId },
            effectiveProfile: {
                themeColors: [0x4c4c4c, 0xd9d9d9],
                accentColor: 0x4c4c4c,
            },
            plugins: {
                FakeUserSwitcher: {
                    enabled: true,
                    spoofActive: true,
                    overlaySelf: true,
                    manualAccentColor: "",
                    manualAccentColor2: "",
                },
            },
        });

        assert.equal(detected.isFakeIdentityActive, false);
        assert.deepEqual(detected.cosmetics.themeColors, [0x4c4c4c, 0xd9d9d9]);
        assert.equal(detected.cosmetics.accentColor, 0x4c4c4c);
        assert.equal(detected.sources.theme, "Active Profile");
    });

    it("detects rendered profile colors when the stored profile has no usable colors", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            effectiveProfile: { themeColors: [null, null], accentColor: null },
            displayProfile: { themeColors: [0, 0xaabbcc], accentColor: 0 },
        });

        assert.deepEqual(detected.cosmetics.themeColors, [0, 0xaabbcc]);
        assert.equal(detected.cosmetics.accentColor, 0);
        assert.equal(detected.sources.theme, "Active Profile");
    });

    it("prefers the resolved preview theme over saved Nitro colors", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            effectiveProfile: { themeColors: [0x111111, 0x222222], accentColor: 0x111111 },
            displayProfile: { themeColors: [0x333333, 0x444444] },
            plugins: { FakeProfileThemes: { enabled: true, nitroFirst: false } },
        });

        assert.deepEqual(detected.cosmetics.themeColors, [0x333333, 0x444444]);
        assert.equal(detected.cosmetics.accentColor, 0x111111);
    });

    it("keeps looking past empty or invalid profile fields for a valid stored color", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            effectiveProfile: {
                themeColors: [],
                accentColor: -1,
                userProfile: { theme_colors: ["#123456", "#abc"] },
            },
            effectiveUser: { accent_color: 0 },
        });

        assert.deepEqual(detected.cosmetics.themeColors, [0x123456, 0xaabbcc]);
        assert.equal(detected.cosmetics.accentColor, 0);
    });

    it("does not invent a theme or accent from an uploaded banner with no custom colors", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            displayProfile: { themeColors: [], accentColor: null },
            plugins: {
                FakeUserSwitcher: {
                    enabled: true, overlaySelf: true, spoofActive: true,
                    manualAccentColor: "", manualAccentColor2: "",
                    manualOverlayBannerDataUrl: "data:image/png;base64,AAAA",
                },
            },
        });

        assert.equal(detected.sources.banner, "FakeUserSwitcher");
        assert.equal(detected.sources.theme, undefined);
        assert.equal(detected.cosmetics.themeColors, undefined);
        assert.equal(detected.cosmetics.accentColor, undefined);
    });

    it("can share the avatar-derived palette when no profile colors are set", () => {
        const local = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            displayProfile: { themeColors: [null, null] },
            effectiveProfile: { banner: "https://i.imgur.com/example.png" },
        });
        const detected = withAvatarPalette(local, [[66, 66, 64], [221, 222, 218], [0, 0, 0]]);

        assert.equal(detected.sources.theme, "Avatar palette");
        assert.equal(detected.cosmetics.banner, local.cosmetics.banner);
        assert.deepEqual(filterCosmeticsBySelection(detected.cosmetics, { banner: false, theme: true }), {
            version: 1,
            themeColors: [0x424240, 0xdddeda],
        });
        assert.equal(filterCosmeticsBySelection(detected.cosmetics, { banner: false, theme: false }), null);
    });

    it("does not substitute an avatar palette for a theme, a solid accent, or a spoofed identity", () => {
        const palette = [[66, 66, 64], [221, 222, 218]];
        for (const input of [
            { displayProfile: { themeColors: [0, 0xffffff] } },
            { displayProfile: { accentColor: 0 } },
            { currentUser: { id: "996137713432530976" } },
        ]) {
            const local = detectLocalCosmeticsFromInputs({ realAccountId: ownerId, ...input });
            assert.equal(withAvatarPalette(local, palette), local);
        }
    });

    it("requires two valid RGB swatches for an avatar palette", () => {
        const local = detectLocalCosmeticsFromInputs({ realAccountId: ownerId });
        for (const palette of [null, [], [[0, 0, 0]], [[0, 0, 0], [1, 2, 256]], [[0, 0, 0], [1, 2.5, 3]]]) {
            assert.equal(withAvatarPalette(local, palette), local);
        }
    });

    it("detects FakeProfileThemes 3y3 bio colors, USRBG banner, and NameStyleChanger + TestcordCosmetics", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            currentUser: { id: ownerId },
            effectiveUser: { id: ownerId },
            effectiveProfile: {
                bio: "hi " + encode3y3("[#112233,#445566]"),
            },
            usrbgBannerUrl: "https://usrbg.is-hardly.online/usrbg/v2/" + ownerId,
            plugins: {
                FakeProfileThemes: { enabled: true },
                NameStyleChanger: {
                    enabled: true,
                    font: "sakura",
                    effect: "neon",
                    customColors: true,
                    color1: 0xff007f,
                    color2: 0x00f0ff,
                },
                TestcordCosmetics: {
                    enabled: true,
                    color1: "#8855FF",
                    color2: "#00DDFF",
                },
            },
        });

        assert.deepEqual(detected.cosmetics.themeColors, [0x112233, 0x445566]);
        assert.equal(detected.sources.theme, "FakeProfileThemes");
        assert.equal(detected.cosmetics.banner, "https://usrbg.is-hardly.online/usrbg/v2/" + ownerId);
        assert.equal(detected.sources.banner, "USRBG");
        assert.equal(detected.sources.nameStyle, "NameStyleChanger + TestcordCosmetics");
        assert.deepEqual(detected.cosmetics.nameStyle, {
            font: "sakura",
            effect: "neon",
            colors: [0xff007f, 0x00f0ff],
            chatColor1: "#8855ff",
            chatColor2: "#00ddff",
        });
    });

    it("shares an explicitly selected FakeProfileThemes palette without a 3y3 bio tag", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            effectiveProfile: { bio: "Plain bio" },
            displayProfile: { themeColors: [0x112233, 0x445566], accentColor: 0x112233 },
            plugins: {
                FakeProfileThemes: { enabled: true, testcordThemeColors: { [ownerId]: [0xabcdef, 0] } },
                FakeUserSwitcher: { enabled: true, spoofActive: true, overlaySelf: true, manualAccentColor: "#aabbcc" },
            },
        });

        assert.equal(detected.sources.theme, "FakeProfileThemes");
        assert.deepEqual(filterCosmeticsBySelection(detected.cosmetics, { theme: true }), {
            version: 1,
            themeColors: [0xabcdef, 0],
            accentColor: 0,
        });
        assert.equal(filterCosmeticsBySelection(detected.cosmetics, { theme: false }), null);
    });

    it("ignores unselected, disabled, malformed, or other accounts' FakeProfileThemes palettes", () => {
        const otherId = "996137713432530976";
        const pluginSettings = [
            { enabled: true },
            { enabled: false, testcordThemeColors: { [ownerId]: [0xabcdef, 0] } },
            { enabled: true, testcordThemeColors: { [ownerId]: [0xabcdef, -1] } },
            { enabled: true, testcordThemeColors: { [otherId]: [0xabcdef, 0] } },
        ];

        for (const FakeProfileThemes of pluginSettings) {
            const detected = detectLocalCosmeticsFromInputs({
                realAccountId: ownerId,
                currentUser: { id: otherId },
                plugins: { FakeProfileThemes },
            });

            assert.deepEqual(detected.cosmetics, { version: 1 });
            assert.equal(detected.sources.theme, undefined);
        }
    });

    it("flags isFakeIdentityActive only when identity spoofing (not overlaySelf) is active", () => {
        const detected = detectLocalCosmeticsFromInputs({
            realAccountId: ownerId,
            currentUser: { id: ownerId },
            plugins: {
                FakeUserSwitcher: {
                    enabled: true,
                    spoofActive: true,
                    overlaySelf: false,
                    manualMode: true,
                },
            },
        });
        assert.equal(detected.isFakeIdentityActive, true);
    });
});

describe("Testcord Cosmetics encrypted blob crypto", () => {
    it("round-trips with 2048-byte bucket alignment and enforces user & domain separation", async () => {
        const clientKey = randomBytes(32);
        const ownerId = "1464279455844274188";
        const otherId = "996137713432530976";
        const payload: PersonalProfileCosmetics = {
            version: 1,
            themeColors: [0x8855ff, 0x00ddff],
            nameStyle: { font: "modern", effect: "gradient", colors: [0x8855ff, 0x00ddff] },
        };

        const blob = await encryptProfileCosmeticsBlob(ownerId, payload, clientKey);
        assert.equal(blob[0], 1);
        assert.equal(blob.length, 1 + 12 + 2048 + 16);

        const decrypted = await decryptProfileCosmeticsBlob(ownerId, blob, clientKey);
        assert.deepEqual(parsePersonalCosmetics(decrypted), payload);

        // Cannot decrypt under another user ID
        await assert.rejects(decryptProfileCosmeticsBlob(otherId, blob, clientKey));
        // Cannot cross-decrypt as a badge layout blob (HKDF/AAD domain separation)
        await assert.rejects(decryptBadgeLayoutBlob(ownerId, blob, clientKey));
    });
});

describe("Experimental Testcord API settings tab gating", () => {
    const allTabKeys = [
        "testcord_main",
        "testcord_privacy_security",
        "testcord_plugins",
        "testcord_themes",
        "testcord_badges",
        "testcord_cosmetics",
        "testcord_updater",
    ];

    it("hides Testcord Badges and Testcord Cosmetics by default when experimental API setting is disabled", () => {
        assert.equal(isExperimentalApiTabKey("testcord_badges"), true);
        assert.equal(isExperimentalApiTabKey("testcord_cosmetics"), true);
        assert.equal(EXPERIMENTAL_API_TAB_KEYS.size, 2);

        const defaultVisible = resolveVisibleTestcordTabs(allTabKeys, undefined, new Set(), false);
        assert.equal(defaultVisible.includes("testcord_badges"), false);
        assert.equal(defaultVisible.includes("testcord_cosmetics"), false);
        assert.equal(defaultVisible.includes("testcord_plugins"), true);

        // Even if an older config previously stored testcord_badges as visible, disabling experimental hides it.
        const previouslyStored = resolveVisibleTestcordTabs(
            allTabKeys,
            ["testcord_main", "testcord_plugins", "testcord_badges", "testcord_cosmetics"],
            new Set(allTabKeys),
            false
        );
        assert.equal(previouslyStored.includes("testcord_badges"), false);
        assert.equal(previouslyStored.includes("testcord_cosmetics"), false);
    });

    it("unhides both Testcord Badges and Testcord Cosmetics when experimental API setting is enabled", () => {
        const enabledDefault = resolveVisibleTestcordTabs(allTabKeys, undefined, new Set(), true);
        assert.equal(enabledDefault.includes("testcord_badges"), true);
        assert.equal(enabledDefault.includes("testcord_cosmetics"), true);

        // If user edited unrelated tabs while experimental was off, experimental keys were not marked known
        // and therefore unhide automatically when experimental is turned on.
        const enabledAfterNonExpEdit = resolveVisibleTestcordTabs(
            allTabKeys,
            ["testcord_main", "testcord_plugins"],
            new Set(["testcord_main", "testcord_privacy_security", "testcord_plugins", "testcord_themes", "testcord_updater"]),
            true
        );
        assert.equal(enabledAfterNonExpEdit.includes("testcord_badges"), true);
        assert.equal(enabledAfterNonExpEdit.includes("testcord_cosmetics"), true);
        assert.equal(enabledAfterNonExpEdit.includes("testcord_themes"), false);
    });
});
