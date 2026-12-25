/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import type * as TestcordIcons from "../src/utils/testcordIcons.ts";
import { loadModule } from "./updaterHarness.ts";

function loadIcons(isWeb: boolean) {
    return loadModule<typeof TestcordIcons>("utils/testcordIcons.ts", {
        "@utils/misc": {
            isEquicordPluginDev: () => false,
            isTestcordPluginDev: () => false
        },
        "file://../../browser/TestCordLogo.png?base64": "NEW_LOGO_B64",
        "file://../../browser/TestCordLogo_Legacy.webp?base64": "LEGACY_LOGO_B64",
        "file://../../browser/donate.webp?base64": "NEW_DONATE_B64",
        "file://../../browser/Testcord_PluginIcon.png?base64": "NEW_PLUGIN_B64",
        "file://../../browser/Modified_Vencord_PluginIcon.png?base64": "MOD_VC_B64",
        "file://../../browser/Equicord_Testcord_Modified_PluginIcon.png?base64": "MOD_EQ_TC_B64",
        "file://../../browser/Vencord_Testcord_Modified_PluginIcon.png?base64": "MOD_VC_TC_B64",
        "file://../../browser/Equicord_Vencord_Testcord_Modified_PluginIcon.png?base64": "MOD_EQ_VC_TC_B64"
    }, {
        IS_WEB: isWeb,
        IS_EXTENSION: false,
        IS_USERSCRIPT: false
    });
}

test("desktop icon helpers separate main logo from plugin icon and revert both in legacy mode", () => {
    const icons = loadIcons(false);

    assert.equal(icons.getTestcordLogoUrl(false), "vencord:///assets/TestCordLogo.png?v=3");
    assert.equal(icons.getTestcordDonateImageUrl(false), "vencord:///assets/donate.webp?v=3");
    assert.equal(icons.getTestcordPluginIconUrl(false), "vencord:///assets/Testcord_PluginIcon.png?v=3");
    assert.notEqual(icons.getTestcordLogoUrl(false), icons.getTestcordPluginIconUrl(false));

    assert.equal(icons.getTestcordLogoUrl(true), "vencord:///assets/TestCordLogo_Legacy.webp");
    assert.equal(icons.getTestcordDonateImageUrl(true), "vencord:///assets/TestCordLogo_Legacy.webp");
    assert.equal(icons.getTestcordPluginIconUrl(true), "vencord:///assets/TestCordLogo_Legacy.webp");
});

test("web icon helpers use base64 data URLs and revert all icons in legacy mode", () => {
    const icons = loadIcons(true);

    assert.equal(icons.getTestcordLogoUrl(false), "data:image/png;base64,NEW_LOGO_B64");
    assert.equal(icons.getTestcordDonateImageUrl(false), "data:image/webp;base64,NEW_DONATE_B64");
    assert.equal(icons.getTestcordPluginIconUrl(false), "data:image/png;base64,NEW_PLUGIN_B64");

    assert.equal(icons.getTestcordLogoUrl(true), "data:image/webp;base64,LEGACY_LOGO_B64");
    assert.equal(icons.getTestcordDonateImageUrl(true), "data:image/webp;base64,LEGACY_LOGO_B64");
    assert.equal(icons.getTestcordPluginIconUrl(true), "data:image/webp;base64,LEGACY_LOGO_B64");
});

test("newly Testcord-modified Vencord and Equicord plugins resolve to modified icons", () => {
    const icons = loadIcons(false);

    const eqPlugin = { name: "MusicControls", description: "", authors: [] } as any;
    assert.equal(icons.isTestcordModified(eqPlugin, "src/equicordplugins/musicControls"), true);
    assert.equal(icons.getTestcordModifiedDetails(eqPlugin, "src/equicordplugins/musicControls").src, icons.EquicordTestcordModifiedIconUrl);

    const vcPlugin = { name: "FakeNitro", description: "", authors: [] } as any;
    assert.equal(icons.isTestcordModified(vcPlugin, "src/plugins/fakeNitro"), true);
    assert.equal(icons.getTestcordModifiedDetails(vcPlugin, "src/plugins/fakeNitro").src, icons.VencordTestcordModifiedIconUrl);

    const eqVcPlugin = { name: "WhoReacted", description: "", authors: [], isModified: true } as any;
    assert.equal(icons.isTestcordModified(eqVcPlugin, "src/plugins/whoReacted"), true);
    assert.equal(icons.getTestcordModifiedDetails(eqVcPlugin, "src/plugins/whoReacted").src, icons.EquicordVencordTestcordModifiedIconUrl);

    const renamedEqPlugin = { name: "FavoriteAnything", description: "", authors: [] } as any;
    assert.equal(icons.isTestcordModified(renamedEqPlugin, "src/equicordplugins/favoriteAnything"), true);
    assert.equal(icons.isTestcordModified({ name: "MoreStickers", description: "", authors: [] } as any, "src/equicordplugins/moreStickers.desktop"), true);

    const unmodifiedPlugin = { name: "Animalese", description: "", authors: [] } as any;
    assert.equal(icons.isTestcordModified(unmodifiedPlugin, "src/equicordplugins/animalese"), false);
});
