/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import NoBlockedMessagesPlugin from "@plugins/noBlockedMessages";
import { Devs } from "@utils/constants";
import { sleep } from "@utils/misc";
import { Queue } from "@utils/Queue";
import { useForceUpdater } from "@utils/react";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { CustomEmoji, Message, ReactionEmoji, User } from "@vencord/discord-types";
import { ChannelStore, Constants, FluxDispatcher, PermissionsBits, PermissionStore, React, RestAPI, useEffect, useLayoutEffect, UserStore, UserSummaryItem } from "@webpack/common";

interface ReactionCacheEntry {
    fetched: boolean;
    users: Map<string, User>;
}

interface ReactionProps {
    message: Message;
    emoji: CustomEmoji;
    type: number;
}

let Scroll: any = null;
const queue = new Queue();
let reactions: Record<string, ReactionCacheEntry> = {};

function fetchReactions(msg: Message, emoji: ReactionEmoji, type: number) {
    const key = emoji.name + (emoji.id ? `:${emoji.id}` : "");
    return RestAPI.get({
        url: Constants.Endpoints.REACTIONS(msg.channel_id, msg.id, key),
        query: {
            limit: 100,
            type
        },
        oldFormErrors: true
    })
        .then(res => {
            for (const user of res.body) {
                FluxDispatcher.dispatch({
                    type: "USER_UPDATE",
                    user
                });
            }

            FluxDispatcher.dispatch({
                type: "MESSAGE_REACTION_ADD_USERS",
                channelId: msg.channel_id,
                messageId: msg.id,
                users: res.body,
                emoji,
                reactionType: type
            });
        })
        .catch(console.error)
        .finally(() => sleep(250));
}

// Scrolling a busy channel renders one fetch per reaction, and each queued task keeps its
// Message and ReactionEmoji reachable and waits out a 250ms sleep before the next one runs.
// Unbounded, a fast scroll through a few hundred reacted messages held every one of them
// alive and queued minutes of API calls nobody was waiting on.
//
// The bound is enforced here rather than via Queue's maxSize on purpose: a task dropped by
// Queue's overflow would never run, so `cache.fetched` would stay true and that reaction
// could never be fetched again. Skipping the enqueue instead leaves it retryable on the next
// render, and the newest reactions are the ones still on screen.
const MAX_PENDING_FETCHES = 50;

function getReactionsWithQueue(msg: Message, e: ReactionEmoji, type: number) {
    const key = `${msg.id}:${e.name}:${e.id ?? ""}:${type}`;
    const cache = reactions[key] ??= { fetched: false, users: new Map() };
    if (!cache.fetched && queue.size < MAX_PENDING_FETCHES) {
        queue.unshift(() => fetchReactions(msg, e, type));
        cache.fetched = true;
    }

    return cache.users;
}

/**
 * One client-wide `MESSAGE_REACTION_ADD_USERS` subscription instead of one per rendered
 * reaction chip. The plugin injects a component per reaction, so a channel with 50
 * messages carrying 5 reactions each installed ~250 subscribers, and every reaction
 * event anywhere in the client invoked all of them just to compare a message id.
 */
const reactionListeners = new Map<string, Set<() => void>>();

function onReactionUsers(e: { messageId?: string; }) {
    const listeners = e?.messageId && reactionListeners.get(e.messageId);
    if (!listeners) return;
    for (const listener of listeners) listener();
}

function subscribeToReactionUsers(messageId: string, listener: () => void) {
    let listeners = reactionListeners.get(messageId);
    if (!listeners) {
        listeners = new Set();
        reactionListeners.set(messageId, listeners);
        if (reactionListeners.size === 1) {
            FluxDispatcher.subscribe("MESSAGE_REACTION_ADD_USERS", onReactionUsers);
        }
    }
    listeners.add(listener);

    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            reactionListeners.delete(messageId);
            if (reactionListeners.size === 0) {
                FluxDispatcher.unsubscribe("MESSAGE_REACTION_ADD_USERS", onReactionUsers);
            }
        }
    };
}

function isChannelReadOnly(channelId: string): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (channel == null || channel.isPrivate()) return false;

    return !PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
}

function handleClickAvatar(event: React.UIEvent<HTMLElement, Event>) {
    event.stopPropagation();
}

