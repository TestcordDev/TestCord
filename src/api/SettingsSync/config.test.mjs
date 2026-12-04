/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { transformSync } from "esbuild";

const OptionType = { STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 };
const plugins = {
    Example: { id: "Example", name: "Example display", aliases: ["OldExample"], settings: { def: {
        count: { type: OptionType.NUMBER, min: 0, max: 10, isValid(value) { return this.store.count === value && this.plain.count === value; } },
        enabledOption: { type: OptionType.BOOLEAN },
        choice: { type: OptionType.SELECT, options: [{ value: "dark" }, { value: "light" }] },
        text: { type: OptionType.STRING },
        apiKey: { type: OptionType.STRING },
        api_key: { type: OptionType.SELECT, options: [{ value: "hidden-secret" }] },
        hiddenValue: { type: OptionType.NUMBER, hidden: true },
        custom: { type: OptionType.CUSTOM },
        endpoint: { type: OptionType.STRING },
        nested: { type: OptionType.CUSTOM }
    } } },
    Disabled: { name: "Disabled" },
    TestcordHelper: { name: "TestcordHelper" },
    Core: { name: "Core", required: true }
};
const backing = new Map();
let failBackup = false;
let backupGate;
let beforeBackup;
const writes = [];
let failWrite = false;
const defaultConfig = () => ({
    plugins: {
        Example: { enabled: true, count: 1, enabledOption: true, choice: "dark", text: "password=hidden-text", apiKey: "hidden-key", api_key: "hidden-secret", hiddenValue: 1234567, endpoint: "http://127.0.0.1/private", nested: [[{ token: "deep-token", password: "deep-password", array: [["https://private.local/secret"]] }]], custom: { cookie: "cookie-value" } },
        Disabled: { enabled: false, isFavorite: true, saved: { settings: "keep-unselected" } },
        TestcordHelper: { enabled: true, configFolder: "per-client", customConfigDir: "my-private-dir" },
        Removed: { enabled: false, retained: "removed-value" },
        Core: { enabled: true }
    },
    cloud: { authenticated: true, url: "https://private.example/api", settingsSync: false, settingsSyncVersion: 1 },
    notifications: { timeout: 5000 },
    uiElements: { chatBarButtons: {}, messagePopoverButtons: {} },
    separateSettingsByClient: true,
    customConfigDir: "legacy-private",
    useQuickCss: true,
    themeLinks: ["https://private.local/theme?token=theme-secret"]
});
const native = { settings: {
    get: () => structuredClone(settingsApi.PlainSettings),
    set: async next => {
        if (failWrite) throw new Error("fake native failed");
        writes.push(structuredClone(next));
    }
}, quickCss: { get: async () => "private css", set: async () => assert.fail("CSS must not change") } };
const datastore = {
    async set(key, value) {
        beforeBackup?.();
        if (backupGate) await backupGate;
        if (failBackup) throw new Error("fake backup failed");
        backing.set(key, structuredClone(value));
    },
    async get(key) { return structuredClone(backing.get(key)); },
    async keys() { return [...backing.keys()]; }
};
let settingsApi;
Object.defineProperties(plugins.Example.settings, {
    store: { get: () => { assert.fail("Validation must not read live plugin settings through a getter"); } },
    plain: { get: () => { assert.fail("Validation must use draft plain settings"); } }
});
const cache = new Map();
function load(relative) {
    if (cache.has(relative)) return cache.get(relative);
    const source = readFileSync(new URL(relative, import.meta.url), "utf8");
    const compiled = transformSync(source, { loader: "ts", format: "cjs", target: "es2022" }).code;
    const module = { exports: {} };
    const require = id => {
        if (id === "@api/Settings") return settingsApi;
        if (id === "@api/DataStore") return datastore;
        if (id === "@utils/pluginIds") return load("../../utils/pluginIds.ts");
        if (id === "@utils/types") return { OptionType };
        if (id === "~plugins") return plugins;
        if (id === "./config") return load("./config.ts");
        if (id === "./offline") return load("./offline.ts");
        if (id === "..") return { DataStore: datastore };
        if (id === "@utils/Logger") return { Logger: class { warn() {} } };
        if (id === "@utils/web") return {};
        if (id === "@webpack/common") return {};
        throw new Error(`Unexpected fixture dependency: ${id}`);
    };
    vm.runInNewContext(compiled, { module, exports: module.exports, require, VencordNative: native, crypto: webcrypto, TextEncoder, structuredClone, File }, { filename: relative });
    cache.set(relative, module.exports);
    return module.exports;
}
const { SettingsStore } = load("../../shared/SettingsStore.ts");
function reset() {
    const plain = defaultConfig();
    const store = new SettingsStore(plain, { readOnly: true });
    settingsApi ??= {};
    Object.assign(settingsApi, { PlainSettings: plain, Settings: store.store, SettingsStore: store });
    failBackup = false;
    failWrite = false;
    beforeBackup = undefined;
    backupGate = undefined;
    writes.length = 0;
    backing.clear();
}
reset();
const config = load("./config.ts");
const shared = load("./sharedConfig.ts");
function draftCount(count) {
    const next = JSON.parse(config.configText());
    next.plugins.Example.count = count;
    return JSON.stringify(next);
}

