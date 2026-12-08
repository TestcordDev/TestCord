/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

import managedStyle from "./style.css?managed";

const CSS = `
/* 1. Friends button — hidden unless it shows a notification badge. */
[class*="privateChannels_"] [class*="friendsButtonContainer"]:not(:has([class*="numberBadge"])) {
    display: none !important;
}

/* 2. Nav-tab rows (Library / Nitro Home / Shop / Quests). Message Requests is
      also a non-DM channel row, so any row with a red number badge is kept. */
[class*="privateChannels_"] li[class*="channel_"]:not([class*="dm_"]):not(:has([class*="numberBadge"])) {
    display: none !important;
}

/* 3. The list virtualiser sometimes wraps a row in a <div>; collapse that
      wrapper too so no empty gap is left behind. */
[class*="privateChannels_"] [class*="content_"] > div:has(> li[class*="channel_"]:not([class*="dm_"]):not(:has([class*="numberBadge"]))) {
    display: none !important;
}
`;

let styleEl: HTMLStyleElement | undefined;

function applyState() {
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "vc-hide-sidebar-tabs";
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = settings.store.hidden ? CSS : "";
}

const settings = definePluginSettings({
    // Persisted state only — not shown in the settings UI. Defaults to hidden,
    // matching the plugin's pre-toggle behaviour (enabled = tabs hidden).
    hidden: {
        type: OptionType.CUSTOM,
        description: "Whether the DM sidebar navigation tabs are hidden",
        default: true,
        onChange: applyState
    }
});

/** A stack of nav rows — the Friends/Shop/… strip this plugin toggles. */
function TabsIcon() {
    return (
        <svg width={18} height={18} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="3" y="5" width="18" height="3.2" rx="1.6" />
            <rect x="3" y="10.4" width="18" height="3.2" rx="1.6" />
            <rect x="3" y="15.8" width="18" height="3.2" rx="1.6" />
        </svg>
    );
}

function ToggleButton() {
    const { hidden } = settings.use(["hidden"]);

    return (
        <HeaderBarButton
            tooltip={hidden ? "Show sidebar tabs" : "Hide sidebar tabs"}
            icon={TabsIcon}
            selected={hidden}
            onClick={() => { settings.store.hidden = !settings.store.hidden; }}
        />
    );
}

export default definePlugin({
    name: "HideSidebarTabs",
    description: "Hides the Friends/Library/Nitro Home/Shop/Quests links in the DM sidebar; toggle from a top-bar button. Friends & Message Requests still show when they have a notification badge.",
    authors: [{ name: "fagner", id: 0n }],
    tags: ["Appearance"],
    settings,
    managedStyle,

    dependencies: ["HeaderBarAPI"],
    headerBarButton: {
        icon: TabsIcon,
        render: ToggleButton,
        priority: 1
    },

    start() {
        applyState();
    },

    stop() {
        styleEl?.remove();
        styleEl = undefined;
    }
});
