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

test("Pretty Notifications loads before Discord's locale store and follows it once ready", () => {
    let localeStore = null;
    let earlyLookups = 0;
    const imports = {
        "@api/Settings": { definePluginSettings: options => options },
        "@utils/Logger": { Logger: class { } },
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: {} },
        "@webpack": {
            filters: { byProps() { } },
            findStore() {
                earlyLookups++;
                throw new Error("webpack.findStore found no module");
            }
        },
        "@webpack/common": { get LocaleStore() { return localeStore; } },
        "./shared": {}
    };
    const load = (file, loader) => {
        const source = readFileSync(new URL(file, import.meta.url), "utf8");
        const module = { exports: {} };
        runInNewContext(transformSync(source, { loader, format: "cjs" }).code, {
            module,
            exports: module.exports,
            require(id) {
                assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
                return imports[id];
            },
            navigator: { language: "de-DE" },
            VencordNative: { pluginHelpers: {} }
        }, { filename: file });
        return module.exports;
    };

    const { t } = imports["./strings"] = load("./strings.ts", "ts");
    const { settings } = load("./index.tsx", "tsx").default;
    assert.equal(earlyLookups, 0, "plugin evaluation must not eagerly search for the locale store");
    assert.equal(settings.corner.options[0].label, "Unten rechts");

    localeStore = { locale: "fr-FR" };
    assert.equal(settings.corner.options[0].label, "En bas à droite");
    assert.equal(t("settings.corner"), "Coin");

    localeStore.locale = "zz-ZZ";
    assert.equal(t("label.placeholder", { name: "Sam" }), "Reply to Sam");
    assert.equal(earlyLookups, 0);
});
