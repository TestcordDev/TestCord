/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * Adapted from Evi's Side Browser (BleedDev/evi), 2026.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { PanelProvider, sideBrowser } from "./sideBrowser";
import { settings } from "./settings";
import { SettingsPanel } from "./SettingsPanel";
import definePlugin from "@utils/types";

export { settings };

export default definePlugin({
    id: "SideBrowser",
    name: "Side Browser",
    description: "Open clicked chat links in a resizable, private browser alongside the conversation.",
    authors: [{ name: "Evi", id: 0n }],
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
    renderPanel() { return IS_DISCORD_DESKTOP ? <PanelProvider /> : null; },
    openTrusted(url, event, props) { return sideBrowser.openTrusted(url, event, props); },
    confirmed(open, url, event, props) { return sideBrowser.confirmed(open, url, event, props); },
    start() { sideBrowser.start(); },
    stop() { sideBrowser.stop(); }
});
