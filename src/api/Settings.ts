/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { resolveDefaultUpdaterBranch } from "@shared/repo";
import { SettingsStore as SettingsStoreClass } from "@shared/SettingsStore";
import type { ThemeSettingOverrides } from "@shared/themeSettings";
import { Logger } from "@utils/Logger";
import { mergeDefaults } from "@utils/mergeDefaults";
import { findPlugin } from "@utils/pluginIds";
import { DefinedSettings, OptionType, SettingsChecks, SettingsDefinition } from "@utils/types";
import { useEffect, useReducer,useRef } from "@webpack/common";

import gitBranch from "~git-branch";
import plugins from "~plugins";

const logger = new Logger("Settings");

export type ThemeActivationMode = "always" | "light" | "dark";
export type { ThemeSettingOverrides };

export interface SettingsPluginUiElement {
    enabled: boolean;
    // TODO
    /** not implemented for now */
    order?: number;
}
export type SettingsPluginUiElements = {
    /** id will be whatever id the element was registered with. Usually, but not always, the plugin name */
    [id: string]: SettingsPluginUiElement;
};

export interface Settings {
    autoUpdate: boolean;
    autoUpdateNotification: boolean;
    updaterBranch: "main" | "dev" | "dev2" | "x2b";
    useQuickCss: boolean;
    eagerPatches: boolean;
    disableBackgroundOptimization: boolean;
    enabledThemes: string[];
    enabledThemeLinks: string[];
    enableOnlineThemes: boolean;
    pinnedThemes: string[];
    themeNames: Record<string, string>;
    themeActivationModes: Partial<Record<string, ThemeActivationMode>>;
    themeSettings: Record<string, ThemeSettingOverrides>;
    enableReactDevtools: boolean;
    themeLinks: string[];
    mainWindowFrameless: boolean;
    frameless: boolean;
    noRoundCorners: boolean;
    transparent: boolean;
    winCtrlQ: boolean;
    macosVibrancyStyle:
    | "content"
    | "fullscreen-ui"
    | "header"
    | "hud"
    | "menu"
    | "popover"
    | "selection"
    | "sidebar"
    | "titlebar"
    | "tooltip"
    | "under-page"
    | "window"
    | undefined;
    windowsMaterial: "none" | "mica" | "tabbed" | "acrylic";
    disableMinSize: boolean;
    nativeTitleBar: boolean;
    plugins: {
        [plugin: string]: {
            enabled: boolean;
            isFavorite?: boolean;
            [setting: string]: any;
        };
    };

    uiElements: {
        messagePopoverButtons: SettingsPluginUiElements;
        chatBarButtons: SettingsPluginUiElements;
    },

    notifications: {
        timeout: number;
        position: "top-right" | "bottom-right";
        useNative: "always" | "never" | "not-focused";
        missed: boolean;
        logLimit: number;
    };

    cloud: {
        authenticated: boolean;
        url: string;
        settingsSync: boolean;
        settingsSyncVersion: number;
    };

    ignoreResetWarning: boolean;
    hideThemeMarketplace?: boolean;
    hideSnippetMarketplace?: boolean;
    useTestcordIcon: boolean;
    enableExperimentalTestcordApi: boolean;
    experimentalDataStoreExport: boolean;
    separateSettingsByClient: boolean;
}

const DefaultSettings: Settings = {
    autoUpdate: true,
    autoUpdateNotification: true,
    updaterBranch: resolveDefaultUpdaterBranch(gitBranch),
    useQuickCss: true,
    useTestcordIcon: false,
    hideThemeMarketplace: false,
    hideSnippetMarketplace: false,
    themeLinks: [],
    disableBackgroundOptimization: false,
    eagerPatches: false, // Eagerly patching no longer works due to module factories with the same id being able to have different sources now.
    enabledThemes: [],
    enabledThemeLinks: [],
    enableOnlineThemes: true,
    pinnedThemes: [],
    themeNames: {},
    themeActivationModes: {},
    themeSettings: {},
    enableReactDevtools: false,
    mainWindowFrameless: false,
    frameless: false,
    noRoundCorners: false,
    transparent: false,
    winCtrlQ: false,
    macosVibrancyStyle: undefined,
    windowsMaterial: "none",
    disableMinSize: false,
    nativeTitleBar: false,
    plugins: {},

    uiElements: {
        chatBarButtons: {},
        messagePopoverButtons: {}
    },

    notifications: {
        timeout: 5000,
        position: "bottom-right",
        useNative: "not-focused",
        missed: true,
        logLimit: 50
    },

    cloud: {
        authenticated: false,
        url: "https://cloud.equicord.org/",
        settingsSync: false,
        settingsSyncVersion: 0
    },

    ignoreResetWarning: false,
    enableExperimentalTestcordApi: false,
    experimentalDataStoreExport: false,
    separateSettingsByClient: false,
};

