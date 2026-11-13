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
import ErrorBoundary from "@components/ErrorBoundary";
import { useForceUpdater } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Constants, FluxDispatcher, FriendsStore, GuildStore, React, RelationshipStore, UserStore } from "@webpack/common";

const TYPING_FRIEND_IDS = new Set<string>();
const TYPING_GUILDS = new Map<string, Set<string>>();
const TYPING_USERS = new Map<string, string>();
const TYPING_LOCATIONS = new Map<string, string | null>();
const TIMERS = new Map<string, number>();
const GUILD_ICON_LISTENERS = new Set<() => void>();

const PLUS_ICON = "data:image/svg+xml;utf8," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
        <rect x="0" y="0" width="16" height="16" rx="8" fill="#e3e5e8"/>
        <path d="M8 4v8M4 8h8"
            stroke="#2b2d31"
            stroke-width="2"
            stroke-linecap="round"
        />
    </svg>`
);

interface TypingEvent {
    userId: string;
    channelId: string;
}

interface PluginNode {
    type: string;
    id: string;
}

function TypingBadge({ src, offsetY, z }: { src: string; offsetY: number; z: number; }) {
    return (
        <img
            src={src}
            style={{
                position: "absolute",
                right: settings.store.iconHorizontalOffset,
                top: "50%",
                transform: `translateY(calc(-50% + ${offsetY}px))`,
                width: 16,
                height: 16,
                borderRadius: "50%",
                border: "2px solid var(--background-secondary)",
                pointerEvents: "none",
                zIndex: z
            }}
        />
    );
}

function getTypingBadgeOffsets(count: number): number[] {
    switch (count) {
        case 1: return [0];
        case 2: return [-8, 8];
        default: return [-16, 0, 16];
    }
}

function notifyGuildIconListeners() {
    for (const listener of GUILD_ICON_LISTENERS) listener();
}

const GuildTypingIcons = ErrorBoundary.wrap(function GuildTypingIcons({ guildId }: { guildId: string; }) {
    const forceUpdate = useForceUpdater();

    React.useEffect(() => {
        GUILD_ICON_LISTENERS.add(forceUpdate);
        return () => void GUILD_ICON_LISTENERS.delete(forceUpdate);
    }, [forceUpdate]);

    if (!settings.store.showGuildIcons) return null;

    const users = [...(TYPING_GUILDS.get(guildId) ?? [])]
        .map(id => UserStore.getUser(id))
        .filter(Boolean);

    if (!users.length) return null;

    const showOverflow = users.length > 3;
    const visible = showOverflow ? users.slice(0, 2) : users.slice(0, 3);
    const offsets = getTypingBadgeOffsets(showOverflow ? 3 : visible.length);

    return (
        <div
            style={{
                position: "absolute",
                inset: 0,
                overflow: "visible",
                pointerEvents: "none"
            }}
        >
            {visible[0] && <TypingBadge src={visible[0].getAvatarURL(null, 32, true)} offsetY={offsets[0]} z={22} />}
            {visible[1] && <TypingBadge src={visible[1].getAvatarURL(null, 32, true)} offsetY={offsets[1]} z={21} />}
            {showOverflow
                ? <TypingBadge src={PLUS_ICON} offsetY={offsets[2]} z={20} />
                : visible[2] && <TypingBadge src={visible[2].getAvatarURL(null, 32, true)} offsetY={offsets[2]} z={20} />}
        </div>
    );
}, { noop: true });

function emitFriendsChange(): void {
    RelationshipStore.emitChange();
    try {
        const state = FriendsStore?.getState?.();
        if (state?.rows && typeof state.rows.clone === "function") {
            state.rows = state.rows.clone();
        }
        FriendsStore?.emitChange?.();
    } catch {}
}

function cleanupTyping(gid: string | null, userId: string): void {
    const id = String(userId);
    const wasTyping = TYPING_FRIEND_IDS.delete(id);
    const previousGuildId = gid ?? TYPING_LOCATIONS.get(id) ?? null;

    const timer = TIMERS.get(id);
    if (timer !== undefined) {
        clearTimeout(timer);
        TIMERS.delete(id);
    }

    TYPING_USERS.delete(id);
    TYPING_LOCATIONS.delete(id);

    if (wasTyping) emitFriendsChange();

    if (!previousGuildId) return;

    const set = TYPING_GUILDS.get(previousGuildId);
    set?.delete(id);
    if (set?.size === 0) TYPING_GUILDS.delete(previousGuildId);
    notifyGuildIconListeners();
}

function onTypingStart(e: TypingEvent) {
    const userId = String(e.userId);
    if (!RelationshipStore.isFriend(userId)) return;

    const channel = ChannelStore.getChannel(e.channelId);
    if (!channel) return;

    const previousGuildId = TYPING_LOCATIONS.get(userId) ?? null;
    if (previousGuildId && previousGuildId !== channel.guild_id) {
        const previousSet = TYPING_GUILDS.get(previousGuildId);
        previousSet?.delete(userId);
        if (previousSet?.size === 0) TYPING_GUILDS.delete(previousGuildId);
    }

    TYPING_FRIEND_IDS.add(userId);

    if (!channel.guild_id) {
        TYPING_USERS.set(userId, "DMs");
        TYPING_LOCATIONS.set(userId, null);

        emitFriendsChange();

        clearTimeout(TIMERS.get(userId));
        TIMERS.set(
            userId,
            window.setTimeout(() => cleanupTyping(null, userId), settings.store.typingTimeout)
        );
        notifyGuildIconListeners();

        return;
    }

    const gid = channel.guild_id;
    const guild = GuildStore.getGuild(gid);
    TYPING_USERS.set(userId, guild?.name ?? "Server");
    TYPING_LOCATIONS.set(userId, gid);

    if (!TYPING_GUILDS.has(gid)) TYPING_GUILDS.set(gid, new Set());
    TYPING_GUILDS.get(gid)!.add(userId);
    emitFriendsChange();

    clearTimeout(TIMERS.get(userId));

    TIMERS.set(
        userId,
        window.setTimeout(() => cleanupTyping(gid, userId), settings.store.typingTimeout)
    );
    notifyGuildIconListeners();
}

function onTypingStop(e: TypingEvent) {
    const id = String(e.userId);
    if (!TYPING_FRIEND_IDS.has(id) && !TIMERS.has(id)) return;

    const channel = ChannelStore.getChannel(e.channelId);
    cleanupTyping(channel?.guild_id ?? null, id);
}

const settings = definePluginSettings({
    showFriendsSection: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show a Typing section in the Friends list",
        onChange: () => emitFriendsChange(),
    },
    showGuildIcons: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show typing indicators on server icons",
    },
    typingTimeout: {
        type: OptionType.NUMBER,
        default: 9000,
        description: "Time (ms) before typing indicator clears",
    },
    iconHorizontalOffset: {
        type: OptionType.NUMBER,
        default: 0,
        description: "Horizontal offset (px) for typing indicators next to server icons",
    },
});

export default definePlugin({
    name: "TypingFriends",
    description: "See which of your friends are typing anywhere",
    tags: ["Chat", "Utility"],
    authors: [{
        name: "xylen",
        id: 0n
    }],
    settings: settings,

    patches: [
        {
            find: "#{intl::FRIENDS_ALL_HEADER}",
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /case\s+(\i\.\i)\.ONLINE:\s*return\b/,
                replace: 'case $1.TYPING:return "Typing — " + (arguments[1] ?? $self.getTypingCount());case $1.ONLINE:return '
            }
        },
        {
            find: "SECTION_ONLINE:",
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /SECTION_ONLINE:\{(.{1,200}?)renderContent:\(\)=>\(0,(\i)\.jsx\)\((\i(?:\.\i)?),\{note:(?:[^{}]|\{[^{}]*\}){1,250}\}\)\}/,
                replace: "$&,SECTION_TYPING:{$1renderContent:()=>$self.renderTypingEmptyState($2,$3)}"
            }
        },
        {
            find: "FriendsEmptyState: Invalid empty state",
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /case (\i\.\i)\.ONLINE:(?=return (\i)\.SECTION_ONLINE)/,
                replace: "case $1.TYPING:return $2.SECTION_TYPING;case $1.ONLINE:"
            }
        },
        {
            find: "#{intl::FRIENDS_SECTION_ONLINE}),className:",
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /,\{id:(\i\.\i)\.PENDING,show:.{1,200}?className:(\i(?:\.\i)?)(?=\},\{id:)/,
                replace: ',{id:$1.TYPING,show:$self.shouldShowFriendsSection(),className:$2,content:"Typing"}$&'
            }
        },
        {
            find: '"FriendsStore"',
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /(?<=case (\i\.\i)\.SUGGESTIONS:return \d+===(\i)\.type)/,
                replace: ";case $1.TYPING:return $self.isTypingFriend($2?.userId??$2?.user?.id)"
            }
        },
        {
            find: "peopleListItemRef",
            predicate: () => settings.store.showFriendsSection,
            replacement: {
                match: /subText:(\(?0,(\i)\.jsx\)\((\i(?:\.\i)?),\{[^}]{1,200}?user:(\i)[^}]{0,200}?\}\))(?=,hovered:\i)/,
                replace: 'subText:($self.isTypingFriend($4?.id)?(0,$2.jsx)("div",{children:"Typing in "+$self.getTypingLocation($4.id)}):$1)'
            }
        },
        {
            find: '("guildsnav")',
            predicate: () => settings.store.showGuildIcons,
            replacement: {
                match: /(\i)\.map\(\s*\((\i),\s*(\i)\)\s*=>\s*(\i)\(\2,\s*\3,\s*\1\.length(.{0,100}?)\)\)/g,
                replace: "$1.map(($2,$3)=>$self.wrapTreeNode($4($2,$3,$1.length$5),$2))"
            }
        },
    ],

    isTypingFriend(userId?: string | null) {
        return Boolean(userId && settings.store.showFriendsSection && TYPING_FRIEND_IDS.has(String(userId)) && RelationshipStore.isFriend(String(userId)));
    },

    getTypingCount() {
        return TYPING_FRIEND_IDS.size;
    },

    shouldShowFriendsSection() {
        return settings.store.showFriendsSection;
    },

    getTypingLocation(userId?: string | null) {
        return (userId && TYPING_USERS.get(String(userId))) || "chat";
    },

    wrapTreeNode(rendered: React.ReactNode, node: PluginNode) {
        if (node?.type !== "guild") return rendered;

        return (
            <div style={{ position: "relative", overflow: "visible" }}>
                {rendered}
                <GuildTypingIcons guildId={node.id} />
            </div>
        );
    },

    getTypingEmptyStateText() {
        return "No one is typing right now.";
    },

    renderTypingEmptyState(jsxRuntime: any, emptyStateComponent: any) {
        return (0, jsxRuntime.jsx)(emptyStateComponent, {
            note: this.getTypingEmptyStateText()
        });
    },

    start() {
        (Constants.FriendsSections as any).TYPING = "TYPING";

        FluxDispatcher.subscribe("TYPING_START", onTypingStart);
        FluxDispatcher.subscribe("TYPING_STOP", onTypingStop);
    },

    stop() {
        FluxDispatcher.unsubscribe("TYPING_START", onTypingStart);
        FluxDispatcher.unsubscribe("TYPING_STOP", onTypingStop);

        delete (Constants.FriendsSections as any).TYPING;

        for (const timer of TIMERS.values()) clearTimeout(timer);
        TIMERS.clear();

        TYPING_FRIEND_IDS.clear();
        TYPING_GUILDS.clear();
        TYPING_USERS.clear();
        TYPING_LOCATIONS.clear();
        notifyGuildIconListeners();

        emitFriendsChange();
    }
});
