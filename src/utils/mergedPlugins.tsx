/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { startPlugin, stopPlugin, subscribePluginFluxEvents } from "@api/PluginManager";
import { definePluginSettings, SettingsStore } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { DefinedSettings, OptionType, Plugin, PluginDef, SettingsDefinition } from "@utils/types";
import { FluxDispatcher, React } from "@webpack/common";

import { featureSettingKey, featureToggleKey, isMergedFeatureEnabled, migrateMergedPluginSettings } from "./mergedPluginSettings";

interface MergedFeature {
    key: string;
    plugin: Plugin & { settingsPanel?: React.ComponentType; };
}

const boundRenderKeys = [
    "onBeforeMessageEdit", "onBeforeMessageSend", "onMessageClick",
    "renderMemberListDecorator", "renderMessageAccessory", "renderMessageDecoration", "renderNicknameIcon"
] as const;

function featureSettingsView(settings: DefinedSettings, feature: string, plain: boolean, names: readonly string[]) {
    return new Proxy<Record<string, unknown>>({}, {
        get: (_, key) => typeof key === "string"
            ? (plain ? settings.plain : settings.store)[featureSettingKey(feature, key)]
            : undefined,
        set: (_, key, value) => {
            if (typeof key !== "string") return false;
            settings.store[featureSettingKey(feature, key)] = value;
            return true;
        },
        ownKeys: () => [...names],
        has: (_, key) => typeof key === "string" && featureSettingKey(feature, key) in settings.store,
        getOwnPropertyDescriptor: (_, key) => typeof key === "string" && names.includes(key)
            ? { configurable: true, enumerable: true }
            : undefined
    });
}

