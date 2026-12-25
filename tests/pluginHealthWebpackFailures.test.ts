/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PluginHealth } from "../src/api/PluginHealth.ts";

test("recordWebpackFailure attributes to active plugin and collapses duplicates", () => {
    const plugin = "TestPlugin_WebpackFailure";
    PluginHealth.clear(plugin);
    PluginHealth.setActivePluginProvider(() => plugin);

    try {
        const err1 = new Error("webpack.findStore found no module");
        const err2 = new Error("webpack.findStore found no module");
        const err3 = new Error("webpack.findByCode found no module");

        PluginHealth.recordWebpackFailure("findStore", ["MissingStore"], err1);
        PluginHealth.recordWebpackFailure("findStore", ["MissingStore"], err2);
        PluginHealth.recordWebpackFailure("findByCode", [/foo\s+bar/], err3);

        const entry = PluginHealth.get(plugin);
        assert.ok(entry, "Expected health entry for active plugin");
        assert.equal(entry.runtimeErrors.length, 2, "Duplicate webpack miss should collapse");
        assert.equal(entry.runtimeErrors[0].source, "webpack.findStore");
        assert.match(entry.runtimeErrors[0].error, /webpack\.findStore found no module \("MissingStore"\)/);
        assert.equal(entry.runtimeErrors[1].source, "webpack.findByCode");
        assert.match(entry.runtimeErrors[1].error, /webpack\.findByCode found no module \(\/foo\\s\+bar\/\)/);
    } finally {
        PluginHealth.setActivePluginProvider(null);
        PluginHealth.clear(plugin);
    }
});

test("recordWebpackFailure falls back to stack attribution and Unknown source", () => {
    PluginHealth.setActivePluginProvider(null);
    PluginHealth.clear("MyCustomPlugin");
    PluginHealth.clear("Unknown source");

    const withPluginStack = new Error("webpack.findStore found no module");
    withPluginStack.stack = "Error: webpack.findStore found no module\n    at foo (src/testcordplugins/MyCustomPlugin/index.tsx:10:5)";
    PluginHealth.recordWebpackFailure("findStore", ["GhostStore"], withPluginStack);

    assert.equal(PluginHealth.get("MyCustomPlugin")?.runtimeErrors.length, 1);

    const unattributed = new Error("webpack.find found no module");
    unattributed.stack = "Error: webpack.find found no module\n    at bar (file:///VencordRenderer:1:100)";
    PluginHealth.recordWebpackFailure("find", [function customFilter() { return false; }], unattributed);

    const unknownErrors = PluginHealth.get("Unknown source")?.runtimeErrors ?? [];
    assert.ok(unknownErrors.some(e => e.source === "webpack.find" && e.error.includes("customFilter")));

    PluginHealth.clear("MyCustomPlugin");
    PluginHealth.clear("Unknown source");
});

test("PrettyNotifications defers option labels and avoids eager findStore", () => {
    const stringsSrc = readFileSync(new URL("../src/testcordplugins/PrettyNotifications.desktop/strings.ts", import.meta.url), "utf8");
    const indexSrc = readFileSync(new URL("../src/testcordplugins/PrettyNotifications.desktop/index.tsx", import.meta.url), "utf8");

    assert.doesNotMatch(stringsSrc, /findStore\(/);
    assert.match(stringsSrc, /LocaleStore/);
    assert.doesNotMatch(indexSrc, /\{\s*label:\s*t\(/);
    assert.match(indexSrc, /\{\s*get label\(\)\s*\{\s*return t\(/);
});

test("webpack.ts reports hard misses to PluginHealth and keeps initLibdiscoreCache indirect", () => {
    const webpackSrc = readFileSync(new URL("../src/webpack/webpack.ts", import.meta.url), "utf8");
    assert.match(webpackSrc, /PluginHealth\.recordWebpackFailure\(method,\s*filter,\s*err\)/);
    assert.match(webpackSrc, /find\(filters\.byCode\("libdiscoreWasm is not initialized"\),\s*\{\s*isIndirect:\s*true\s*\}\)/);
});
