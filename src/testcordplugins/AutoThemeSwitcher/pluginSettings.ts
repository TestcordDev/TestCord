/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType, PluginSettingSelectOption, SettingsDefinition } from "@utils/types";

import { ThemeLinksComponent } from "./themeLinksComponent";
import * as themeLister from "./themeLister";
import { timeComponent } from "./timeComponent";
import { ToggledTheme } from "./types";

const themeLists: Record<ToggledTheme, PluginSettingSelectOption[]> = {
    [ToggledTheme.Light]: [],
    [ToggledTheme.Dark]: [],
};

/**
 * @param theme The ToggledTheme enum that represents changing to a light theme or dark theme
 * @param onChange The onChange method from index.tsx
 * @returns The settings that should be used depending on if the theme is light or dark
 */
function getToggledThemeSettings(theme: ToggledTheme, onChange: () => void): SettingsDefinition {
    const defaultStartTime = theme === ToggledTheme.Light ? "08:00" : "20:00";
    return {
        themeStartTime: {
            type: OptionType.COMPONENT,
            default: defaultStartTime,
            onChange,
            // TimeComponent is necessary, see TimeComponent.tsx
            component: props => {
                return timeComponent(
                    props,
                    theme === ToggledTheme.Light ? "lightThemeStartTime" : "darkThemeStartTime",
                    defaultStartTime,
                    `In HH:MM format. For example: ${defaultStartTime}`,
                );
            }
        },
        theme: {
            description: "",
            type: OptionType.SELECT,
            options: themeLists[theme],
            onChange
        },
        themeURLs: {
            type: OptionType.COMPONENT,
            default: "",
            onChange,
            component: props => ThemeLinksComponent(
                props,
                theme === ToggledTheme.Light ? "lightThemeURLs" : "darkThemeURLs",
                "One per line, HTTP or HTTPS only"
            ),
        },
    };
}

let listsInitialized = false;

export function initializeListsInThemeSettings() {
    if (listsInitialized) return;
    Object.entries(themeLists).forEach(([theme, list]) => {
        const themes = themeLister.getSelectOptions(Number(theme) as ToggledTheme);
        list.splice(0, list.length, ...themes);
    });
    listsInitialized = true;
}

/**
 * @param onChange The onChange method from index.tsx
 * @returns The DefinedSettings, ie the fully configured settings, of the plugin
 */
export function getPluginSettings(onChange: () => void) {
    const lightThemeSettings = getToggledThemeSettings(ToggledTheme.Light, onChange);
    const darkThemeSettings = getToggledThemeSettings(ToggledTheme.Dark, onChange);

    const settings = definePluginSettings({
        ChangeBasedOnSystemAppearance: {
            type: OptionType.BOOLEAN,
            description: "Select this to switch between custom light and dark themes based on your system appearance settings rather than the time of day.",
            default: false,
            onChange
        },
        lightThemeStartTime: lightThemeSettings.themeStartTime,
        lightTheme: lightThemeSettings.theme,
        lightThemeURLs: lightThemeSettings.themeURLs,
        darkThemeStartTime: darkThemeSettings.themeStartTime,
        darkTheme: darkThemeSettings.theme,
        darkThemeURLs: darkThemeSettings.themeURLs
    });

    return settings;
}
