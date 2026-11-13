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

import { SettingsStore as SettingsStoreClass } from "@shared/SettingsStore";
import { Logger } from "@utils/Logger";
import { mergeDefaults } from "@utils/mergeDefaults";
import { findPlugin } from "@utils/pluginIds";
import { DefinedSettings, OptionType, SettingsChecks, SettingsDefinition } from "@utils/types";
import { useEffect, useReducer,useRef } from "@webpack/common";

import plugins from "~plugins";

const logger = new Logger("Settings");

export type ThemeActivationMode = "always" | "light" | "dark";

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
    enabledThemes: string[];
    enabledThemeLinks: string[];
    enableOnlineThemes: boolean;
    pinnedThemes: string[];
    themeNames: Record<string, string>;
    themeActivationModes: Partial<Record<string, ThemeActivationMode>>;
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
    experimentalDataStoreExport: boolean;
    separateSettingsByClient: boolean;
}

const DefaultSettings: Settings = {
    autoUpdate: true,
    autoUpdateNotification: true,
    updaterBranch: "main",
    useQuickCss: true,
    useTestcordIcon: false,
    hideThemeMarketplace: false,
    hideSnippetMarketplace: false,
    themeLinks: [],
    eagerPatches: false, // Eagerly patching no longer works due to module factories with the same id being able to have different sources now.
    enabledThemes: [],
    enabledThemeLinks: [],
    enableOnlineThemes: true,
    pinnedThemes: [],
    themeNames: {},
    themeActivationModes: {},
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
    experimentalDataStoreExport: false,
    separateSettingsByClient: false,
};

function cloneDefaultValue<T>(val: T): T {
    if (val === null || typeof val !== "object") return val;
    try {
        return structuredClone(val);
    } catch {
        return (Array.isArray(val) ? [...val] : { ...val }) as T;
    }
}

const settings = !IS_REPORTER ? VencordNative.settings.get() : {} as Settings;
mergeDefaults(settings, DefaultSettings);

export const SettingsStore = new SettingsStoreClass(settings, {
    readOnly: true,
    resolveKey(target, key, path) {
        if (!plugins || path !== "plugins" || typeof key !== "string") return key;
        const pl = findPlugin(key, plugins as any);
        if (!pl) return key;
        const cid = (pl as any).id ?? (pl as any).name;
        if (cid !== key && key in target) {
            if (!(cid in target)) {
                target[cid] = target[key];
            } else if (target[key]?.enabled !== undefined && target[cid]?.enabled === undefined) {
                target[cid].enabled = target[key].enabled;
            }
            delete target[key];
        }
        return cid;
    },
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
                    // normal setting with a default value (cloned so object/array defaults are never mutated)
                    return (target[key] = cloneDefaultValue(setting.default));

                if (setting.type === OptionType.SELECT) {
                    const def = setting.options?.find(o => o.default);
                    if (def)
                        target[key] = cloneDefaultValue(def.value);
                    return def?.value;
                }
            }
        }
        return v;
    }
});

