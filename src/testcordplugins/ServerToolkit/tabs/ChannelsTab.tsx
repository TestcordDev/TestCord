/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TextButton } from "@components/Button";
import { ChevronSmallDownIcon, ChevronSmallRightIcon, FolderIcon } from "@components/Icons";
import type { Channel, Guild } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelStore, PermissionsBits, PermissionStore, useMemo, useState, useStateFromStores } from "@webpack/common";

import { CopyText, Section, ToolkitInput } from "../components";

const typeLabels: Partial<Record<ChannelType, string>> = {
    [ChannelType.GUILD_TEXT]: "Text",
    [ChannelType.GUILD_VOICE]: "Voice",
    [ChannelType.GUILD_ANNOUNCEMENT]: "Announcement",
    [ChannelType.ANNOUNCEMENT_THREAD]: "Announcement thread",
    [ChannelType.PUBLIC_THREAD]: "Thread",
    [ChannelType.PRIVATE_THREAD]: "Private thread",
    [ChannelType.GUILD_STAGE_VOICE]: "Stage",
    [ChannelType.GUILD_DIRECTORY]: "Directory",
    [ChannelType.GUILD_FORUM]: "Forum",
    [ChannelType.GUILD_MEDIA]: "Media",
};

interface Entry {
    channel: Channel;
    children: Entry[];
}

function groupChannels(channels: Channel[]) {
    const ordered = channels.slice().sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    const entries = new Map(ordered.map(channel => [channel.id, { channel, children: [] } as Entry]));
    const roots: Entry[] = [];
    for (const entry of entries.values()) {
        const { channel } = entry;
        const parent = entries.get(channel.parent_id);
        if (parent && (channel.isThread()
            ? !parent.channel.isThread() && parent.channel.type !== ChannelType.GUILD_CATEGORY
            : channel.type !== ChannelType.GUILD_CATEGORY && parent.channel.type === ChannelType.GUILD_CATEGORY)) {
            parent.children.push(entry);
        } else {
            roots.push(entry);
        }
    }
    return roots.sort((a, b) => Number(a.channel.type === ChannelType.GUILD_CATEGORY) - Number(b.channel.type === ChannelType.GUILD_CATEGORY));
}

function filterTree(entries: Entry[], query: string): Entry[] {
    return entries.flatMap(entry => {
        const { channel } = entry;
        if (channel.name.toLowerCase().includes(query) || channel.id.includes(query)) return [entry];
        const children = filterTree(entry.children, query);
        return children.length ? [{ channel, children }] : [];
    });
}

function ChannelEntry({ entry, searching }: { entry: Entry; searching: boolean; }) {
    const [collapsed, setCollapsed] = useState(false);
    const { channel, children } = entry;
    const category = channel.type === ChannelType.GUILD_CATEGORY;
    const expanded = searching || !collapsed;
    const Chevron = expanded ? ChevronSmallDownIcon : ChevronSmallRightIcon;
    return (
        <li>
            <div className="vc-st-record">
                <div className="vc-st-record-main">
                    {children.length && !searching ? (
                        <TextButton type="button" variant="secondary" className="vc-st-disclosure" aria-expanded={expanded} title={channel.name}
                            aria-label={`${expanded ? "Collapse" : "Expand"} ${channel.name}`} onClick={() => setCollapsed(v => !v)}>
                            <Chevron width={16} height={16} aria-hidden="true" />
                        </TextButton>
                    ) : null}
                    {category ? (
                        <span className="vc-st-icon-label"><FolderIcon width={16} height={16} aria-hidden="true" />{channel.name}</span>
                    ) : (
                        <CopyText value={channel.name} label="channel name" />
                    )}
                    {!category ? <span className="vc-st-pill">{typeLabels[channel.type] ?? `Type ${channel.type}`}</span> : null}
                </div>
                <CopyText className="vc-st-id" value={channel.id} label={category ? "category ID" : "channel ID"} />
            </div>
            {children.length && expanded ? (
                <ul className="vc-st-channel-children">
                    {children.map(child => <ChannelEntry key={child.channel.id} entry={child} searching={searching} />)}
                </ul>
            ) : null}
        </li>
    );
}

export function ChannelsTab({ guild }: { guild: Guild; }) {
    const [filter, setFilter] = useState("");
    const channels = useStateFromStores([ChannelStore, PermissionStore], () => {
        const byId = new Map(Object.values(ChannelStore.getMutableGuildChannelsForGuild(guild.id) ?? {}).map(channel => [channel.id, channel]));
        for (const thread of ChannelStore.getAllThreadsForGuild(guild.id)) byId.set(thread.id, thread);
        return Array.from(byId.values()).filter(channel => PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel));
    }, [guild.id], (before, after) => before.length === after.length && before.every((channel, i) => channel === after[i]));
    const tree = useMemo(() => groupChannels(channels), [channels]);
    const query = filter.trim().toLowerCase();
    const visible = useMemo(() => query ? filterTree(tree, query) : tree, [tree, query]);

    return (
        <Section title={`Channels (${channels.length})`}>
            <ToolkitInput fullWidth aria-label="Filter channels" placeholder="Filter by channel name or ID…" value={filter} onChange={setFilter} />
            {visible.length ? (
                <ul className="vc-st-list">
                    {visible.map(entry => <ChannelEntry key={entry.channel.id} entry={entry} searching={!!query} />)}
                </ul>
            ) : <p className="vc-st-muted">{query ? "No channels match this filter." : "No visible channels are loaded."}</p>}
        </Section>
    );
}
