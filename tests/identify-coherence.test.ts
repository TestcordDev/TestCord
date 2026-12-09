/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../src/testcordplugins/PlatformEmulator/index.tsx", import.meta.url), "utf8");

function members(names: string[]) {
    const sandbox: Record<string, any> = {
        IS_WEB: false,
        settings: { store: { plateforme: "windows", aggressiveSpoofing: false, aggressiveLevel: "medium" } },
        OptionType: { SELECT: "SELECT", BOOLEAN: "BOOLEAN" },
        sendBotMessage: () => { },
        Notice: { Warning: () => null }
    };
    // esbuild's CJS interop puts the whole module under `default` unless __esModule is set,
    // so the plugin factory has to be the module object itself.
    const types = Object.assign((plugin: any) => plugin, { OptionType: sandbox.OptionType });
    const code = transformSync(source, { loader: "tsx", format: "cjs" }).code;
    const module = { exports: {} };
    runInNewContext(code, {
        module, exports: module.exports, console,
        require: (id: string) => {
            if (id === "@api/Settings") return { definePluginSettings: (def: any) => ({ store: sandbox.settings.store, def }) };
            if (id === "@utils/types") return types;
            if (id === "@api/Commands/commandHelpers") return { sendBotMessage: sandbox.sendBotMessage };
            if (id === "@components/Notice") return { Notice: sandbox.Notice };
            if (id === "@utils/constants") return { TestcordDevs: {} };
            if (id === "@webpack") return { findByProps: () => ({}) };
            return {};
        },
        IS_WEB: false
    });
    const plugin: any = module.exports.default ?? module.exports;
    return { plugin, store: sandbox.settings.store };
}

// A desktop client identifying as a console/mobile build is what Discord's risk system
// treats as a stolen session (forced password reset). Spoofing must stay inside the host
// family, and it must never invent a client build number / release channel.
test("PlatformEmulator never contradicts the running client in IDENTIFY", () => {
    const { plugin, store } = members([]);

    for (const platform of ["playstation", "xbox", "vr", "android", "mobile", "web"]) {
        store.plateforme = platform;
        assert.equal(JSON.stringify(plugin.getData()), "{}", `${platform} must not rewrite IDENTIFY on desktop`);
        store.aggressiveSpoofing = true;
        assert.equal(JSON.stringify(plugin.getIdentifyOverrides()), "{}", `${platform} aggressive overrides must be suppressed`);
    }

    store.plateforme = "windows";
    store.aggressiveSpoofing = false;
    assert.equal(plugin.getData().os, "Windows");
    assert.equal(JSON.stringify(plugin.getIdentifyOverrides()), "{}");

    store.aggressiveSpoofing = true;
    store.aggressiveLevel = "high";
    const overrides = plugin.getIdentifyOverrides();
    assert.equal(overrides.os_version !== undefined, true);
    for (const forbidden of ["client_version", "client_build_number", "release_channel"]) {
        assert.equal(forbidden in overrides, false, `${forbidden} must never be spoofed`);
    }
});