export function mergePluginFeatures(canonical: string, features: readonly MergedFeature[]): PluginDef & {
    implementations: Record<string, Plugin>;
} {
    const definitions: SettingsDefinition = {
        mergeBehavior: {
            type: OptionType.SELECT,
            description: "Choose an original plugin's exact behavior, or customize which feature sets run. Original settings are retained separately.",
            options: [
                { label: "Custom feature selection (preserves your previous setup)", value: "custom", default: true },
                ...features.map(({ key, plugin }) => ({ label: `${plugin.name} behavior only`, value: key }))
            ],
            restartNeeded: true
        }
    };
    const logger = new Logger(canonical);
    const settings = definePluginSettings(definitions);
    settings.pluginName = canonical;
    const implementations: Record<string, Plugin> = {};
    const dependencies = new Set<string>();
    const patches: NonNullable<PluginDef["patches"]> = [];
    const featureConfigs = features.map(({ key, plugin }) => ({ key, name: plugin.name, id: plugin.id ?? plugin.name }));

    if (!IS_REPORTER && migrateMergedPluginSettings(SettingsStore.plain.plugins, canonical, featureConfigs)) SettingsStore.markAsChanged();

    for (const { key, plugin } of features) {
        implementations[key] = plugin;
        definitions[featureToggleKey(key)] = {
            type: OptionType.BOOLEAN,
            description: `Enable the original ${plugin.name} feature set, including its controls and behavior.`,
            default: IS_REPORTER || key === "current",
            hidden: () => settings.store.mergeBehavior !== "custom",
            restartNeeded: true
        };

        const originalSettings = plugin.settings;
        if (originalSettings) {
            for (const [name, definition] of Object.entries(originalSettings.def)) {
                const { hidden, disabled } = definition;
                definitions[featureSettingKey(key, name)] = {
                    ...definition,
                    ...("description" in definition ? { displayName: `${plugin.name}: ${definition.displayName ?? name}` } : {}),
                    hidden: () => !isMergedFeatureEnabled(settings.store, key)
                        || (typeof hidden === "function" ? hidden.call(originalSettings) : Boolean(hidden)),
                    disabled: () => typeof disabled === "function" ? disabled.call(originalSettings) : Boolean(disabled),
                    isValid: definition.isValid?.bind(originalSettings),
                    onChange: definition.onChange?.bind(originalSettings)
                };
            }

            const names = Object.keys(originalSettings.def);
            const store = featureSettingsView(settings, key, false, names);
            const plain = featureSettingsView(settings, key, true, names);
            const filters = new Map<string, readonly string[]>();
            Object.defineProperties(originalSettings, {
                store: { get: () => store },
                plain: { get: () => plain },
                use: {
                    value: (filter?: readonly string[]) => {
                        const selected = filter ?? names;
                        const cacheKey = JSON.stringify(selected);
                        let mapped = filters.get(cacheKey);
                        if (!mapped) {
                            mapped = selected.map(name => featureSettingKey(key, name));
                            filters.set(cacheKey, mapped);
                        }
                        settings.use(mapped);
                        return store;
                    }
                }
            });
        }

        for (const dependency of plugin.dependencies ?? []) dependencies.add(dependency);
        if (plugin.commands?.length) dependencies.add("CommandsAPI");
        if (plugin.contextMenus) dependencies.add("ContextMenuAPI");
        if (plugin.chatBarButton || plugin.chatBarButtonWrapper || plugin.renderChatBarButton) dependencies.add("ChatInputButtonAPI");
        if (plugin.onBeforeMessageSend || plugin.onBeforeMessageEdit || plugin.onMessageClick) dependencies.add("MessageEventsAPI");
        if (plugin.renderMessageAccessory) dependencies.add("MessageAccessoriesAPI");
        if (plugin.renderMessageDecoration) dependencies.add("MessageDecorationsAPI");
        if (plugin.messagePopoverButton) dependencies.add("MessagePopoverAPI");
        if (plugin.headerBarButton) dependencies.add("HeaderBarAPI");
        if (plugin.userAreaButton) dependencies.add("UserAreaAPI");

        for (const name of boundRenderKeys) {
            const render = plugin[name];
            if (render) Object.assign(plugin, { [name]: render.bind(plugin) });
        }

        for (const patch of plugin.patches ?? []) {
            const originalPredicate = patch.predicate;
            patches.push({
                ...patch,
                predicate: () => isMergedFeatureEnabled(settings.store, key) && (!originalPredicate || originalPredicate()),
                replacement: (Array.isArray(patch.replacement) ? patch.replacement : [patch.replacement]).map(replacement => {
                    const { replace } = replacement;
                    const path = `$self.implementations[${JSON.stringify(key)}]`;
                    return {
                        ...replacement,
                        replace: typeof replace === "string"
                            ? replace.replaceAll("$self", path)
                            : (...args: Parameters<typeof replace>) => replace(...args).replaceAll("$self", path)
                    };
                })
            });
        }
    }

    const aboutKeys = ["mergeBehavior", ...features.map(({ key }) => featureToggleKey(key))];
    const settingsAboutComponent = ErrorBoundary.wrap(function MergedSettingsAbout() {
        settings.use(aboutKeys);
        return (
            <>
                <p>All original features and settings are available here. Select a previous plugin's behavior to run only that implementation. Custom selection keeps your previous enabled feature sets. Restart after changing the selection.</p>
                {features.map(({ key, plugin }) => {
                    const About = plugin.settingsAboutComponent;
                    const Panel = plugin.settingsPanel;
                    if (!isMergedFeatureEnabled(settings.store, key)) return null;
                    return (
                        <ErrorBoundary key={key}>
                            {About && <About />}
                            {Panel && <Panel />}
                        </ErrorBoundary>
                    );
                })}
            </>
        );
    }, { noop: true });

    return {
        name: canonical,
        description: features[0].plugin.description,
        authors: [...new Map(features.flatMap(({ plugin }) => plugin.authors).map(author => [String(author.id), author])).values()],
        tags: [...new Set(features.flatMap(({ plugin }) => plugin.tags ?? []))],
        aliases: [...new Set(featureConfigs.flatMap(({ name, id }) => [name, id]))].filter(name => name !== canonical),
        searchTerms: features.map(({ plugin }) => plugin.name),
        dependencies: [...dependencies],
        settings,
        settingsAboutComponent,
        implementations,
        patches,
        requiresRestart: true,
        start() {
            for (const { key, plugin } of features) {
                if (!isMergedFeatureEnabled(settings.store, key)) continue;
                if (startPlugin(plugin, plugin.name === canonical)) subscribePluginFluxEvents(plugin, FluxDispatcher);
                else logger.error(`Could not start the ${plugin.name} feature set.`);
            }
        },
        stop() {
            for (const { plugin } of [...features].reverse()) {
                if (plugin.started) stopPlugin(plugin);
            }
        }
    };
}
