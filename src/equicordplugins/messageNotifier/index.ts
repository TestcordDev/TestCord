/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { EquicordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { type Channel, type MessageJSON } from "@vencord/discord-types";
import { MessageType, UserNotificationSetting } from "@vencord/discord-types/enums";
import { ChannelStore, GuildMemberStore, GuildStore, NavigationRouter, PermissionsBits, PermissionStore, PresenceStore, React, RelationshipStore, SelectedChannelStore, StreamerModeStore, UserGuildSettingsStore, UserSettingsProtoStore, UserStore } from "@webpack/common";

import { deliveryAdapters } from "./delivery";
import { ConfigEditor } from "./editor";
import { channelKindOf, cooldownKeyFor, DEFAULT_PROFILE, findFirstMatch, gateAllows, legacyRule, type MentionType, type MessageFacts, parseConfiguration, parseProfiles, parseRules, resolveProfile } from "./rules";
import { NotificationSession } from "./session";

interface MessageCreatePayload {
    guildId?: string;
    channelId?: string;
    message: MessageJSON;
    optimistic?: boolean;
}

const logger = new Logger("MessageNotifier");
const session = new NotificationSession();
let sweepTimer: ReturnType<typeof setInterval> | undefined;
let loggedOut = false;
let configurationCache: { rulesRaw: unknown; profilesRaw: unknown; value: ReturnType<typeof parseConfiguration>; } | undefined;

const settings = definePluginSettings({
    users: {
        type: OptionType.STRING,
        description: "Comma separated list of user ids to get message toasts for.",
        default: "",
        isValid(value: string) {
            if (value === "") return true;
            const userIds = value.split(",").map(id => id.trim());
            for (const id of userIds)
                if (!/^\d+$/.test(id)) return `${id} isn't a valid user id`;
            return true;
        },
    },
    rules: {
        type: OptionType.STRING,
        description: "Ordered notification rules. Use the rule and profile editor.",
        default: "",
        hidden: true,
        isValid(value: string) { const parsed = parseRules(value); return parsed.ok || parsed.error; }
    },
    profiles: {
        type: OptionType.STRING,
        description: "Reusable delivery profiles. Use the rule and profile editor.",
        default: "",
        hidden: true,
        isValid(value: string) { const parsed = parseProfiles(value); return parsed.ok || parsed.error; }
    },
    editor: {
        type: OptionType.COMPONENT,
        component: ErrorBoundary.wrap(function NotificationSettings() {
            const { rules, profiles } = settings.use(["rules", "profiles"]);
            return React.createElement(ConfigEditor, {
                rulesRaw: rules,
                profilesRaw: profiles,
                onSave(rulesJson, profilesJson) {
                    const parsed = parseConfiguration(rulesJson, profilesJson);
                    if (!parsed.ok) return;
                    settings.store.rules = rulesJson;
                    settings.store.profiles = profilesJson;
                }
            });
        }, { noop: true })
    }
});

function configuration() {
    const rulesRaw = settings.store.rules;
    const profilesRaw = settings.store.profiles;
    if (!configurationCache || configurationCache.rulesRaw !== rulesRaw || configurationCache.profilesRaw !== profilesRaw) {
        configurationCache = { rulesRaw, profilesRaw, value: parseConfiguration(rulesRaw, profilesRaw) };
        if (!configurationCache.value.ok) logger.warn("Invalid rule/profile settings. Advanced rules are paused; repair them in MessageNotifier settings.");
    }
    return configurationCache.value;
}

function categoryIdOf(channel: Channel): string | null {
    const parent = channel.parent_id ? ChannelStore.getChannel(channel.parent_id) : null;
    if (parent?.type === 4) return parent.id;
    const grandparent = parent?.parent_id ? ChannelStore.getChannel(parent.parent_id) : null;
    return grandparent?.type === 4 ? grandparent.id : null;
}

function mentionTypesOf(message: MessageJSON, currentUserId: string): MentionType[] {
    const types: MentionType[] = [];
    if (message.mentions?.some(user => user.id === currentUserId)) types.push("user");
    if (message.mention_roles?.length) types.push("role");
    if (message.mention_everyone) {
        if (message.content?.includes("@here")) types.push("here");
        if (message.content?.includes("@everyone") || !types.includes("here")) types.push("everyone");
    }
    return types;
}

function gateState(channel: Channel, guildId: string | null, currentUserId: string) {
    return {
        dnd: (UserSettingsProtoStore.settings?.status?.status?.value ?? PresenceStore.getStatus(currentUserId)) === "dnd",
        streamerMode: Boolean(StreamerModeStore.enabled),
        muted: UserGuildSettingsStore.isGuildOrCategoryOrChannelMuted(guildId, channel.id)
            || UserGuildSettingsStore.isChannelMuted(guildId, channel.id),
        noMessages: UserGuildSettingsStore.resolvedMessageNotifications(channel) === UserNotificationSetting.NO_MESSAGES,
        selectedChannel: SelectedChannelStore.getChannelId() === channel.id,
    };
}

function syncAccount() {
    if (!loggedOut) session.syncAccount(UserStore.getCurrentUser()?.id ?? null);
}

export default definePlugin({
    authors: [EquicordDevs.cassie, EquicordDevs.mochienya],
    id: "MessageNotifier",
    name: "MessageNotifier",
    aliases: ["VipNotifications"],
    description: "Selected-user message alerts with ordered compound rules, reusable delivery profiles and opt-in notification gate overrides.",
    tags: ["Chat", "Notifications"],
    dependencies: ["AudioPlayerAPI"],
    settings,
    start() {
        if (sweepTimer !== undefined) clearInterval(sweepTimer);
        loggedOut = false;
        session.start(UserStore.getCurrentUser()?.id ?? null);
        sweepTimer = setInterval(() => session.sweep(), 30_000);
    },
    stop() {
        if (sweepTimer !== undefined) clearInterval(sweepTimer);
        sweepTimer = undefined;
        session.stop();
        configurationCache = undefined;
    },
    flux: {
        LOGOUT() {
            loggedOut = true;
            session.logout();
            configurationCache = undefined;
        },
        CONNECTION_OPEN() {
            loggedOut = false;
            syncAccount();
        },
        CURRENT_USER_UPDATE: syncAccount,
        async MESSAGE_CREATE({ message, channelId, guildId, optimistic }: MessageCreatePayload) {
            syncAccount();
            if (loggedOut || optimistic || !message?.author || !message.id || String(message.state) === "SENDING"
                || (message.type !== MessageType.DEFAULT && message.type !== MessageType.REPLY)) return;
            const me = UserStore.getCurrentUser();
            if (!me || message.author.id === me.id || RelationshipStore.isBlocked(message.author.id)) return;
            const channel = ChannelStore.getChannel(channelId || message.channel_id);
            if (!channel || (channel.guild_id && !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel))) return;
            const actualGuildId = channel.guild_id || guildId || message.guild_id || null;
            const facts: MessageFacts = {
                authorId: message.author.id,
                channelId: channel.id,
                guildId: actualGuildId,
                categoryId: categoryIdOf(channel),
                channelKind: channelKindOf(channel.type),
                authorRoleIds: actualGuildId ? message.member?.roles ?? GuildMemberStore.getMember(actualGuildId, message.author.id)?.roles ?? [] : [],
                mentionedRoleIds: message.mention_roles ?? [],
                mentionTypes: mentionTypesOf(message, me.id),
                content: message.content ?? "",
            };
            const config = configuration();
            const advanced = config.ok ? findFirstMatch(facts, config.value.rules) : null;
            const legacy = legacyRule(settings.store.users);
            const rule = advanced ?? (legacy ? findFirstMatch(facts, [legacy]) : null);
            if (!rule) return;
            // Existing selected-user settings remain independent of custom profile overrides.
            const profile = advanced && config.ok ? resolveProfile(config.value.profiles, rule.profile) : DEFAULT_PROFILE;
            if (!profile) return;
            const state = gateState(channel, facts.guildId, me.id);
            if (!gateAllows(profile, state)) return;
            const username = RelationshipStore.getNickname(facts.authorId) ?? message.author.globalName ?? message.author.username;
            const guild = facts.guildId ? GuildStore.getGuild(facts.guildId) : null;
            const location = guild ? `${guild.name}#${channel.name}` : channel.name || "their dms";
            const alert = {
                account: me.id,
                title: state.streamerMode ? "New VIP message" : `${username} sent a message`,
                body: state.streamerMode ? "Open Discord to view it." : `Click to jump to ${location}`,
                jump() {
                    syncAccount();
                    if (!loggedOut && UserStore.getCurrentUser()?.id === me.id
                        && (!channel.guild_id || PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel))) {
                        NavigationRouter.transitionTo(`/channels/${facts.guildId ?? "@me"}/${channel.id}/${message.id}`);
                    }
                }
            };
            const result = await session.deliver(message.id, cooldownKeyFor(profile, rule, facts), profile, deliveryAdapters(alert, profile, session));
            for (const [mode, success] of Object.entries(result)) {
                if (!success) logger.warn(`${mode} delivery failed or is unavailable. Check MessageNotifier profile settings and platform permissions.`);
            }
        },
    },
});