if (!IS_REPORTER) {
    let flushQueued = false;
    const changedPaths = new Set<string>();

    SettingsStore.addGlobalChangeListener((_, path) => {
        changedPaths.add(path);

        if (flushQueued) return;
        flushQueued = true;

        queueMicrotask(() => {
            flushQueued = false;

            const path = changedPaths.size === 1 ? changedPaths.values().next().value : "";
            changedPaths.clear();

            SettingsStore.plain.cloud.settingsSyncVersion = Date.now();
            VencordNative.settings.set(SettingsStore.plain, path);
        });
    });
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
export function useSettings(paths?: readonly UseSettings<Settings>[]) {
    const [, forceUpdate] = useReducer(() => ({}), {});

    // Almost every call site passes a fresh array literal, so keying the effect on the
    // array identity tore down and rebuilt every listener on every single render. Key on
    // the contents instead and read the current paths through a ref.
    const pathsRef = useRef(paths);
    pathsRef.current = paths;
    const pathKey = paths ? paths.join("\0") : null;

    useEffect(() => {
        const currentPaths = pathsRef.current;

        if (currentPaths) {
            currentPaths.forEach(p => {
                if (!p) return;
                if (p.endsWith(".*")) {
                    SettingsStore.addPrefixChangeListener(p.slice(0, -2), forceUpdate);
                } else {
                    SettingsStore.addChangeListener(p as any, forceUpdate);
                }
            });

            return () => currentPaths.forEach(p => {
                if (!p) return;
                if (p.endsWith(".*")) {
                    SettingsStore.removePrefixChangeListener(p.slice(0, -2), forceUpdate);
                } else {
                    SettingsStore.removeChangeListener(p as any, forceUpdate);
                }
            });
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
    const oldPlugin = plugins[oldName];

    if (oldPlugin?.enabled) {
        const newPlugin = (plugins[newName] ??= { enabled: false });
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
    const oldPlugin = plugins[oldName];

    if (oldPlugin?.enabled && oldPlugin?.[settingName]) {
        logger.info(`Migrating setting ${settingName} from ${oldName} to seperate plugin ${newName}`);
        const newPlugin = (plugins[newName] ??= { enabled: false });
        delete oldPlugin[settingName];
        newPlugin.enabled = true;
        SettingsStore.markAsChanged();
    }
}

export function migrateSettingsFromPlugin(newPlugin: string, oldPlugin: string, ...settings: string[]) {
    const { plugins } = SettingsStore.plain;
    const oldSettings = plugins[oldPlugin];
    if (!oldSettings) return;

    let migrated = false;
    for (const setting of settings) {
        if (!Object.hasOwn(oldSettings, setting)) continue;
        const newSettings = (plugins[newPlugin] ??= { enabled: false });
        if (Object.hasOwn(newSettings, setting)) continue;

        logger.info(`Migrating plugin setting "${setting}" from ${oldPlugin} to ${newPlugin}`);

        newSettings[setting] = oldSettings[setting];
        delete oldSettings[setting];
        migrated = true;
    }

    if (migrated) SettingsStore.markAsChanged();
}

export function migrateOldSettingToNewPlugin(newPlugin: string, newSetting: string, oldPlugin: string, oldSetting: string) {
    const { plugins } = SettingsStore.plain;
    const oldSettings = plugins[oldPlugin];
    if (!oldSettings || !Object.hasOwn(oldSettings, oldSetting)) return;

    const newSettings = (plugins[newPlugin] ??= { enabled: false });
    if (Object.hasOwn(newSettings, newSetting)) return;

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

    const definedSettings: DefinedSettings<Def, PrivateSettings> = {
        get store() {
            if (!definedSettings.pluginName) throw new Error("Cannot access settings before plugin is initialized");
            return Settings.plugins[definedSettings.pluginName] as any;
        },
        get plain() {
            if (!definedSettings.pluginName) throw new Error("Cannot access settings before plugin is initialized");
            const name = definedSettings.pluginName;
            const target = PlainSettings.plugins[name] ?? (Settings.plugins[name], PlainSettings.plugins[name]);
            if (target && def) {
                for (const key in def) {
                    if (!(key in target)) {
                        const setting = def[key];
                        if ("default" in setting) {
                            target[key] = cloneDefaultValue(setting.default);
                        } else if (setting.type === OptionType.SELECT) {
                            const optDef = setting.options?.find(o => o.default);
                            if (optDef) target[key] = cloneDefaultValue(optDef.value);
                        }
                    }
                }
            }
            return target as any;
        },
        use: settings => useSettings((
            settings
                ? settings.map(name => `plugins.${definedSettings.pluginName}.${name}`)
                : [`plugins.${definedSettings.pluginName}.*`]
        ) as UseSettings<Settings>[]).plugins[definedSettings.pluginName] as any,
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