const settings = !IS_REPORTER ? VencordNative.settings.get() : {} as Settings;
// Testcord's old enableBackgroundRendering meant the same thing as
// disableBackgroundOptimization (true = keep rendering while occluded).
const legacyBackgroundRendering = (settings as any).enableBackgroundRendering;
if (!Object.hasOwn(settings, "disableBackgroundOptimization") && typeof legacyBackgroundRendering === "boolean")
    settings.disableBackgroundOptimization = legacyBackgroundRendering;
mergeDefaults(settings, DefaultSettings);

export const SettingsStore = new SettingsStoreClass(settings, {
    readOnly: true,
    getDefaultValue({
        target,
        key,
        path
    }) {
        const v = target[key];
        if (!plugins) return v; // plugins not initialised yet. this means this path was reached by being called on the top level

        if (path === "plugins") {
            const pl = findPlugin(key, plugins as any);
            if (pl) {
                const cid = (pl as any).id ?? (pl as any).name;
                const legacyName = (pl as any).name;

                if (target[cid]) {
                    return target[cid];
                }
                if (legacyName && target[legacyName]) {
                    const legacyVal = target[legacyName];
                    if (cid !== legacyName) {
                        delete target[legacyName];
                        target[cid] = legacyVal;
                    }
                    return target[cid];
                }
                if (Array.isArray((pl as any).aliases)) {
                    for (const a of (pl as any).aliases) {
                        if (target[a]) {
                            const aVal = target[a];
                            delete target[a];
                            target[cid] = aVal;
                            return target[cid];
                        }
                    }
                }
                return target[cid] = {
                    enabled: IS_REPORTER || (pl as any).required || (pl as any).enabledByDefault || false
                };
            }
        }

        // Since the property is not set, check if this is a plugin's setting and if so, try to resolve
        // the default value.
        if (path.startsWith("plugins.")) {
            const pluginId = path.slice("plugins.".length);
            const pl = findPlugin(pluginId, plugins as any);
            if (pl) {
                const setting = (pl as any).settings?.def[key];
                if (!setting) return v;

                if ("default" in setting)
                    // normal setting with a default value
                    return (target[key] = setting.default);

                if (setting.type === OptionType.SELECT) {
                    const def = setting.options?.find(o => o.default);
                    if (def)
                        target[key] = def.value;
                    return def?.value;
                }
            }
        }
        return v;
    }
});

let flushPendingSettings: () => void = () => { };

export function flushSettings() {
    flushPendingSettings();
}

if (!IS_REPORTER) {
    const SETTINGS_FLUSH_DEBOUNCE_MS = 150;
    const SETTINGS_FLUSH_MAX_WAIT_MS = 400;

    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let firstDirtyAt = 0;
    const changedPaths = new Set<string>();

    const commitSettings = () => {
        if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        if (changedPaths.size === 0) return;

        const path = changedPaths.size === 1 ? changedPaths.values().next().value : "";
        changedPaths.clear();
        firstDirtyAt = 0;

        SettingsStore.plain.cloud.settingsSyncVersion = Date.now();
        VencordNative.settings.set(SettingsStore.plain, path);
    };

    flushPendingSettings = commitSettings;

    SettingsStore.addGlobalChangeListener((_, path) => {
        const now = Date.now();
        if (changedPaths.size === 0) {
            firstDirtyAt = now;
        }
        changedPaths.add(path);

        if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }

        const elapsed = now - firstDirtyAt;
        const remainingMaxWait = SETTINGS_FLUSH_MAX_WAIT_MS - elapsed;
        if (remainingMaxWait <= 0) {
            commitSettings();
            return;
        }

        flushTimer = setTimeout(commitSettings, Math.min(SETTINGS_FLUSH_DEBOUNCE_MS, remainingMaxWait));
    });

    if (typeof window !== "undefined") {
        window.addEventListener("beforeunload", commitSettings);
        window.addEventListener("pagehide", commitSettings);
    }
}

