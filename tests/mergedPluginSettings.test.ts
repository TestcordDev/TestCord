/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { featureSettingKey, featureToggleKey, isMergedFeatureEnabled, migrateMergedPluginSettings, PluginConfiguration } from "../src/utils/mergedPluginSettings.ts";

const features = [
    { key: "current", id: "AutoDeleter", name: "AutoDeleter" },
    { key: "timed", id: "timeDelete", name: "TimeDelete" },
    { key: "dm", id: "AutoDeleteDMs", name: "AutoDeleteDMs" }
];

test("Migrating an enabled old plugin enables the survivor without activating other engines", () => {
    const configurations: Record<string, PluginConfiguration> = {
        AutoDeleter: { enabled: false, defaultDelay: 500 },
        timeDelete: { enabled: true, delaySeconds: 27, isActive: true }
    };
    assert.equal(migrateMergedPluginSettings(configurations, "AutoDeleter", features), true);
    const merged = configurations.AutoDeleter;
    assert.equal(merged.enabled, true);
    assert.equal(merged.mergeFeature_current, false);
    assert.equal(merged.mergeFeature_timed, true);
    assert.equal(merged.mergeFeature_dm, false);
    assert.equal(merged.defaultDelay, 500);
    assert.equal(merged.timed_delaySeconds, 27);
    assert.equal(merged.timed_isActive, true);
    assert.equal(isMergedFeatureEnabled(merged, "timed"), true);
    assert.equal(isMergedFeatureEnabled(merged, "current"), false);
});

test("Old settings with the same names remain independent and custom setup preserves both enabled features", () => {
    const configurations: Record<string, PluginConfiguration> = {
        AutoDeleter: { enabled: true, delay: 15 },
        timeDelete: { enabled: true, delay: 5, isFavorite: true }
    };
    migrateMergedPluginSettings(configurations, "AutoDeleter", features);
    const merged = configurations.AutoDeleter;
    assert.equal(merged.delay, 15);
    assert.equal(merged.timed_delay, 5);
    assert.equal(merged.isFavorite, true);
    assert.equal(isMergedFeatureEnabled(merged, "current"), true);
    assert.equal(isMergedFeatureEnabled(merged, "timed"), true);
});

test("An exact old behavior selection disables all other feature sets without changing their settings", () => {
    const configuration = { mergeBehavior: "dm", mergeFeature_current: true, mergeFeature_timed: true, mergeFeature_dm: false };
    assert.equal(isMergedFeatureEnabled(configuration, "dm"), true);
    assert.equal(isMergedFeatureEnabled(configuration, "timed"), false);
    assert.equal(isMergedFeatureEnabled(configuration, "current"), false);
    configuration.mergeBehavior = "custom";
    assert.equal(isMergedFeatureEnabled(configuration, "current"), true);
    assert.equal(isMergedFeatureEnabled(configuration, "dm"), false);
});

test("Migration does not re-enable disabled plugins and gives fresh installations a usable canonical feature", () => {
    for (const configurations of [{}, { AutoDeleter: { enabled: false }, timeDelete: { enabled: false } }] as Record<string, PluginConfiguration>[]) {
        migrateMergedPluginSettings(configurations, "AutoDeleter", features);
        assert.equal(configurations.AutoDeleter.enabled, false);
        assert.equal(configurations.AutoDeleter.mergeFeature_current, true);
        assert.equal(configurations.AutoDeleter.mergeFeature_timed, false);
    }
});

test("Old display-name settings are migrated when the original stable id differs", () => {
    const configurations: Record<string, PluginConfiguration> = { TimeDelete: { enabled: true, delaySeconds: 12 } };
    migrateMergedPluginSettings(configurations, "AutoDeleter", features);
    assert.equal(configurations.AutoDeleter.timed_delaySeconds, 12);
    assert.equal(configurations.AutoDeleter.mergeFeature_timed, true);
});

test("Repeated migration preserves later user changes and original configurations have independent backups", () => {
    const configurations: Record<string, PluginConfiguration> = {
        timeDelete: { enabled: true, rules: [{ delay: 10 }] }
    };
    migrateMergedPluginSettings(configurations, "AutoDeleter", features);
    configurations.AutoDeleter.mergeBehavior = "dm";
    configurations.AutoDeleter.timed_delaySeconds = 50;
    assert.equal(migrateMergedPluginSettings(configurations, "AutoDeleter", features), false);
    assert.equal(configurations.AutoDeleter.mergeBehavior, "dm");
    assert.equal(configurations.AutoDeleter.timed_delaySeconds, 50);
    assert.notEqual(configurations.AutoDeleter.timed_rules, configurations.timeDelete.rules);
    assert.equal(featureSettingKey("current", "delay"), "delay");
    assert.equal(featureSettingKey("timed", "delay"), "timed_delay");
    assert.equal(featureToggleKey("dm"), "mergeFeature_dm");
});
