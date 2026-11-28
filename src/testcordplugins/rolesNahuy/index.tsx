/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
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

import "./styles.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { SafetyIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import type { Guild } from "@vencord/discord-types";
import { Menu } from "@webpack/common";

import openRolesNahuyModal from "./RolesNahuyModal";

function makeContextMenuPatch(withIcon = false): NavContextMenuPatchCallback {
    return (children, props) => {
        const guild: Guild | undefined = props?.guild;
        if (!guild) return;

        const item = (
            <Menu.MenuItem
                id="vc-roles-nahuy"
                label="Roles Nahuy"
                leadingAccessory={withIcon ? { type: "icon", icon: SafetyIcon } : undefined}
                action={() => openRolesNahuyModal(guild)}
            />
        );

        // same anchor PermissionsViewer uses; fall back to a fresh group if it is missing
        const group = findGroupChildrenByChildId("privacy", children);
        if (group) {
            group.push(item);
        } else {
            children.splice(-1, 0, <Menu.MenuGroup>{item}</Menu.MenuGroup>);
        }
    };
}

export default definePlugin({
    id: "RolesNahuy",
    name: "RolesNahuy",
    description: "Pick a role and see every category and channel where it has its own permission overwrites (allow/deny), and which channels just inherit them from their category.",
    tags: ["Servers", "Roles", "Utility"],
    authors: [TestcordDevs.dsghwww_41599],

    contextMenus: {
        "guild-context": makeContextMenuPatch(),
        "guild-header-popout": makeContextMenuPatch(true)
    }
});