/**
 * Same as {@link Settings} but unproxied. You should treat this as readonly,
 * as modifying properties on this will not save to disk or call settings
 * listeners.
 * WARNING: default values specified in plugin.settings will not be ensured here. In other words,
 * settings for which you specified a default value may be uninitialised. If you need proper
 * handling for default values, use {@link Settings}
 */
export const PlainSettings = settings;
/**
 * A smart settings object. Altering props automagically saves
 * the updated settings to disk.
 * This recursively proxies objects. If you need the object non proxied, use {@link PlainSettings}
 */
export const Settings = SettingsStore.store;

/**
 * Settings hook for React components. Returns a smart settings
 * object that automagically triggers a rerender if any properties
 * are altered
 * @param paths An optional list of paths to whitelist for rerenders
 * @returns Settings
 */
// TODO: Representing paths as essentially "string[].join('.')" wont allow dots in paths, change to "paths?: string[][]" later
const useSettingsPathKeyCache = new WeakMap<readonly unknown[], string>();

interface PathGroupSub {
    paths: readonly UseSettings<Settings>[];
    subscribers: Set<() => void>;
    notify: () => void;
}

const pathGroupSubs = new Map<string, PathGroupSub>();
const incrementCounter = (n: number) => n + 1;

function subscribePathGroup(pathKey: string, paths: readonly UseSettings<Settings>[], listener: () => void): () => void {
    let group = pathGroupSubs.get(pathKey);
    if (!group) {
        const subscribers = new Set<() => void>();
        const notify = () => {
            for (const sub of subscribers) sub();
        };
        group = { paths, subscribers, notify };
        pathGroupSubs.set(pathKey, group);
        for (let i = 0; i < paths.length; i++) {
            const p = paths[i];
            if (!p) continue;
            if (p.endsWith(".*")) {
                SettingsStore.addPrefixChangeListener(p.slice(0, -2), notify);
            } else {
                SettingsStore.addChangeListener(p as any, notify);
            }
        }
    }
    group.subscribers.add(listener);
    return () => {
        group!.subscribers.delete(listener);
        if (group!.subscribers.size === 0) {
            pathGroupSubs.delete(pathKey);
            for (let i = 0; i < group!.paths.length; i++) {
                const p = group!.paths[i];
                if (!p) continue;
                if (p.endsWith(".*")) {
                    SettingsStore.removePrefixChangeListener(p.slice(0, -2), group!.notify);
                } else {
                    SettingsStore.removeChangeListener(p as any, group!.notify);
                }
            }
        }
    };
}

export function useSettings(paths?: readonly UseSettings<Settings>[]) {
    const [, forceUpdate] = useReducer(incrementCounter, 0);

    // Almost every call site passes a fresh array literal, so keying the effect on the
    // array identity tore down and rebuilt every listener on every single render. Key on
    // the contents instead and read the current paths through a ref.
    const pathsRef = useRef(paths);
    pathsRef.current = paths;
    let pathKey: string | null = null;
    if (paths) {
        let cachedKey = useSettingsPathKeyCache.get(paths);
        if (cachedKey === undefined) {
            cachedKey = paths.length === 1 ? (paths[0] ?? "") : paths.join("\0");
            useSettingsPathKeyCache.set(paths, cachedKey);
        }
        pathKey = cachedKey;
    }

    useEffect(() => {
        const currentPaths = pathsRef.current;

        if (currentPaths) {
            const len = currentPaths.length;
            if (len === 0) return;
            if (len === 1) {
                const p = currentPaths[0];
                if (!p) return;
                if (p.endsWith(".*")) {
                    const prefix = p.slice(0, -2);
                    SettingsStore.addPrefixChangeListener(prefix, forceUpdate);
                    return () => SettingsStore.removePrefixChangeListener(prefix, forceUpdate);
                }
                SettingsStore.addChangeListener(p as any, forceUpdate);
                return () => SettingsStore.removeChangeListener(p as any, forceUpdate);
            }
            return subscribePathGroup(pathKey!, currentPaths, forceUpdate);
        } else {
            SettingsStore.addGlobalChangeListener(forceUpdate);
            return () => SettingsStore.removeGlobalChangeListener(forceUpdate);
        }
    }, [pathKey]);

    return SettingsStore.store;
}

