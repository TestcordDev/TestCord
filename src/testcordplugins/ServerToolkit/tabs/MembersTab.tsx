/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Guild } from "@vencord/discord-types";
import { GuildMemberCountStore, GuildMemberStore, lodash, UserStore, useState, useStateFromStores } from "@webpack/common";

import { CopyText, Section, ToolkitInput } from "../components";

const memberLimit = 500;

export function MembersTab({ guild }: { guild: Guild; }) {
    const [filter, setFilter] = useState("");
    const query = filter.trim().toLowerCase();
    const total = useStateFromStores([GuildMemberCountStore], () => GuildMemberCountStore.getMemberCount(guild.id), [guild.id]);
    const { cached, members, truncated } = useStateFromStores([GuildMemberStore, UserStore], () => {
        const all = GuildMemberStore.getMembers(guild.id);
        const members: Array<{ id: string; name: string | null; username?: string; }> = [];
        let truncated = false;
        for (const { userId: id, nick } of all) {
            const user = UserStore.getUser(id);
            if (query && !id.includes(query) && ![nick, user?.username, user?.globalName].some(name => name?.toLowerCase().includes(query))) continue;
            if (members.length === memberLimit) {
                truncated = true;
                break;
            }
            members.push({ id, name: nick || user?.globalName || user?.username || null, username: user?.username });
        }
        return { cached: all.length, members, truncated };
    }, [guild.id, query], lodash.isEqual);

    return (
        <Section title="Members">
            <p className="vc-st-muted">
                {cached.toLocaleString()} loaded{total == null ? "" : ` of ${total.toLocaleString()} total`}. The list only includes members loaded by Discord.
            </p>
            <ToolkitInput fullWidth aria-label="Filter loaded members" placeholder="Filter by name, nickname or ID…" value={filter} onChange={setFilter} />
            {truncated ? <p className="vc-st-muted">Showing the first {memberLimit} matches. Filter to narrow the list.</p> : null}
            {members.length ? (
                <ul className="vc-st-list">
                    {members.map(({ id, name, username }) => (
                        <li key={id} className="vc-st-record">
                            <div className="vc-st-record-main">
                                {name ? <CopyText value={name} label="display name" /> : <span>Unknown user</span>}
                                {username ? <CopyText value={username} label="username" className="vc-st-muted">@{username}</CopyText> : null}
                            </div>
                            <CopyText className="vc-st-id" value={id} label="user ID" />
                        </li>
                    ))}
                </ul>
            ) : <p className="vc-st-muted">{query ? "No loaded members match this filter." : "No members are loaded yet."}</p>}
        </Section>
    );
}
