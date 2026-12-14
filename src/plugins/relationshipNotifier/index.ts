/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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

import { Devs } from "@utils/constants";
import { isStartupFirstRenderComplete, runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";

import { onChannelDelete, onGuildDelete, onGuildMemberUpdate, onRelationshipRemove, removeFriend, removeGroup, removeGuild, removeRole } from "./functions";
import settings from "./settings";
import { syncAndRunChecks, syncFriends, syncGroups, syncGuilds } from "./utils";

let cancelDeferredSync: (() => void) | null = null;
let startSyncTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSyncAndRunChecks(delayMs: number) {
    if (!isStartupFirstRenderComplete()) {
        cancelDeferredSync?.();
        cancelDeferredSync = runAfterFirstRender(() => {
            cancelDeferredSync = null;
            void syncAndRunChecks();
        }, { delayMs, fallbackMs: 12_000 });
        return;
    }
    void syncAndRunChecks();
}

export default definePlugin({
    id: "RelationshipNotifier",
    name: "RelationshipNotifier",
    description: "Notifies you when a friend, group chat, or server removes you.",
    tags: ["Friends", "Notifications"],
    authors: [Devs.nick],
    settings,

    patches: [
        {
            find: "removeRelationship:(",
            replacement: {
                match: /removeRelationship:\((\i)(?:,\i)*\)=>/,
                replace: "$&($self.removeFriend($1),0)||"
            }
        },
        {
            find: "async leaveGuild(",
            replacement: {
                match: /(leaveGuild\((\i)\){)/,
                replace: "$1$self.removeGuild($2);"
            }
        },
        {
            find: "},closePrivateChannel(",
            replacement: {
                match: /(closePrivateChannel\((\i)\){)/,
                replace: "$1$self.removeGroup($2);"
            }
        },
        {
            find: "async updateMemberRoles(",
            replacement: {
                match: /(async updateMemberRoles\((\i),(\i),\i,\i,(\i)\)\{)/,
                replace: "$1$self.removeRole($2,$3,$4);"
            }
        }
    ],

    flux: {
        GUILD_CREATE: syncGuilds,
        GUILD_DELETE: onGuildDelete,
        CHANNEL_CREATE: syncGroups,
        CHANNEL_DELETE: onChannelDelete,
        RELATIONSHIP_ADD: syncFriends,
        RELATIONSHIP_UPDATE: syncFriends,
        RELATIONSHIP_REMOVE(e) {
            const pending = e?.relationship?.type != null ? onRelationshipRemove(e) : undefined;
            syncFriends();
            return pending;
        },
        CONNECTION_OPEN() {
            scheduleSyncAndRunChecks(2500);
        },
        GUILD_MEMBER_UPDATE: onGuildMemberUpdate,
    },

    async start() {
        if (!isStartupFirstRenderComplete()) {
            scheduleSyncAndRunChecks(3000);
            return;
        }
        startSyncTimer = setTimeout(() => {
            startSyncTimer = null;
            void syncAndRunChecks();
        }, 5000);
    },

    stop() {
        cancelDeferredSync?.();
        cancelDeferredSync = null;
        if (startSyncTimer !== null) {
            clearTimeout(startSyncTimer);
            startSyncTimer = null;
        }
    },

    removeFriend,
    removeGroup,
    removeGuild,
    removeRole
});
