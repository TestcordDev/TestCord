/*
 * Vencord userplugin: HideSidebarTabs
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Hides the Friends / Library / Nitro Home / Shop / Quests links at the top
 * of the DM sidebar. Toggle with a button in the app's top bar, right next
 * to the back/forward arrows. State is remembered across restarts.
 *
 * Exceptions, so nothing important is missed:
 *  - The Friends button reappears whenever it shows a red notification badge
 *    (pending friend requests).
 *  - The Message Requests row is a non-DM channel row like the others, so it
 *    reappears whenever it shows a red notification badge (message requests).
 *
 * The top-bar button pattern is documented in docs/top-bar-buttons.md.
 *
 * DOM facts (confirmed via DevTools):
 *  - Friends button container: class contains `friendsButtonContainer`
 *  - Nav-tab rows:  <li class="channel_… container_…">           (no `dm_`)
 *  - DM rows:       <li class="channel_… dm_… container_…">      (has `dm_`)
 *  - All of the above live inside the `privateChannels_…` sidebar.
 */

import "./style.css";

import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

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