function ReactionUsers({ message, users }: { message: Message, users: User[]; }) {
    useLayoutEffect(() => { // bc need to prevent autoscrolling
        if (Scroll?.scrollCounter > 0) {
            Scroll.setAutomaticAnchor(null);
        }
    });

    return (
        <div
            style={{ marginLeft: "0.5em", transform: "scale(0.9)" }}
        >
            <div
                onClick={handleClickAvatar}
                onKeyDown={handleClickAvatar}
                style={!settings.store.clickableAvatars ? { pointerEvents: "none" } : {}}
            >
                <UserSummaryItem
                    users={users}
                    guildId={ChannelStore.getChannel(message.channel_id)?.guild_id}
                    renderIcon={false}
                    max={5}
                    showDefaultAvatarsForNullUsers
                    showUserPopout
                />
            </div>
        </div>
    );
}

const settings = definePluginSettings({
    clickableAvatars: {
        description: "While this is enabled, clicking a reacting user's avatar will open their profile instead of adding the reaction",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    reactionLimit: {
        description: "Only show for messages with at most this many reactions",
        type: OptionType.SLIDER,
        markers: makeRange(1, 10),
        default: 8
    },
    reactorLimit: {
        description: "Only show for reactions with at most this many users who reacted (0 to always show)",
        type: OptionType.NUMBER,
        default: 0
    },
    disableReadOnlyChannels: {
        description: "Disable showing for messages sent in channels that you cannot send messages, such as announcement channels",
        type: OptionType.BOOLEAN,
        default: false
    },
});

const reactionSettings = ["reactionLimit", "reactorLimit", "disableReadOnlyChannels"] as const;

export default definePlugin({
    id: "WhoReacted",
    name: "WhoReacted",
    description: "Renders the avatars of users who reacted to a message",
    tags: ["Reactions", "Chat", "Appearance"],
    authors: [Devs.Ven, Devs.KannaDev, Devs.newwares, Devs.paige, Devs.BioTomateDE],
    settings,
    patches: [
        {
            find: ",reactionRef:",
            replacement: {
                match: /(\i)\?null:\(0,\i\.jsx\)\(\i\.\i,{className:\i\.reactionCount,.*?}\),(?<=(emoji:\i,message:\i,type:\i).+?)/,
                replace: "$&$1?null:$self.renderUsers({$2}),"
            }
        },
        {
            find: '"MessageReactionsStore"',
            replacement: {
                match: /CONNECTION_OPEN:function\(\){(\i)={}/,
                replace: "$&;$self.reactions=$1;"
            }
        },
        {

            find: "cleanAutomaticAnchor(){",
            replacement: {
                match: /constructor\(\i\)\{(?=.{0,100}(?:automaticAnchor|\.messages\.loadingMore))/,
                replace: "$&$self.setScrollObj(this);"
            }
        }
    ],

    renderUsers: ErrorBoundary.wrap(({ message, emoji, type }: ReactionProps) => {
        const forceUpdate = useForceUpdater();
        const { reactionLimit, reactorLimit, disableReadOnlyChannels } = settings.use(reactionSettings);
        const hidden = message.reactions.length > reactionLimit || (disableReadOnlyChannels && isChannelReadOnly(message.channel_id));

        // Keep hook order stable when a mounted message crosses the limit.
        useEffect(() => {
            if (hidden) return;
            return subscribeToReactionUsers(message.id, forceUpdate);
        }, [message.id, forceUpdate, hidden]);

        if (hidden) return null;

        const reactionMap = getReactionsWithQueue(message, emoji, type);
        let users = Array.from(reactionMap, ([id]) => UserStore.getUser(id)).filter(Boolean);

        if (isPluginEnabled(NoBlockedMessagesPlugin.name)) {
            users = users.filter(user => {
                const { blocked, ignored } = NoBlockedMessagesPlugin.getRelationshipStatus(user);
                return !(blocked || (ignored && NoBlockedMessagesPlugin.settings.store.alsoHideIgnoredUsers));
            });
        }

        if (users.length === 0) return null;
        if (reactorLimit !== 0 && users.length > reactorLimit) return null;

        return <ReactionUsers message={message} users={users} />;
    }, { noop: true }),

    setScrollObj(scroll: any) {
        Scroll = scroll;
    },

    set reactions(value: any) {
        reactions = value;
    }
});
