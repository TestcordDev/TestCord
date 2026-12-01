/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

import { bootEngine, onEventDeleted, onEventUpdated, shutdownEngine } from "./engine";
import { settings } from "./settings";
import { flushState, loadState } from "./store";
import managedStyle from "./styles.css?managed";
import { EventPinIcon, EventPinnerHeaderButton, openEventPinner } from "./ui";

export default definePlugin({
    id: "EventPinner",
    name: "EventPinner",
    description: "Pin server events so deleted ones are automatically recreated with the same settings and unauthorized edits are reverted when protection is enabled. Includes counters, stats, and an activity log in the header bar menu.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,
    managedStyle,

    headerBarButton: {
        icon: EventPinIcon,
        render: EventPinnerHeaderButton,
    },

    // Fallback entry point in case the header bar button is hidden (for example in stealth mode)
    contextMenus: {
        "guild-context"(children: any[], props: { guild?: { id: string; }; }) {
            const guild = props?.guild;
            if (!guild) return;

            children.push(
                <Menu.MenuGroup>
                    <Menu.MenuItem
                        id="vc-event-pinner"
                        label="Pinned Events"
                        action={() => openEventPinner(guild.id)}
                    />
                </Menu.MenuGroup>
            );
        }
    },

    flux: {
        GUILD_SCHEDULED_EVENT_DELETE: onEventDeleted,
        GUILD_SCHEDULED_EVENT_UPDATE: onEventUpdated,
    },

    start() {
        bootEngine();
        void loadState();
    },

    stop() {
        shutdownEngine();
        void flushState();
    },
});
