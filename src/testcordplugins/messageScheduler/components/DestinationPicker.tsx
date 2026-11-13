/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@utils/css";
import { ChannelStore, GuildChannelStore, GuildStore, IconUtils, PermissionsBits, PermissionStore, useEffect, useMemo, UserStore, useState } from "@webpack/common";

const cl = classNameFactory("vc-ms-");
const DM_GUILD = "dm";

interface Entry {
    id: string;
    name: string;
    avatar: string;
}

function guildEntries(): Entry[] {
    return [
        { id: DM_GUILD, name: "Direct Messages", avatar: "" },
        ...Object.values(GuildStore.getGuilds())
            .map(guild => ({
                id: guild.id,
                name: guild.name,
                avatar: guild.icon ? IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, canAnimate: true, size: 64 }) ?? "" : ""
            }))
            .sort((a, b) => a.name.localeCompare(b.name))
    ];
}

function dmEntries(): Entry[] {
    return ChannelStore.getSortedPrivateChannels()
        .filter(channel => PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel))
        .map(channel => {
            const user = channel.isDM() && channel.recipients?.[0] ? UserStore.getUser(channel.recipients[0]) : null;
            return {
                id: channel.id,
                name: user ? (user.globalName ?? user.username) : (channel.name || "Group DM"),
                avatar: user ? IconUtils.getUserAvatarURL(user, true, 64) : IconUtils.getChannelIconURL(channel) ?? ""
            };
        });
}

function guildChannelEntries(guildId: string): Entry[] {
    const entries = new Map<string, Entry>();
    for (const { channel } of GuildChannelStore.getSelectableChannels(guildId) ?? []) {
        if (channel.type !== 0 && channel.type !== 5) continue;
        if (!PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel)) continue;
        entries.set(channel.id, { id: channel.id, name: `# ${channel.name}`, avatar: "" });
    }

    for (const thread of ChannelStore.getAllThreadsForGuild(guildId)) {
        if (!PermissionStore.can(PermissionsBits.SEND_MESSAGES_IN_THREADS, thread)) continue;
        const parent = ChannelStore.getChannel(thread.parent_id);
        entries.set(thread.id, { id: thread.id, name: `${parent?.name ?? "Thread"} / ${thread.name}`, avatar: "" });
    }

    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function DestinationPicker({ channelId, onSelect }: { channelId: string | null; onSelect: (channelId: string) => void; }) {
    const selectedChannel = channelId ? ChannelStore.getChannel(channelId) : undefined;
    const [guildId, setGuildId] = useState<string>(
        () => selectedChannel && !selectedChannel.isPrivate() ? selectedChannel.guild_id : DM_GUILD
    );
    const [guildQuery, setGuildQuery] = useState("");
    const [channelQuery, setChannelQuery] = useState("");
    const [storeRevision, setStoreRevision] = useState(0);

    useEffect(() => {
        const selected = channelId ? ChannelStore.getChannel(channelId) : undefined;
        setGuildId(selected && !selected.isPrivate() ? selected.guild_id : DM_GUILD);
    }, [channelId]);

    useEffect(() => {
        const stores = [GuildStore, ChannelStore, GuildChannelStore, PermissionStore, UserStore];
        const invalidate = () => setStoreRevision(revision => revision + 1);
        for (const store of stores) store.addChangeListener(invalidate);
        return () => {
            for (const store of stores) store.removeChangeListener(invalidate);
        };
    }, []);

    const allGuilds = useMemo(() => guildEntries(), [storeRevision]);
    const guilds = useMemo(() => {
        const needle = guildQuery.toLowerCase();
        return needle ? allGuilds.filter(guild => guild.name.toLowerCase().includes(needle)) : allGuilds;
    }, [allGuilds, guildQuery]);
    const allChannels = useMemo(
        () => guildId === DM_GUILD ? dmEntries() : guildChannelEntries(guildId),
        [guildId, storeRevision]
    );
    const channels = useMemo(() => {
        const needle = channelQuery.toLowerCase();
        return needle ? allChannels.filter(channel => channel.name.toLowerCase().includes(needle)) : allChannels;
    }, [allChannels, channelQuery]);

    return (
        <div className={cl("picker")}>
            <div className={cl("picker-col")}>
                <input
                    type="text"
                    className={cl("picker-input")}
                    value={guildQuery}
                    onChange={event => setGuildQuery(event.currentTarget.value)}
                    placeholder="Filter servers…"
                />
                <div className={cl("picker-list")}>
                    {guilds.map(guild => (
                        <button
                            type="button"
                            key={guild.id}
                            className={cl("picker-item", { active: guild.id === guildId })}
                            onClick={() => { setGuildId(guild.id); setChannelQuery(""); }}
                        >
                            {guild.avatar
                                ? <img className={cl("picker-img")} src={guild.avatar} alt="" />
                                : <span className={cl("picker-img", "picker-img-fallback")}>{guild.name.slice(0, 2)}</span>}
                            <span className={cl("picker-name")}>{guild.name}</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className={cl("picker-col")}>
                <input
                    type="text"
                    className={cl("picker-input")}
                    value={channelQuery}
                    onChange={event => setChannelQuery(event.currentTarget.value)}
                    placeholder="Filter channels…"
                />
                <div className={cl("picker-list")}>
                    {channels.map(channel => (
                        <button
                            type="button"
                            key={channel.id}
                            className={cl("picker-item", { active: channel.id === channelId })}
                            onClick={() => onSelect(channel.id)}
                        >
                            {channel.avatar
                                ? <img className={cl("picker-img")} src={channel.avatar} alt="" />
                                : <span className={cl("picker-img", "picker-img-fallback")}>{guildId === DM_GUILD ? "@" : "#"}</span>}
                            <span className={cl("picker-name")}>{channel.name}</span>
                        </button>
                    ))}
                    {!channels.length && <span className={cl("picker-empty")}>No channels</span>}
                </div>
            </div>
        </div>
    );
}
