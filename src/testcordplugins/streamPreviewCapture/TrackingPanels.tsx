/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelStore, GuildStore, useMemo, useState } from "@webpack/common";

import {
    getLiveStreamers,
    getLiveStreamersInChannel,
    isUserLive,
    useCaptureStatus
} from "./capture";
import { Icon } from "./Icons";
import { settings } from "./settings";
import { Avatar, Empty, LiveBadge, SectionHead } from "./ui";
import {
    channelDisplayName,
    guildNameOf,
    injectStyles,
    setChannelTracked,
    setGroupTracked,
    setGuildTracked,
    setUserTracked,
    userNameOf
} from "./utils";

export function GuildPicker() {
    injectStyles();
    const { trackedGuilds } = settings.use(["trackedGuilds"]);
    const [q, setQ] = useState("");
    useCaptureStatus(); // re-render on each poll tick to refresh LIVE badges

    const guilds = useMemo(
        () => (Object.values(GuildStore.getGuilds() as Record<string, any>) as any[])
            .sort((a, b) => String(a.name).localeCompare(String(b.name))),
        []
    );
    const tracked: string[] = trackedGuilds ?? [];
    const list = guilds.filter(g => !q || String(g.name).toLowerCase().includes(q.toLowerCase()));

    return (
        <div className="vc-spc-scope vc-spc-box">
            <SectionHead icon="server" title="Servers" hint="All voice channels in selected servers" count={tracked.length}>
                <button className="vc-spc-btn sec sm" disabled={!tracked.length} onClick={() => { settings.store.trackedGuilds = []; }}>
                    Clear all
                </button>
            </SectionHead>
            <div className="vc-spc-toolbar">
                <label className="vc-spc-search">
                    <Icon name="search" />
                    <input className="vc-spc-input" placeholder="Search servers..." aria-label="Search servers" value={q} onChange={e => setQ(e.currentTarget.value)} />
                </label>
            </div>
            <div className="vc-spc-scroll">
                {list.map(g => {
                    const live = getLiveStreamers(g.id);
                    return (
                        <div key={g.id} className="vc-spc-row">
                            <label>
                                <input type="checkbox" checked={tracked.includes(g.id)} onChange={e => setGuildTracked(g.id, e.currentTarget.checked)} />
                                <Avatar name={g.name} id={g.id} size="sm" />
                                <span className="n">{g.name}</span>
                            </label>
                            {live > 0 && <LiveBadge n={live} />}
                        </div>
                    );
                })}
                {!list.length && <Empty small icon="search" title="Nothing found" text="Try a different search query." />}
            </div>
        </div>
    );
}

export function TrackedChannelsList() {
    injectStyles();
    const { trackedChannels } = settings.use(["trackedChannels"]);
    useCaptureStatus();
    const list: string[] = trackedChannels ?? [];

    return (
        <div className="vc-spc-scope vc-spc-box">
            <SectionHead icon="voice" title="Voice Channels" hint="Individual channels" count={list.length} />
            {!list.length && (
                <Empty small icon="voice" title="No channels tracked" text='Right-click a voice channel and select "Capture Stream Previews in This Channel".' />
            )}
            {list.map(id => {
                const ch: any = ChannelStore.getChannel(id);
                const live = getLiveStreamersInChannel(id);
                return (
                    <div key={id} className="vc-spc-row">
                        <span className="main">
                            <span className="vc-spc-tile plain"><Icon name="voice" /></span>
                            <span className="two">
                                {ch
                                    ? <>
                                        <span className="n">{ch.name}</span>
                                        <small className="vc-spc-ell">{ch.guild_id ? guildNameOf(ch.guild_id) : "DM"}</small>
                                    </>
                                    : <span className="n vc-spc-muted">Channel {id} (unavailable)</span>}
                            </span>
                        </span>
                        {live > 0 && <LiveBadge n={live} />}
                        <button className="vc-spc-btn danger sm" onClick={() => setChannelTracked(id, false)}>Remove</button>
                    </div>
                );
            })}
        </div>
    );
}

export function TrackedGroupsList() {
    injectStyles();
    const { trackedGroups } = settings.use(["trackedGroups"]);
    useCaptureStatus();
    const tracked: string[] = trackedGroups ?? [];

    // all known group chats plus any already-tracked group ids even if hidden from the list
    const groups = useMemo(() => {
        const ids = new Set<string>(tracked);
        try {
            for (const ch of ((ChannelStore as any).getSortedPrivateChannels?.() ?? []) as any[])
                if (ch?.type === 3) ids.add(ch.id);
        } catch { /* ignore */ }
        return [...ids];
    }, [tracked.join(",")]);

    return (
        <div className="vc-spc-scope vc-spc-box">
            <SectionHead icon="users" title="Group Chats" hint="Streams in group calls" count={tracked.length} />
            {!groups.length && (
                <Empty small icon="users" title="No group chats found" text='Right-click a group in your DM list and select "Capture Stream Previews in This Group".' />
            )}
            <div className="vc-spc-scroll">
                {groups.map(id => {
                    const live = getLiveStreamersInChannel(id);
                    return (
                        <div key={id} className="vc-spc-row">
                            <label>
                                <input type="checkbox" checked={tracked.includes(id)} onChange={e => setGroupTracked(id, e.currentTarget.checked)} />
                                <Avatar name={channelDisplayName(id)} id={id} size="sm" />
                                <span className="n">{channelDisplayName(id)}</span>
                            </label>
                            {live > 0 && <LiveBadge n={live} />}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function TrackedUsersList() {
    injectStyles();
    const { trackedUsers } = settings.use(["trackedUsers"]);
    useCaptureStatus();
    const list: string[] = trackedUsers ?? [];

    return (
        <div className="vc-spc-scope vc-spc-box">
            <SectionHead icon="user" title="Users" hint="Wherever they stream" count={list.length} />
            {!list.length && (
                <Empty small icon="user" title="No users tracked" text='Right-click a user and select "Capture Stream Previews Everywhere".' />
            )}
            {list.map(id => {
                const name = userNameOf(null, id);
                return (
                    <div key={id} className="vc-spc-row">
                        <span className="main">
                            <Avatar name={name} id={id} size="sm" />
                            <span className="two">
                                <span className="n">{name}</span>
                                <small>{id}</small>
                            </span>
                        </span>
                        {isUserLive(id) && <LiveBadge />}
                        <button className="vc-spc-btn danger sm" onClick={() => setUserTracked(id, false)}>Remove</button>
                    </div>
                );
            })}
        </div>
    );
}