export function migratePluginSettings(name: string, ...oldNames: string[]) {
    const { plugins } = SettingsStore.plain;
    if (name in plugins) return;

    for (const oldName of oldNames) {
        if (oldName in plugins) {
            logger.info(`Migrating settings from old name ${oldName} to ${name}`);
            plugins[name] = plugins[oldName];
            delete plugins[oldName];
            SettingsStore.markAsChanged();
            break;
        }
    }
}

export function migratePluginSetting(pluginName: string, newSetting: string, oldSetting: string) {
    const settings = SettingsStore.plain.plugins[pluginName];
    if (!settings) return;

    if (!Object.hasOwn(settings, oldSetting) || Object.hasOwn(settings, newSetting)) return;

    logger.info(`Migrating plugin setting from ${oldSetting} to ${newSetting} on ${pluginName}`);
    settings[newSetting] = settings[oldSetting];
    delete settings[oldSetting];
    SettingsStore.markAsChanged();
}

export function migratePluginToSettings(deleteOldSettings: boolean, newName: string, oldName: string, ...settingNames: string[]) {
    const { plugins } = SettingsStore.plain;
    const newPlugin = plugins[newName];
    const oldPlugin = plugins[oldName];

    if (newPlugin && oldPlugin?.enabled) {
        for (const settingName of settingNames) {
            logger.info(`Migrating plugin to setting from old name ${oldName} to ${newName} as ${settingName}`);
            newPlugin[settingName] = true;
        }

        newPlugin.enabled = true;
        if (deleteOldSettings) delete plugins[oldName];
        SettingsStore.markAsChanged();
    }
}

export function migrateSettingToPlugin(newName: string, oldName: string, settingName: string) {
    const { plugins } = SettingsStore.plain;
    const newPlugin = plugins[newName];
    const oldPlugin = plugins[oldName];

    if (newPlugin && oldPlugin?.enabled && oldPlugin?.[settingName]) {
        logger.info(`Migrating setting ${settingName} from ${oldName} to seperate plugin ${newName}`);
        delete oldPlugin[settingName];
        newPlugin.enabled = true;
        SettingsStore.markAsChanged();
    }
}

export function migrateSettingsFromPlugin(newPlugin: string, oldPlugin: string, ...settings: string[]) {
    const { plugins } = SettingsStore.plain;
    const oldSettings = plugins[oldPlugin];
    const newSettings = plugins[newPlugin];
    if (!oldSettings || !newSettings) return;

    for (const setting of settings) {
        if (!Object.hasOwn(oldSettings, setting)) continue;
        if (Object.hasOwn(newSettings, setting)) continue;

        logger.info(`Migrating plugin setting "${setting}" from ${oldPlugin} to ${newPlugin}`);

        newSettings[setting] = oldSettings[setting];
        delete oldSettings[setting];
    }

    SettingsStore.markAsChanged();
}

export function migrateOldSettingToNewPlugin(newPlugin: string, newSetting: string, oldPlugin: string, oldSetting: string) {
    const { plugins } = SettingsStore.plain;
    const oldSettings = plugins[oldPlugin];
    const newSettings = plugins[newPlugin];
    if (!oldSettings || !newSettings) return;

    if (!Object.hasOwn(oldSettings, oldSetting) || Object.hasOwn(newSettings, newSetting)) return;

    logger.info(`Migrating plugin setting "${oldSetting}" from ${oldPlugin} to "${newSetting}" on ${newPlugin}`);

    newSettings[newSetting] = oldSettings[oldSetting];
    delete oldSettings[oldSetting];
    SettingsStore.markAsChanged();
}

