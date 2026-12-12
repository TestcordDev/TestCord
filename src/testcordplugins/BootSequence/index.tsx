/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings, Settings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { useEffect, useState } from "@webpack/common";

import { ACCENTS, type BootConfig, EN_STRINGS } from "./boot";

const Native = VencordNative.pluginHelpers.BootSequence as PluginNative<typeof import("./native")>;

const settings = definePluginSettings({
    showPlugins: {
        type: OptionType.BOOLEAN,
        description: "List each enabled plugin on the startup splash.",
        default: true,
    },
    accent: {
        type: OptionType.SELECT,
        description: "Startup splash accent color.",
        options: Object.keys(ACCENTS).map(value => ({ label: value, value })),
        default: "white",
    },
    compact: {
        type: OptionType.BOOLEAN,
        description: "Use a smaller startup splash.",
        default: false,
    },
});

type PluginLike = { id?: string; name?: string; };

function configOf(): BootConfig {
    return {
        showPlugins: settings.store.showPlugins,
        accent: settings.store.accent as BootConfig["accent"],
        compact: settings.store.compact,
    };
}

function reportStartup() {
    const { showPlugins } = settings.store;
    const list = showPlugins
        ? Object.values(plugins as Record<string, PluginLike>)
            .filter(plugin => plugin && typeof plugin.name === "string" && isPluginEnabled(plugin.name))
            .map(plugin => ({ id: String(plugin.id ?? plugin.name), name: plugin.name! }))
        : [];
    const themes = Settings.enabledThemes.filter(theme => typeof theme === "string").slice(0, 3);
    void Native.report({ t: "hello", evi: "TestCord", themes, safe: false, plugins: list });
    if (list.length > 0) {
        void Native.report({ t: "plugins", results: list.map(plugin => ({ id: plugin.id, ok: true })) });
    }
}

function PreviewButton() {
    const [, update] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => update(value => value + 1), 1000);
        return () => clearInterval(timer);
    }, []);
    const open = () => void Native.preview({ config: configOf(), strings: EN_STRINGS, plugins: [], themes: [] });
    return <button type="button" onClick={open}>Preview startup splash</button>;
}

export default definePlugin({
    name: "BootSequence",
    description: "Shows update, client and plugin startup progress on Discord's splash screen.",
    authors: [{ name: "BleedDev", id: 0n }],
    tags: ["Utility", "Appearance"],
    enabledByDefault: false,
    requiresRestart: true,
    settings,
    settingsAboutComponent: () => <PreviewButton />,

    start() {
        void Native.save({ config: configOf(), strings: EN_STRINGS });
        reportStartup();
    },
});
