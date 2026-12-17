/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./hub.css";

import { definePluginSettings } from "@api/Settings";
import { disableStyle, enableStyle } from "@api/Styles";
import { Button } from "@components/Button";
import { AchievementsIcon, AppsIcon, CreditCardIcon, GameControllerIcon, HammerAndChiselIcon, MainSettingsIcon, PencilSparkleIcon, TestCordIcon, UserIcon } from "@components/Icons";
import CoreSettings from "@plugins/_core/settings";
import { buildPluginMenuEntries, buildThemeMenuEntries } from "@testcordplugins/testcordToolbox/menu";
import { Devs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { getIntlMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType } from "@utils/types";
import { Icon } from "@vencord/discord-types";
import { DefaultExtractAndLoadChunksRegex, extractAndLoadChunksLazy, findCssClassesLazy } from "@webpack";
import { closeModal, ComponentDispatch, FocusLock, loadUserSettingsModal, Menu, openModal, React, useRef } from "@webpack/common";
import type { HTMLAttributes, ReactElement, ReactNode } from "react";

import Plugins from "~plugins";

import fullHeightStyle from "./fullHeightContext.css?managed";
import { HubModal, SettingsHub } from "./Hub";
import { registerKeybind, registerSchema } from "./registry";

const registrations: (() => void)[] = [];
let cancelPreload: (() => void) | undefined;
const hubModals = new Set<string>();
const hubEntry = { key: "testcord_plugin_settings_hub", title: "Plugin settings and keybinds", Component: SettingsHub, Icon: MainSettingsIcon };

export function openSettingsHub(query = "") {
    const key = openModal(props => <HubModal {...props} initialQuery={query} onClose={() => {
        hubModals.delete(key);
        props.onClose();
    }} />);
    hubModals.add(key);
}

function HubShortcut() {
    return <Button onClick={() => openSettingsHub()}>Search all plugin settings and keybinds</Button>;
}

function registerConsumers() {
    const hotkeys = Plugins.HotkeyNav;
    const header = Plugins.EnrichedHeader;
    for (const plugin of [hotkeys, header]) {
        if (!plugin?.settings) continue;
        const definitions = plugin.settings;
        registrations.push(registerSchema({
            plugin: plugin.name, description: plugin.description, settings: definitions,
            sections: [
                { id: "keybinds", label: "Keyboard shortcuts", keys: Object.keys(definitions.def).filter(key => key.startsWith("keybind_")) },
                { id: "appearance", label: "Appearance and behavior", keys: Object.keys(definitions.def).filter(key => !key.startsWith("keybind_")) }
            ]
        }));
    }
    if (hotkeys?.settings) for (const [key, label] of [
        ["keybind_notificationLayer", "Notification jump"],
        ["keybind_dmPositionalLayer", "DM position jump"],
        ["keybind_serverPositionalLayer", "Server position jump"],
        ["keybind_channelNav", "Channel navigation"]
    ]) registrations.push(registerKeybind({ plugin: hotkeys.name, settings: hotkeys.settings, key, label, enabledKey: `${key}_enabled`, modifiersOnly: true }));
    if (header?.settings) registrations.push(registerKeybind({
        plugin: header.name, settings: header.settings, key: "keybind_cycleSidebar", label: "Cycle sidebar visibility", enabledKey: "keybind_cycleSidebar_enabled",
        unavailableReason: "EnrichedHeader currently hard-codes Ctrl+Backquote. Editing needs its owner to consume matchesKeybind(event, settings.keybind_cycleSidebar)."
    }));
}

const cl = classNameFactory("");
const Classes = findCssClassesLazy("animating", "baseLayer", "bg", "layer", "layers");
const logger = new Logger("BetterSettings");

function createSettingsLayerLoader(name: string) {
    const marker = `name:"${name}"`;
    return extractAndLoadChunksLazy(
        [marker],
        new RegExp(String.raw`createPromise:\(\)=>${DefaultExtractAndLoadChunksRegex.source},webpackId:[^,]+,${marker}`)
    );
}

const loadChannelSettingsLayer = createSettingsLayerLoader("ChannelSettings");
const loadGuildSettingsLayer = createSettingsLayerLoader("GuildSettings");
const loadGuildSettings = extractAndLoadChunksLazy(['type:"GUILD_SETTINGS_INIT"']);

const loadSettingsContextMenu = extractAndLoadChunksLazy(
    ["handleOpenSettingsContextMenu="],
    new RegExp(`handleOpenSettingsContextMenu=.{0,200}?await ${DefaultExtractAndLoadChunksRegex.source}`)
);

const SECTION_ICONS: Record<string, Icon> = {
    profile_section: PencilSparkleIcon,
    user_section: UserIcon,
    testcord_section: TestCordIcon as any,
    billing_section: CreditCardIcon,
    app_section: AppsIcon,
    games_and_apps_section: GameControllerIcon,
    developer_section: HammerAndChiselIcon,
    utility_section: MainSettingsIcon,
    playgrounds: AchievementsIcon,
};

const settings = definePluginSettings({
    disableFade: {
        description: "Disable the crossfade animation",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    organizeMenu: {
        description: "Organizes the settings cog context menu into categories",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    eagerLoad: {
        // Keep Testcord's lazy startup unless the user opts into preloading.
        description: "Preload the settings menu and user, channel and server settings at startup",
        type: OptionType.BOOLEAN,
        default: false,
        restartNeeded: true
    }
});

interface LayerProps extends HTMLAttributes<HTMLDivElement> {
    mode: "SHOWN" | "HIDDEN";
    baseLayer?: boolean;
}

function Layer({ mode, baseLayer = false, ...props }: LayerProps) {
    const containerRef = useRef(null);
    const hidden = mode === "HIDDEN";

    const node = (
        <div
            aria-hidden={hidden}
            className={cl({
                [Classes.layer]: true,
                [Classes.baseLayer]: baseLayer,
                "stop-animations": hidden
            })}
            style={{ opacity: hidden ? 0 : undefined }}
            {...props}
        />
    );

    return baseLayer
        ? node
        : <FocusLock containerRef={containerRef}>{node}</FocusLock>;
}

export default definePlugin({
    id: "BetterSettings",
    name: "BetterSettings",
    description: "Enhances your settings-menu-opening experience",
    authors: [Devs.Kyuuhachi],
    tags: ["Appearance", "Customisation", "Organisation"],
    settings,
    settingsAboutComponent: HubShortcut,
    toolboxActions: { "Plugin settings and keybinds": () => openSettingsHub() },

    start() {
        registerConsumers();
        if (!CoreSettings.customEntries.includes(hubEntry)) CoreSettings.customEntries.push(hubEntry);
        if (settings.store.organizeMenu) enableStyle(fullHeightStyle);

        if (!settings.store.eagerLoad) return;

        cancelPreload = runAfterFirstRender(() => {
            cancelPreload = undefined;
            Promise.all([
                loadUserSettingsModal(),
                loadSettingsContextMenu(),
                loadChannelSettingsLayer(),
                loadGuildSettingsLayer(),
                loadGuildSettings()
            ]).catch(error => logger.error("Failed to preload settings", error));
        });
    },

    stop() {
        cancelPreload?.();
        cancelPreload = undefined;
        registrations.splice(0).forEach(dispose => dispose());
        const index = CoreSettings.customEntries.indexOf(hubEntry);
        if (index !== -1) CoreSettings.customEntries.splice(index, 1);
        hubModals.forEach(key => closeModal(key));
        hubModals.clear();
        disableStyle(fullHeightStyle);
    },

    patches: [
        {
            find: "this.renderArtisanalHack()",
            replacement: {
                match: /class (\i)( extends \i\.PureComponent.+?jsx\)\(\1,\{mode:)/,
                replace: "var $1=$self.Layer;class VencordPatchedOldFadeLayer$2"
            },
            predicate: () => settings.store.disableFade
        },
        { // For some reason standardSidebarView also has a small fade-in
            find: 'minimal:"contentColumnMinimal"',
            replacement: [
                {
                    match: /(?=\(0,\i\.\i\)\((\i),\{from:\{position:"absolute")/,
                    replace: "(_cb=>_cb(void 0,$1))||"
                },
                {
                    match: /\i\.animated\.div/,
                    replace: '"div"'
                }
            ],
            predicate: () => settings.store.disableFade
        },
        { // Disable fade animations for settings menu
            find: '"data-mana-component":"layer-modal"',
            replacement: [
                {
                    match: /(\i)\.animated\.div(?=,\{"data-mana-component":"layer-modal")/,
                    replace: '"div"'
                },
                {
                    match: /(?<="data-mana-component":"layer-modal"[^}]*?)style:\i,/,
                    replace: "style:{},"
                }
            ],
            predicate: () => settings.store.disableFade
        },
        { // Settings cog context menu
            find: "#{intl::USER_SETTINGS_ACTIONS_MENU_LABEL}",
            predicate: () => settings.store.organizeMenu,
            replacement: [
                {
                    match: /children:\[(\i),null!=(\i).{0,30}\}\)(?:,(\i))?\](?<=\1=function.+?)/,
                    replace: "children:$self.transformSettingsEntries([$1,$2,$3])",
                }
            ]
        },
    ],

    // This is the very outer layer of the entire ui, so we can't wrap this in an ErrorBoundary
    // without possibly also catching unrelated errors of children.
    //
    // Thus, we sanity check webpack modules
    Layer(props: LayerProps) {
        try {
            [FocusLock.$$vencordGetWrappedComponent(), ComponentDispatch, Classes.layer].forEach(e => e.test);
        } catch {
            logger.error("Failed to find some components");
            return props.children;
        }

        return <Layer {...props} />;
    },

    transformSettingsEntries(list: ReactElement<any>[]): ReactNode[] {
        const items: ReactNode[] = [];
        const SECTION_NAMES: Record<string, string> = {
            user_section: getIntlMessage("USER_SETTINGS"),
            utility_section: getIntlMessage("USER_SETTINGS_KEYBINDS_MISCELLANEOUS_SECTION_TITLE")
        };

        const flat = list.flat(Infinity);
        let logout: ReactNode = null;

        for (const item of flat) {
            if (!item?.props) continue;
            const { key, props } = item;

            if (key === "testcord_plugins" || key === "testcord_themes") {
                const children = key === "testcord_plugins"
                    ? buildPluginMenuEntries()
                    : buildThemeMenuEntries();

                items.push(
                    <Menu.MenuItem key={key} label={props.label} id={props.label} {...props}>
                        {children}
                    </Menu.MenuItem>
                );
            } else if ((key?.endsWith("_section") || key === "playgrounds") && (props.label ?? SECTION_NAMES[key])) {
                const iconLeft = SECTION_ICONS[key];
                const children: any = [].concat(props.children ?? []).flat(Infinity);
                const logoutItem = children.find(c => c?.key === "logout_sidebar_item");
                if (logoutItem) logout = <Menu.MenuItem key={logoutItem.key} {...logoutItem.props} />;

                items.push(
                    <Menu.MenuItem
                        key={key}
                        label={props.label ?? SECTION_NAMES[key]}
                        id={props.label ?? SECTION_NAMES[key]}
                        {...(iconLeft && { iconLeft })}
                    >
                        {this.transformSettingsEntries(children.filter(c => c?.key !== "logout_sidebar_item"))}
                    </Menu.MenuItem>
                );
            } else {
                items.push(item);
            }
        }

        if (logout) items.push(logout);
        return items;
    }
});
