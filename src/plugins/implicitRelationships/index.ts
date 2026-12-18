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

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findLazy } from "@webpack";
import { FluxDispatcher, GuildStore, RelationshipStore, SnowflakeUtils, UserAffinitiesStore, UserStore } from "@webpack/common";

const FriendsSections: { IMPLICIT?: string; } = findLazy(m => m.PENDING === "PENDING" && m.ADD_FRIEND);
let originalFriendsSectionImplicit: string | undefined;

const settings = definePluginSettings(
    {
        sortByAffinity: {
            type: OptionType.BOOLEAN,
            default: true,
            description: "Whether to sort implicit relationships by their affinity to you.",
            restartNeeded: true
        },
    }
);

export default definePlugin({
    id: "ImplicitRelationships",
    name: "ImplicitRelationships",
    description: "Shows your implicit relationships in the Friends tab.",
    tags: ["Friends", "Servers"],
    authors: [Devs.Dolfies],
    settings,

    patches: [
        // Counts header
        {
            find: "#{intl::FRIENDS_ALL_HEADER}",
            replacement: {
                match: /toString\(\)\}\);case (\i\.\i)\.PENDING/,
                replace: 'toString()});case $1.IMPLICIT:return "Implicit — "+arguments[1];case $1.BLOCKED'
            },
        },
        // No friends page
        {
            find: "FriendsEmptyState: Invalid empty state",
            replacement: {
                match: /case (\i\.\i)\.ONLINE:(?=return (\i)\.SECTION_ONLINE)/,
                replace: "case $1.ONLINE:case $1.IMPLICIT:"
            },
        },
        // Sections header
        {
            find: "#{intl::FRIENDS_SECTION_ONLINE}),className:",
            replacement: {
                match: /,{id:(\i\.\i)\.PENDING,show:.+?className:(\i\.\i)(?=\},\{id:)/,
                replace: (rest, relationShipTypes, className) => `,{id:${relationShipTypes}.IMPLICIT,show:true,className:${className},content:"Implicit"}${rest}`
            }
        },
        // Sections content
        {
            find: '"FriendsStore"',
            replacement: {
                match: /(?<=case (\i\.\i)\.SUGGESTIONS:return \d+===(\i)\.type)/,
                replace: ";case $1.IMPLICIT:return $2.type===5"
            },
        },
        // Piggyback relationship fetch
        {
            find: '"FriendsStore',
            replacement: {
                match: /(\i\.\i)\.fetchRelationships\(\)/,
                // This relationship fetch is actually completely useless, but whatevs
                replace: "$1.fetchRelationships(),$self.fetchImplicitRelationships()"
            },
        },
        // Modify sort -- thanks megu for the patch (from sortFriends)
        {
            find: "getRelationshipCounts(){",
            replacement: {
                predicate: () => settings.store.sortByAffinity,
                match: /\}\)\.sortBy\((.+?)\)\.value\(\)/,
                replace: "}).sortBy(row => $self.wrapSort(($1), row)).value()"
            }
        },

        // Add support for the nonce parameter to Discord's shitcode
        {
            find: ".REQUEST_GUILD_MEMBERS,",
            replacement: {
                match: /\.REQUEST_GUILD_MEMBERS,{/,
                replace: "$&nonce:arguments[1]?.nonce,"
            }
        },
        {
            find: "GUILD_MEMBERS_REQUEST:",
            replacement: {
                match: /presences:!!(\i)\.presences/,
                replace: "$&,nonce:$1.nonce"
            },
        },
        {
            find: ".not_found",
            replacement: {
                match: /notFound:(\i)\.not_found/,
                replace: "$&,nonce:$1.nonce"
            },
        }
    ],

    wrapSort(comparator: Function, row: any) {
        return row.type === 5
            ? (UserAffinitiesStore.getUserAffinity(row.user.id)?.communicationRank ?? 0)
            : comparator(row);
    },

    async fetchImplicitRelationships() {
        // Implicit relationships are defined as users that you:
        // 1. Have an affinity for
        // 2. Do not have a relationship with
        const userAffinities: Record<string, any>[] = UserAffinitiesStore.getUserAffinities();
        const relationships = RelationshipStore.getMutableRelationships();
        const nonFriendAffinities = userAffinities.filter(a => !RelationshipStore.getRelationshipType(a.otherUserId));
        nonFriendAffinities.forEach(a => {
            relationships.set(a.otherUserId, 5);
        });
        RelationshipStore.emitChange();

        const toRequest = nonFriendAffinities.filter(a => !UserStore.getUser(a.otherUserId));
        const allGuildIds = Object.keys(GuildStore.getGuilds());
        let count = allGuildIds.length * Math.ceil(toRequest.length / 100);
        if (count <= 0) return;

        // Clean up any prior unfinished subscription before registering a new one
        (this as any)._cleanupPendingChunkSub?.();

        const sentNonce = SnowflakeUtils.fromTimestamp(Date.now());

        // OP 8 Request Guild Members allows 100 user IDs at a time
        // Note: As we are using OP 8 here, implicit relationships who we do not share a guild
        // with will not be fetched; so, if they're not otherwise cached, they will not be shown
        // This should not be a big deal as these should be rare
        let emitTimeout: any = null;
        let fallbackTimeout: any = null;
        let cleaned = false;

        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            if (emitTimeout) {
                clearTimeout(emitTimeout);
                emitTimeout = null;
            }
            if (fallbackTimeout) {
                clearTimeout(fallbackTimeout);
                fallbackTimeout = null;
            }
            FluxDispatcher.unsubscribe("GUILD_MEMBERS_CHUNK_BATCH", callback);
            if ((this as any)._cleanupPendingChunkSub === cleanup) {
                (this as any)._cleanupPendingChunkSub = null;
            }
        };

        const debouncedEmit = () => {
            if (emitTimeout) clearTimeout(emitTimeout);
            emitTimeout = setTimeout(() => RelationshipStore.emitChange(), 50);
        };

        const callback = ({ chunks }) => {
            try {
                const chunkCount = chunks.filter(chunk => chunk.nonce === sentNonce).length;
                if (chunkCount === 0) return;

                count -= chunkCount;
                debouncedEmit();
                if (count <= 0) {
                    cleanup();
                    RelationshipStore.emitChange();
                }
            } catch (e) {
                new Logger("ImplicitRelationships").error("Error in GUILD_MEMBERS_CHUNK_BATCH handler", e);
            }
        };

        (this as any)._cleanupPendingChunkSub = cleanup;
        fallbackTimeout = setTimeout(cleanup, 30_000);
        FluxDispatcher.subscribe("GUILD_MEMBERS_CHUNK_BATCH", callback);
        for (let i = 0; i < toRequest.length; i += 100) {
            FluxDispatcher.dispatch({
                type: "GUILD_MEMBERS_REQUEST",
                guildIds: allGuildIds,
                userIds: toRequest.slice(i, i + 100).map(e => e.otherUserId),
                presences: true,
                nonce: sentNonce,
            });
        }
    },

    start() {
        originalFriendsSectionImplicit = FriendsSections.IMPLICIT;
        FriendsSections.IMPLICIT = "IMPLICIT";
    },

    stop() {
        (this as any)._cleanupPendingChunkSub?.();
        if (originalFriendsSectionImplicit === undefined) delete FriendsSections.IMPLICIT;
        else FriendsSections.IMPLICIT = originalFriendsSectionImplicit;
    }
});
