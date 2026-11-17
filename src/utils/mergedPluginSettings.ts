/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface MergedFeatureConfig {
    key: string;
    name: string;
    id: string;
}

export type PluginConfiguration = Record<string, unknown>;

export function featureSettingKey(feature: string, setting: string) {
    return feature === "current" ? setting : `${feature}_${setting}`;
}

export function featureToggleKey(feature: string) {
    return `mergeFeature_${feature}`;
}

export function isMergedFeatureEnabled(configuration: PluginConfiguration, feature: string) {
    return configuration.mergeBehavior === "custom"
        ? configuration[featureToggleKey(feature)] === true
        : configuration.mergeBehavior === feature;
}

export function migrateMergedPluginSettings(
    configurations: Record<string, PluginConfiguration>,
    canonical: string,
    features: readonly MergedFeatureConfig[]
) {
    const existing = configurations[canonical];
    if (existing?.mergeVersion === 1) return false;

    const snapshots = features.map(feature => ({
        feature,
        configuration: structuredClone(configurations[feature.id] ?? configurations[feature.name] ?? {})
    }));
    const hadEnabledFeature = snapshots.some(({ configuration }) => configuration.enabled === true);
    const target = configurations[canonical] ??= {};
    const backup: Record<string, PluginConfiguration> = {};

    for (const { feature, configuration } of snapshots) {
        backup[feature.id] = structuredClone(configuration);
        target[featureToggleKey(feature.key)] = hadEnabledFeature
            ? configuration.enabled === true
            : feature.key === "current";

        for (const [key, value] of Object.entries(configuration)) {
            if (key === "enabled" || key === "isFavorite") continue;
            const destination = featureSettingKey(feature.key, key);
            if (!(destination in target)) target[destination] = value;
        }

        if (configuration.isFavorite === true) target.isFavorite = true;
    }

    target.enabled = hadEnabledFeature;
    target.mergeBehavior = "custom";
    target.mergeVersion = 1;
    target.previousPluginSettings = backup;
    return true;
}
