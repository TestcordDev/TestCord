/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import { settings } from "./settings";
import { SettingsPanel } from "./SettingsPanel";
import { PanelProvider, sideBrowser } from "./sideBrowser";

export { settings };

const SafePanelProvider = ErrorBoundary.wrap(PanelProvider, { noop: true });

export default definePlugin({
    id: "SideBrowser",
    name: "SideBrowser",
    aliases: ["Side Browser"],
    description: "Open clicked links in a Zen Glance-style popup or a resizable docked sidebar inside Discord.",
    authors: [{ name: "Evi", id: 0n }, TestcordDevs.sirphantom89],
    tags: ["Utility", "Chat"],
    enabledByDefault: false,
    settings,
    settingsAboutComponent: SettingsPanel,
    patches: [
        {
            find: "isProtocol:!0,contextKey:",
            predicate: () => IS_DISCORD_DESKTOP,
            replacement: [
                {
                    match: /(\.isTrustedProtocol\((\i)\)\))return void\((?=null==\i\|\|)/,
                    replace: "$1return void($self.openTrusted($2,arguments[1],arguments[0])?0:"
                },
                {
                    match: /(?<=let \i=\(0,\i\.\i\)\((\i)\),\i=null!=\i\?\i\.displayTarget:\i;\i\.show\(\{url:\i,trustUrl:\i,onConfirm:)(\i)(?=,onCancel:\i,isProtocol:!1)/,
                    replace: "$self.confirmed($2,$1,arguments[1],arguments[0])??$2"
                }
            ]
        },
        {
            find: "this.renderThreadSidebar()]",
            predicate: () => IS_DISCORD_DESKTOP,
            replacement: {
                match: /this\.renderThreadSidebar\(\)(?=\])/,
                replace: "this.renderThreadSidebar(),$self.renderPanel()"
            }
        }
    ],
    renderPanel() { return IS_DISCORD_DESKTOP ? <SafePanelProvider /> : null; },
    openTrusted(url, event, props) { return sideBrowser.openTrusted(url, event, props); },
    confirmed(open, url, event, props) { return sideBrowser.confirmed(open, url, event, props); },
    start() { sideBrowser.start(); },
    stop() { sideBrowser.stop(); }
});