for (const bad of ["null", "[]", "{", '{"plugins":[],"cloud":{}}', '{"plugins":{"x":{"enabled":"yes"}},"cloud":{}}', '{"plugins":{},"cloud":{},"constructor":{}}', '{"plugins":{"x":{"enabled":false,"nested":[{"__proto__":{"polluted":true}}]}},"cloud":{}}']) {
    assert.throws(() => config.validateConfig(bad));
}
assert.throws(() => config.validateConfig(draftCount(-1)), /invalid value/);
const prefs = JSON.parse(config.configText());
prefs.plugins.TestcordHelper.customConfigDir = "other";
assert.throws(() => config.validateConfig(JSON.stringify(prefs)), /config folder/);
let deep = {};
for (let i = 0; i < 70; i++) deep = [deep];
assert.throws(() => config.parseJson(JSON.stringify({ deep })), /64 levels/);
console.log("PASS invalid JSON, unsafe/deep arrays, schema and config preference validation");

const oldBase = config.configSnapshot();
const oldDraft = draftCount(2);
settingsApi.Settings.plugins.Example.count = 3;
await assert.rejects(config.applyConfig(oldDraft, oldBase, "stale"), /changed elsewhere/);
assert.equal(backing.size, 0);
assert.equal(writes.length, 0);
assert.equal(settingsApi.PlainSettings.plugins.Example.count, 3);
console.log("PASS stale apply refuses backup and overwrite");

reset();
failBackup = true;
const beforeFailure = config.configText();
await assert.rejects(config.applyConfig(draftCount(2), config.configSnapshot(), "backup failure"), /fake backup failed/);
assert.equal(config.configText(), beforeFailure);
assert.equal(writes.length, 0);
console.log("PASS backup failure leaves live settings and native writes untouched");

reset();
let release;
backupGate = new Promise(resolve => { release = resolve; });
const prior = config.configText();
const pending = config.applyConfig(draftCount(2), config.configSnapshot(), "ordered recovery");
assert.equal(config.configText(), prior);
assert.equal(writes.length, 0);
assert.equal(backing.size, 0);
release();
const copy = await pending;
assert.equal(backing.get(copy.id).text, prior);
assert.equal(settingsApi.PlainSettings.plugins.Example.count, 2);
assert.equal(writes.length, 1);
assert.equal((await config.listRecoveryCopies()).length, 1);
assert.equal((await config.loadRecoveryCopy(copy.id)).text, prior);
console.log("PASS awaited full-config recovery commits before mutation and named restore loads exact content");

reset();
const changingBase = config.configSnapshot();
beforeBackup = () => { settingsApi.Settings.plugins.Example.count = 4; };
await assert.rejects(config.applyConfig(draftCount(2), changingBase, "race"), /changed elsewhere/);
assert.equal(settingsApi.PlainSettings.plugins.Example.count, 4);
assert.equal(writes.length, 0);
assert.equal(backing.size, 1);
console.log("PASS change during backup refuses overwrite and retains recovery copy");

reset();
const timestampBase = config.configSnapshot();
settingsApi.PlainSettings.cloud.settingsSyncVersion++;
assert.equal(config.configSnapshot(), timestampBase);
const rollback = config.configText();
failWrite = true;
await assert.rejects(config.applyConfig(draftCount(2), timestampBase, "write failure"), /Previous values were restored/);
assert.equal(config.configText(), rollback);
assert.equal(backing.size, 1);
assert.equal(writes.length, 0);
console.log("PASS timestamp-only changes do not conflict; native failure restores values with recovery retained");

