/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

interface MemberList {
    members: Record<string, unknown>;
    rebuildMember(userId: string): void;
}

interface MemberLists {
    forEach(guildId: string | null, callback: (list: MemberList) => void): void;
}

export default definePlugin({
    id: "FixMemberPresence",
    name: "FixMemberPresence",
    description: "Keep cached member presence statuses current.",
    authors: [Devs.Ven],
    required: true,

    patches: [
        {
            find: "ChannelMemberStore",
            replacement: {
                match: /(?=GUILD_MEMBER_UPDATE:function\(\i\)\{.{0,100}?;(\i)\.forEach\(\i,\i=>\i\.rebuildMember\(\i\.id\)\)\},)/,
                replace: "PRESENCE_UPDATES:function(e){return $self.updateMembers($1,e)},"
            }
        }
    ],

    updateMembers(lists: MemberLists, { updates }: { updates: Array<{ guildId?: string | null; user: { id: string; }; }>; }) {
        const globalUsers = new Set<string>();
        for (const { guildId, user } of updates) if (guildId == null) globalUsers.add(user.id);
        const guildUsers = new Map<string, Set<string>>();
        for (const { guildId, user } of updates) {
            if (guildId == null || globalUsers.has(user.id)) continue;
            let users = guildUsers.get(guildId);
            if (!users) guildUsers.set(guildId, users = new Set());
            users.add(user.id);
        }
        let changed = false;
        const rebuild = (list: MemberList, users: Set<string>) => {
            for (const userId of users) {
                if (list.members[userId] == null) continue;
                list.rebuildMember(userId);
                changed = true;
            }
        };
        for (const [guildId, users] of guildUsers) lists.forEach(guildId, list => rebuild(list, users));
        if (globalUsers.size) lists.forEach(null, list => rebuild(list, globalUsers));
        return changed;
    }
});
