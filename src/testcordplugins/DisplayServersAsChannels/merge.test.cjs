/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { test } = require("node:test");
const root = path.resolve(__dirname, "../../..");
function load(file, mocks, globals = {}) {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(path.join(root, file), "utf8"), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, require: name => { assert.ok(Object.hasOwn(mocks, name), name); return mocks[name]; }, structuredClone, console, ...globals });
    return module.exports;
}

test("server-list merge preserves old settings and starts exactly one original renderer", () => {
    for (const input of [{ DisplayServersAsChannels: { enabled: true, serverListWidth: 280 } }, { ServerLabels: { enabled: true, fontSize: 18 } }, { DisplayServersAsChannels: { enabled: true }, ServerLabels: { enabled: true } }]) {
        const configurations = structuredClone(input);
        const before = JSON.stringify(configurations);
        const starts = [], stops = [];
        const defineSettings = def => {
            const setting = { def, use() {}, pluginName: "" };
            const store = new Proxy({}, {
                get(_, key) {
                    const config = configurations[setting.pluginName] ??= {};
                    return config[key] ?? def[key]?.default ?? def[key]?.options?.find(o => o.default)?.value;
                },
                set(_, key, value) { (configurations[setting.pluginName] ??= {})[key] = value; return true; }
            });
            return Object.assign(setting, { plain: store, store });
        };
        const types = { __esModule: true, default: value => value, OptionType: { SELECT: "select", BOOLEAN: "boolean", NUMBER: "number" } };
        const helper = load("src/utils/mergedPluginSettings.ts", {});
        const merged = load("src/utils/mergedPlugins.tsx", {
            "@api/PluginManager": { startPlugin(p) { starts.push(p.name); p.started = true; return true; }, stopPlugin(p) { stops.push(p.name); p.started = false; }, subscribePluginFluxEvents() {} },
            "@api/Settings": { definePluginSettings: defineSettings, SettingsStore: { plain: { plugins: configurations }, markAsChanged() {} } },
            "@components/ErrorBoundary": { __esModule: true, default: { wrap: fn => fn } }, "@utils/Logger": { Logger: class { error() {} } }, "@utils/types": types,
            "@webpack/common": { FluxDispatcher: {}, React: {} }, "./mergedPluginSettings": helper
        }, { IS_REPORTER: false });
        const rows = { name: "DisplayServersAsChannels", authors: [], settings: defineSettings({ serverListWidth: { type: "number", default: 240 } }) };
        const labels = { name: "ServerLabels", authors: [], settings: defineSettings({ fontSize: { type: "number", default: 14 } }) };
        const plugin = load("src/testcordplugins/DisplayServersAsChannels/index.tsx", { "@utils/mergedPlugins": merged, "@utils/types": types, "./rows": { __esModule: true, default: rows }, "./labels": { __esModule: true, default: labels } }).default;
        const config = configurations.DisplayServersAsChannels;
        assert.equal(JSON.stringify(config.previousPluginSettings.DisplayServersAsChannels), JSON.stringify(input.DisplayServersAsChannels ?? {}));
        assert.equal(JSON.stringify(config.previousPluginSettings.ServerLabels), JSON.stringify(input.ServerLabels ?? {}));
        if (input.ServerLabels?.fontSize) assert.equal(config.labels_fontSize, 18);
        if (input.DisplayServersAsChannels?.serverListWidth) assert.equal(config.serverListWidth, 280);
        plugin.start(); assert.equal(starts.length, 1, before);
        assert.equal(starts[0], input.DisplayServersAsChannels?.enabled ? "DisplayServersAsChannels" : "ServerLabels");
        plugin.stop(); assert.equal(stops.length, 1);
        assert.equal(helper.isMergedFeatureEnabled(config, "current") && helper.isMergedFeatureEnabled(config, "labels"), false);
    }
});