reset();
const cancelled = config.applyConfig(draftCount(2), config.configSnapshot(), "cancelled", () => false);
await assert.rejects(cancelled, /preview was closed/);
assert.equal(backing.size, 0);
assert.equal(writes.length, 0);
const original = config.parseConfig(config.configText());
const candidates = config.cleanupCandidates(original);
const aliased = structuredClone(original);
aliased.plugins.Example.enabled = false;
aliased.plugins.OldExample = { enabled: true };
assert.equal(config.cleanupCandidates(aliased).some(value => value.name === "Example"), false);
assert.equal(candidates.some(value => value.name === "Disabled"), true);
assert.equal(candidates.some(value => value.name === "TestcordHelper"), false);
const cleaned = config.cleanConfig(original, ["Disabled", "Removed", "Core"]);
assert.deepEqual(JSON.parse(JSON.stringify(cleaned.plugins.Disabled)), { enabled: false, isFavorite: true });
assert.equal("Removed" in cleaned.plugins, false);
assert.equal(cleaned.plugins.Core.enabled, true);
assert.equal(JSON.stringify(cleaned.plugins.Example), JSON.stringify(original.plugins.Example));
assert.equal(JSON.stringify(config.cleanConfig(original, ["Removed"]).plugins.Disabled), JSON.stringify(original.plugins.Disabled));
let disabledLeafChanges = 0;
settingsApi.SettingsStore.addChangeListener("plugins.Disabled.saved", () => { disabledLeafChanges++; });
await config.applyConfig(JSON.stringify(cleaned), config.configSnapshot(), "selected cleanup");
assert.equal(settingsApi.PlainSettings.plugins.Disabled.enabled, false);
assert.equal(disabledLeafChanges, 0);
assert.deepEqual(Object.keys(settingsApi.PlainSettings.plugins.Disabled).sort(), ["enabled", "isFavorite"]);
assert.equal(JSON.parse([...backing.values()][0].text).plugins.Disabled.saved.settings, "keep-unselected");
console.log("PASS cancelled apply and selective cleanup preserve disabled state, unselected data and prechange recovery");

reset();
const outgoing = await shared.createSharedConfig();
for (const secret of ["hidden-text", "hidden-key", "hidden-secret", "deep-token", "deep-password", "private.local", "cookie-value", "127.0.0.1", "my-private-dir", "legacy-private", "private.example", "theme-secret", "1234567"]) assert.equal(outgoing.includes(secret), false, secret);
const attachment = await shared.createSharedConfigAttachment();
assert.equal(attachment.name, "testcord-config.json");
assert.equal(shared.isSharedConfigAttachment({ filename: attachment.name, size: attachment.size }), true);
assert.equal(shared.isSharedConfigAttachment({ filename: "other.json", size: 42 }), false);
assert.equal(shared.isSharedConfigAttachment({ filename: attachment.name, size: 6 * 1024 * 1024 }), false);
assert.equal(JSON.parse(outgoing).settings.plugins.Example.count, 1);
assert.equal(JSON.parse(outgoing).settings.plugins.Example.nested, undefined);
assert.equal(writes.length, 0);
console.log("PASS actual export host generates sanitized attachment and strips secrets including deep nested arrays");

for (const bad of ["null", "[]", "{}", '{"format":"testcord-shared-config","version":1,"settings":{"plugins":{"Example":null}}}', '{"format":"testcord-shared-config","version":1,"settings":{"plugins":{"Example":{"enabled":"yes"}}}}']) assert.throws(() => shared.previewSharedConfig(bad));
const malicious = JSON.parse(outgoing);
malicious.settings.plugins.Example = { enabled: false, count: 5, apiKey: "replace-secret", nested: [[{ token: "replace-deep-secret" }]], endpoint: "http://private.lan" };
malicious.settings.plugins.TestcordHelper = { enabled: false, configFolder: "shared", customConfigDir: "replace-dir" };
malicious.settings.cloud = { url: "https://evil.local" };
const preview = shared.previewSharedConfig(JSON.stringify(malicious));
assert.equal(preview.sharedText.includes("hidden-key"), false);
assert.equal(preview.sharedText.includes("deep-token"), false);
assert.equal(preview.sharedText.includes("replace-secret"), false);
assert.equal(writes.length, 0);
assert.equal(backing.size, 0);
const parsedPreview = JSON.parse(preview.sharedText);
assert.equal(parsedPreview.plugins.Example.apiKey, undefined);
assert.equal(parsedPreview.plugins.Example.nested, undefined);
assert.equal(parsedPreview.plugins.TestcordHelper.customConfigDir, undefined);
assert.equal(parsedPreview.cloud, undefined);
preview.text = JSON.stringify({ plugins: { Example: { enabled: true, apiKey: "must-not-apply" } }, cloud: {} });
await shared.applySharedConfig(preview);
assert.equal(settingsApi.PlainSettings.plugins.Example.count, 5);
assert.equal(settingsApi.PlainSettings.plugins.Example.enabled, false);
assert.equal(settingsApi.PlainSettings.plugins.Example.apiKey, "hidden-key");
assert.equal(settingsApi.PlainSettings.plugins.Disabled.saved.settings, "keep-unselected");
assert.equal(settingsApi.PlainSettings.plugins.TestcordHelper.configFolder, "per-client");
assert.equal(writes.length, 1);
await assert.rejects(shared.applySharedConfig(preview), /changed elsewhere/);
console.log("PASS invalid shared import rejection, no-write preview, filtered explicit apply and stale shared preview refusal");
console.log("SettingsSync actual-source fixtures OK (fake settings/native/DataStore only)");