export function definePluginSettings<
    Def extends SettingsDefinition,
    Checks extends SettingsChecks<Def>,
    PrivateSettings extends object = {}
>(def: Def, checks?: Checks) {
    if (checks) {
        for (const [name, check] of Object.entries(checks)) {
            Object.assign(def[name], check);
        }
    }

    let cachedPluginName = "";
    let cachedPlainVersion = -1;
    let cachedStoreVersion = -1;
    let cachedPlainTarget: unknown;
    let cachedStoreProxy: unknown;
    let cachedWildcardPluginName = "";
    let cachedWildcardPaths: UseSettings<Settings>[] | null = null;
    const mappedPathsCache = new WeakMap<readonly string[], { pluginName: string; paths: UseSettings<Settings>[]; }>();

    const definedSettings: DefinedSettings<Def, PrivateSettings> = {
        get store() {
            const name = definedSettings.pluginName;
            const version = SettingsStore.structureVersion;
            if (version === cachedStoreVersion && name === cachedPluginName && cachedStoreProxy !== undefined) {
                return cachedStoreProxy as any;
            }
            if (!name) throw new Error("Cannot access settings before plugin is initialized");
            const raw = PlainSettings.plugins[name];
            if (raw !== undefined && raw === cachedPlainTarget && name === cachedPluginName && cachedStoreProxy !== undefined) {
                cachedStoreVersion = version;
                return cachedStoreProxy as any;
            }
            const proxy = Settings.plugins[name];
            const resolvedRaw = PlainSettings.plugins[name];
            if (resolvedRaw !== undefined) {
                cachedPluginName = name;
                cachedPlainVersion = version;
                cachedStoreVersion = version;
                cachedPlainTarget = resolvedRaw;
                cachedStoreProxy = proxy;
            }
            return proxy as any;
        },
        get plain() {
            const name = definedSettings.pluginName;
            const version = SettingsStore.structureVersion;
            if (version === cachedPlainVersion && name === cachedPluginName && cachedPlainTarget !== undefined) {
                return cachedPlainTarget as any;
            }
            if (!name) throw new Error("Cannot access settings before plugin is initialized");
            const raw = PlainSettings.plugins[name];
            if (raw !== undefined) {
                if (raw !== cachedPlainTarget || name !== cachedPluginName) {
                    cachedStoreProxy = undefined;
                    cachedStoreVersion = -1;
                }
                cachedPluginName = name;
                cachedPlainVersion = version;
                cachedPlainTarget = raw;
            }
            return raw as any;
        },
        use: settings => {
            const name = definedSettings.pluginName;
            let resolvedPaths: UseSettings<Settings>[];
            if (settings) {
                const cached = mappedPathsCache.get(settings);
                if (cached && cached.pluginName === name && cached.paths.length === settings.length) {
                    resolvedPaths = cached.paths;
                } else {
                    const prefix = `plugins.${name}.`;
                    resolvedPaths = settings.map(k => (prefix + k) as UseSettings<Settings>);
                    mappedPathsCache.set(settings, { pluginName: name, paths: resolvedPaths });
                }
            } else {
                if (!cachedWildcardPaths || cachedWildcardPluginName !== name) {
                    cachedWildcardPluginName = name;
                    cachedWildcardPaths = [`plugins.${name}.*` as UseSettings<Settings>];
                }
                resolvedPaths = cachedWildcardPaths;
            }
            const root = useSettings(resolvedPaths);
            return name ? definedSettings.store : root.plugins[name] as any;
        },
        def,
        pluginName: "",

        withPrivateSettings<T extends object>() {
            return this as unknown as DefinedSettings<Def, T>;
        }
    };

    return definedSettings;
}

type UseSettings<T extends object> = ResolveUseSettings<T>[keyof T];

type ResolveUseSettings<T extends object> = {
    [Key in keyof T]:
    Key extends string
    ? T[Key] extends Record<string, unknown>
    // @ts-expect-error "Type instantiation is excessively deep and possibly infinite"
    ? `${Key}.*` | (ResolveUseSettings<T[Key]> extends Record<string, string> ? `${Key}.${ResolveUseSettings<T[Key]>[keyof T[Key]]}` : never)
    : Key
    : never;
};
