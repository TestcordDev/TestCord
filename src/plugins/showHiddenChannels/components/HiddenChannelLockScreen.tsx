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
import { BaseText } from "@components/BaseText";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Span } from "@components/Span";
import PermissionsViewerPlugin from "@plugins/permissionsViewer";
import openRolesAndUsersPermissionsModal from "@plugins/permissionsViewer/components/RolesAndUsersPermissions";
import { sortPermissionOverwrites } from "@plugins/permissionsViewer/utils";
import { cl, settings } from "@plugins/showHiddenChannels";
import { getUniqueUsername } from "@utils/discord";
import { LazyComponent } from "@utils/lazyReact";
import { classes } from "@utils/misc";
import { areArraysTheSame } from "@utils/react";
import { formatDurationVerbose } from "@utils/text";
import type { Channel, ForumSortOrder, GuildMember, Role, User } from "@vencord/discord-types";
import { ChannelFlags, ChannelType, ForumLayout, VideoQualityMode } from "@vencord/discord-types/enums";
import { filters, findByPropsLazy, findComponentByCodeLazy, findCssClassesLazy, mapMangledModuleLazy } from "@webpack";
import {
    ChannelStore,
    Clickable,
    EmojiStore,
    GuildMemberStore,
    GuildRoleStore,
    GuildStore,
    Parser,
    PermissionsBits,
    PermissionStore,
    showToast,
    SnowflakeUtils,
    Timestamp,
    Toasts,
    Tooltip,
    useRef,
    UserStore,
    useStateFromStores,
    VoiceStateStore
} from "@webpack/common";
import type { ReactNode } from "react";

import { PaidChannelBadge, SubscriptionTiers } from "./PaidChannel";

const ChatScrollClasses = findCssClassesLazy("auto", "managedReactiveScroller", "customTheme");
const TagComponent = findComponentByCodeLazy("#{intl::FORUM_TAG_A11Y_FILTER_BY_TAG}");

const EmojiParser = findByPropsLazy("convertSurrogateToName");
const EmojiUtils = findByPropsLazy("getURL", "getEmojiColors");

const UserPopoutModule = mapMangledModuleLazy('type:"popout",withMutualGuilds:', {
    UserPopoutWrapper: filters.componentByCode(".getCurrentUser()")
});

const UserPopoutWrapper = LazyComponent(() => UserPopoutModule.UserPopoutWrapper);

function downloadChannelAccessExport(channel: Channel) {
    const guild = GuildStore.getGuild(channel.guild_id);

    if (!guild) {
        showToast("Failed to export channel access: missing guild data.", Toasts.Type.FAILURE);
        return;
    }

    const overwrites = Object.values(channel.permissionOverwrites ?? {});
    const allowedUserIds = new Set<string>();
    const allowedRoleIds = new Set<string>();

    for (const overwrite of overwrites) {
        if ((overwrite.allow & PermissionsBits.VIEW_CHANNEL) !== PermissionsBits.VIEW_CHANNEL) continue;

        if (overwrite.type === 1) {
            allowedUserIds.add(overwrite.id);
        } else if (overwrite.type === 0 && overwrite.id !== guild.id) {
            allowedRoleIds.add(overwrite.id);
        }
    }

    const memberIds = GuildMemberStore.getMemberIds(guild.id);
    const members = memberIds
        .map(id => {
            const member = GuildMemberStore.getMember(guild.id, id);
            const user = UserStore.getUser(id);
            return member && user ? { member, user } : null;
        })
        .filter((entry): entry is { member: GuildMember; user: User; } => entry != null);

    const serializeUser = (user: User, member?: GuildMember) => ({
        id: user.id,
        username: user.username,
        globalName: user.globalName ?? null,
        displayName: getUniqueUsername(user),
        nickname: member?.nick ?? null,
        bot: user.bot ?? false
    });

    const serializeRole = (role: Role) => ({
        id: role.id,
        name: role.name,
        color: role.color,
        colorString: role.colorString ?? null,
        position: role.position
    });

    const directAllowedUsers = Array.from(allowedUserIds)
        .map(userId => {
            const member = GuildMemberStore.getMember(guild.id, userId);
            const user = UserStore.getUser(userId);
            if (!user) return null;

            return serializeUser(user, member ?? void 0);
        })
        .filter((entry): entry is ReturnType<typeof serializeUser> => entry != null);

    const allowedRoles = Array.from(allowedRoleIds)
        .map(roleId => {
            const role = GuildRoleStore.getRole(guild.id, roleId);
            if (!role) return null;

            return {
                ...serializeRole(role),
                members: members
                    .filter(({ member }) => member.roles.includes(roleId))
                    .map(({ member, user }) => serializeUser(user, member))
            };
        })
        .filter((entry): entry is ReturnType<typeof serializeRole> & { members: Array<ReturnType<typeof serializeUser>>; } => entry != null);

    const effectiveAllowedUsersMap = new Map<string, ReturnType<typeof serializeUser>>();

    for (const user of directAllowedUsers) {
        effectiveAllowedUsersMap.set(user.id, user);
    }

    for (const role of allowedRoles) {
        for (const member of role.members) {
            effectiveAllowedUsersMap.set(member.id, member);
        }
    }

    const exportData = {
        version: 1,
        exportedAt: new Date().toISOString(),
        guild: {
            id: guild.id,
            name: guild.name
        },
        channel: {
            id: channel.id,
            name: channel.name,
            type: channel.type
        },
        allowedUsers: Array.from(effectiveAllowedUsersMap.values()),
        directAllowedUsers,
        allowedRoles
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeChannelName = (channel.name || channel.id).replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "") || channel.id;

    a.href = url;
    a.download = `hidden-channel-access-${safeChannelName}-${channel.id}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast("Exported hidden channel access to JSON.", Toasts.Type.SUCCESS);
}

// Icon from the modal when clicking a message link you don't have access to view
const HiddenChannelLogo = "/assets/433e3ec4319a9d11b0cbe39342614982.svg";

const ChannelTypeNames: Partial<Record<ChannelType, string>> = {
    [ChannelType.GUILD_TEXT]: "Text",
    [ChannelType.GUILD_ANNOUNCEMENT]: "Announcement",
    [ChannelType.GUILD_FORUM]: "Forum",
    [ChannelType.GUILD_MEDIA]: "Media",
    [ChannelType.GUILD_VOICE]: "Voice",
    [ChannelType.GUILD_STAGE_VOICE]: "Stage"
};

const ForumLayoutNames: Record<ForumLayout, string> = {
    [ForumLayout.DEFAULT]: "Not set",
    [ForumLayout.LIST]: "List",
    [ForumLayout.GRID]: "Gallery"
};

const ForumSortOrderNames: Record<ForumSortOrder, string> = {
    0: "Latest activity",
    1: "Creation date"
};

const VideoQualityModeNames: Record<VideoQualityMode, string> = {
    [VideoQualityMode.AUTO]: "Auto",
    [VideoQualityMode.FULL]: "720p"
};

interface ChannelDetail {
    label: string;
    value: ReactNode;
}

function hasThreads(channel: Channel) {
    return channel.type === ChannelType.GUILD_TEXT
        || channel.type === ChannelType.GUILD_ANNOUNCEMENT
        || channel.isForumLikeChannel();
}

function formatSlowmode(seconds: number | undefined) {
    if (!seconds) {
        return "Off";
    }

    return formatDurationVerbose(seconds, "seconds");
}

function getCategoryName(channel: Channel) {
    if (channel.parent_id == null) {
        return "None";
    }

    const category = ChannelStore.getChannel(channel.parent_id);
    if (category == null || category.hasFlag(ChannelFlags.OBFUSCATED)) {
        return "Hidden Category Name";
    }

    return category.name;
}

function DateWithTooltip({ date }: { date: Date; }) {
    if (Number.isNaN(date.getTime())) return null;
    const fullDate = date.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });

    return (
        <Tooltip text={fullDate}>
            {tooltipProps => (
                <time {...tooltipProps} dateTime={date.toISOString()}>
                    {date.toLocaleDateString(undefined, { dateStyle: "long" })}
                </time>
            )}
        </Tooltip>
    );
}

function getChannelDetails(channel: Channel) {
    const details: ChannelDetail[] = [];
    const threadName = channel.isForumLikeChannel() ? "post" : "thread";

    details.push({ label: "Category", value: getCategoryName(channel) });

    const createdAt = new Date(SnowflakeUtils.extractTimestamp(channel.id));
    details.push({ label: "Created", value: <DateWithTooltip date={createdAt} /> });

    // Discord only guarantees the id, type, position and parent of obfuscated channels, other settings may be fake or missing
    if (channel.hasFlag(ChannelFlags.OBFUSCATED)) {
        return details;
    }

    if (channel.lastMessageId) {
        const date = new Date(SnowflakeUtils.extractTimestamp(channel.lastMessageId));
        if (Number.isFinite(date.getTime())) details.push({ label: channel.isForumLikeChannel() ? "Last post" : "Last message", value: <Timestamp timestamp={date} /> });
    }
    if (channel.lastPinTimestamp) {
        const date = new Date(channel.lastPinTimestamp);
        if (Number.isFinite(date.getTime())) details.push({ label: "Last message pin", value: <Timestamp timestamp={date} /> });
    }

    // Announcement channels don't support slowmode
    if (channel.type !== ChannelType.GUILD_ANNOUNCEMENT) {
        const slowmodeLabel = channel.isForumLikeChannel() ? "Post slowmode" : "Slowmode";
        details.push({ label: slowmodeLabel, value: formatSlowmode(channel.rateLimitPerUser) });
    }

    if (channel.isForumLikeChannel()) {
        details.push({ label: "Slowmode in posts", value: formatSlowmode(channel.defaultThreadRateLimitPerUser) });
    }

    if (hasThreads(channel)) {
        // Discord falls back to 3 days when the channel doesn't set it
        const autoArchiveMinutes = channel.defaultAutoArchiveDuration ?? 4320;
        details.push({
            label: `Hides inactive ${threadName}s after`,
            value: formatDurationVerbose(autoArchiveMinutes, "minutes")
        });
    }

    if (channel.isForumChannel()) {
        details.push({ label: "Default layout", value: ForumLayoutNames[channel.getDefaultLayout()] });
    }

    if (channel.isForumLikeChannel()) {
        details.push({ label: "Default sort order", value: ForumSortOrderNames[channel.getDefaultSortOrder()] });
    }

    if (channel.isGuildVocal()) {
        // Stage channels are capped at 64 kbps regardless of the stored bitrate
        const bitrate = channel.isGuildStageVoice() ? Math.min(channel.bitrate, 64000) : channel.bitrate;
        details.push({ label: "Bitrate", value: `${Math.round(bitrate / 1000)} kbps` });

        const userLimit = channel.userLimit > 0 ? `${channel.userLimit} users` : "Unlimited";
        details.push({ label: "User limit", value: userLimit });

        const videoQualityMode = channel.videoQualityMode ?? VideoQualityMode.AUTO;
        details.push({ label: "Video quality", value: VideoQualityModeNames[videoQualityMode] });

        // Stage channels don't have a region setting, and null means automatic
        if (channel.isGuildVoice() && channel.rtcRegion !== undefined) {
            details.push({ label: "Region", value: channel.rtcRegion ?? "Automatic" });
        }
    }

    return details;
}

function getChannelTags(channel: Channel) {
    const tags: string[] = [];

    if (channel.nsfw) {
        tags.push("Age-restricted");
    }

    if (channel.hasFlag(ChannelFlags.IS_SPOILER_CHANNEL)) {
        tags.push("Spoiler");
    }

    if (channel.hasFlag(ChannelFlags.REQUIRE_TAG)) {
        tags.push("Posts require a tag");
    }

    return tags;
}

function ChannelHeader({ channel, isHidden }: { channel: Channel; isHidden: boolean; }) {
    const typeName = (ChannelTypeNames[channel.type] ?? "Unknown").toLowerCase();
    const isObfuscated = channel.hasFlag(ChannelFlags.OBFUSCATED);
    const tags = getChannelTags(channel);

    let title = `${isHidden ? "Hidden" : "Locked"} ${typeName} channel`;
    let description = "You don't have access, so Discord hides its name and contents.";

    if (!isObfuscated) {
        title = channel.name;
        description = isHidden
            ? `You don't have access to this ${typeName} channel.`
            : `You don't have permission to connect to this ${typeName} channel.`;
    } else if (!isHidden) {
        description = "You don't have permission to connect to this channel.";
    }

    return (
        <div className={cl("header")}>
            <img className={cl("logo")} src={HiddenChannelLogo} alt="" />

            <Heading tag="h1" className={cl("title")}>{title}</Heading>

            <PaidChannelBadge channel={channel} />

            {!isObfuscated && channel.topic && (
                <Paragraph className={cl("topic")}>
                    {Parser.parseTopic(channel.topic, true, { channelId: channel.id })}
                </Paragraph>
            )}

            <Paragraph size="md" className={cl("description")}>{description}</Paragraph>

            {!isObfuscated && tags.length > 0 && (
                <div className={cl("tags")}>
                    {tags.map(tag => (
                        <Span key={tag} size="xs" weight="semibold" defaultColor={false} className={cl("tag")}>
                            {tag}
                        </Span>
                    ))}
                </div>
            )}
        </div>
    );
}

function ForumDetails({ channel }: { channel: Channel; }) {
    const { defaultReactionEmoji, availableTags } = channel;
    return (
        <ErrorBoundary noop>
            <>
                {defaultReactionEmoji != null &&
                    <div className={cl("default-emoji-container")}>
                        <BaseText size="md">Default reaction emoji:</BaseText>
                        {Parser.defaultRules[defaultReactionEmoji.emojiName ? "emoji" : "customEmoji"].react({
                            name: defaultReactionEmoji.emojiName
                                ? EmojiParser.convertSurrogateToName(defaultReactionEmoji.emojiName)
                                : EmojiStore.getCustomEmojiById(defaultReactionEmoji.emojiId)?.name ?? "",
                            emojiId: defaultReactionEmoji.emojiId ?? void 0,
                            surrogate: defaultReactionEmoji.emojiName ?? void 0,
                            src: defaultReactionEmoji.emojiName
                                ? EmojiUtils.getURL(defaultReactionEmoji.emojiName)
                                : void 0
                        }, void 0, { key: 0 })}
                    </div>
                }
                {channel.hasFlag(ChannelFlags.REQUIRE_TAG) &&
                    <BaseText size="md">Posts on this forum require a tag to be set.</BaseText>
                }
                {availableTags && availableTags.length > 0 &&
                    <div className={cl("tags-container")}>
                        <BaseText size="lg" weight="bold">Available tags:</BaseText>
                        <div className={cl("tags")}>
                            {availableTags.map(tag => <TagComponent tag={tag} key={tag.id} />)}
                        </div>
                    </div>
                }
            </>
        </ErrorBoundary>
    );
}

const accessSettings = ["defaultAllowedUsersAndRolesDropdownState"] as const;

function ChannelAccess({ channel }: { channel: Channel; }) {
    const { defaultAllowedUsersAndRolesDropdownState } = settings.use(accessSettings);
    const guild = GuildStore.getGuild(channel.guild_id);
    if (!guild || !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)) return null;
    const overwrites = Object.values(channel.permissionOverwrites ?? {});
    if (!overwrites.length) return null;
    const allowed = overwrites.filter(({ allow }) => (allow & PermissionsBits.CONNECT) !== 0n);

    function showPermissions() {
        const permissions = sortPermissionOverwrites(overwrites.map(({ id, type, allow, deny }) => ({
            id, type, overwriteAllow: allow, overwriteDeny: deny
        })), channel.guild_id);
        openRolesAndUsersPermissionsModal(permissions, guild, channel.name);
    }

    return (
        <ErrorBoundary noop>
            <section className={cl("section")}>
                <div className={cl("allowed-users-and-roles-container")}>
                    <div className={cl("allowed-users-and-roles-container-title")}>
                        {isPluginEnabled(PermissionsViewerPlugin.name) && (
                            <Tooltip text="Permission Details">
                                {({ onMouseLeave, onMouseEnter }) => (
                                    <button
                                        onMouseLeave={onMouseLeave}
                                        onMouseEnter={onMouseEnter}
                                        className={cl("allowed-users-and-roles-container-permdetails-btn")}
                                        aria-label="Permission Details"
                                        onClick={showPermissions}
                                    >
                                        <svg
                                            width="24"
                                            height="24"
                                            viewBox="0 0 24 24"
                                        >
                                            <path fill="currentColor" d="M7 12.001C7 10.8964 6.10457 10.001 5 10.001C3.89543 10.001 3 10.8964 3 12.001C3 13.1055 3.89543 14.001 5 14.001C6.10457 14.001 7 13.1055 7 12.001ZM14 12.001C14 10.8964 13.1046 10.001 12 10.001C10.8954 10.001 10 10.8964 10 12.001C10 13.1055 10.8954 14.001 12 14.001C13.1046 14.001 14 13.1055 14 12.001ZM19 10.001C20.1046 10.001 21 10.8964 21 12.001C21 13.1055 20.1046 14.001 19 14.001C17.8954 14.001 17 13.1055 17 12.001C17 10.8964 17.8954 10.001 19 10.001Z" />
                                        </svg>
                                    </button>
                                )}
                            </Tooltip>
                        )}
                        <Tooltip text="Export Allowed Users and Roles as JSON">
                            {({ onMouseLeave, onMouseEnter }) => (
                                <button
                                    onMouseLeave={onMouseLeave}
                                    onMouseEnter={onMouseEnter}
                                    className={cl("allowed-users-and-roles-container-export-btn")}
                                    onClick={() => downloadChannelAccessExport(channel)}
                                >
                                    <svg width="24" height="24" viewBox="0 0 24 24">
                                        <path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.29a1 1 0 1 1 1.4 1.41l-4 3.99a1 1 0 0 1-1.4 0l-4-3.99a1 1 0 0 1 1.4-1.41L11 12.59V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z" />
                                    </svg>
                                </button>
                            )}
                        </Tooltip>
                        <BaseText size="lg" weight="bold">Allowed users and roles:</BaseText>
                        <Tooltip text={defaultAllowedUsersAndRolesDropdownState ? "Hide Allowed Users and Roles" : "View Allowed Users and Roles"}>
                            {({ onMouseLeave, onMouseEnter }) => (
                                <button
                                    onMouseLeave={onMouseLeave}
                                    onMouseEnter={onMouseEnter}
                                    className={cl("allowed-users-and-roles-container-toggle-btn")}
                                    onClick={() => settings.store.defaultAllowedUsersAndRolesDropdownState = !defaultAllowedUsersAndRolesDropdownState}
                                >
                                    <svg
                                        width="24"
                                        height="24"
                                        viewBox="0 0 24 24"
                                        transform={defaultAllowedUsersAndRolesDropdownState ? "scale(1 -1)" : "scale(1 1)"}
                                    >
                                        <path fill="currentColor" d="M16.59 8.59003L12 13.17L7.41 8.59003L6 10L12 16L18 10L16.59 8.59003Z" />
                                    </svg>
                                </button>
                            )}
                        </Tooltip>
                    </div>
                    {defaultAllowedUsersAndRolesDropdownState && (
                        <div className={cl("tags")}>
                            {allowed.map(({ id, type }) => (
                                <Span className={cl("tag")} key={id} size="sm">
                                    {type === 0 ? GuildRoleStore.getRole(channel.guild_id, id)?.name ?? id : GuildMemberStore.getNick(channel.guild_id, id) ?? UserStore.getUser(id)?.username ?? id}
                                </Span>
                            ))}
                        </div>
                    )}
                </div>
            </section>
        </ErrorBoundary>
    );
}

function ConnectedUser({ userId, guildId }: { userId: string; guildId: string; }) {
    const user = useStateFromStores([UserStore], () => UserStore.getUser(userId));
    const nick = useStateFromStores([GuildMemberStore], () => GuildMemberStore.getNick(guildId, userId));

    const rowRef = useRef<HTMLElement>(null);

    const name = nick ?? user?.globalName ?? user?.username ?? "Unknown user";
    const avatarUrl = user?.getAvatarURL(guildId, 40);

    return (
        <UserPopoutWrapper targetElementRef={rowRef} userId={userId} guildId={guildId} position="right" clickTrap>
            {(popoutProps: any) => (
                <Clickable {...popoutProps} innerRef={rowRef} className={cl("user")}>
                    {avatarUrl != null && <img className={cl("user-avatar")} src={avatarUrl} alt="" />}
                    <Span size="md" weight="medium" className={cl("user-name")}>{name}</Span>
                </Clickable>
            )}
        </UserPopoutWrapper>
    );
}

function ConnectedUsers({ channel }: { channel: Channel; }) {
    const userIds = useStateFromStores(
        [VoiceStateStore],
        () => Object.keys(VoiceStateStore.getVoiceStatesForChannel(channel.id) ?? {}),
        [channel.id],
        areArraysTheSame
    );

    return (
        <section className={cl("section")}>
            <Heading tag="h2" size="md" weight="semibold" className={cl("section-title")}>
                Connected{userIds.length > 0 && ` - ${userIds.length}`}
            </Heading>

            {userIds.length === 0
                ? <Paragraph size="sm" className={cl("empty")}>Nobody is connected right now.</Paragraph>
                : (
                    <div className={cl("users")}>
                        {userIds.map(userId => <ConnectedUser key={userId} userId={userId} guildId={channel.guild_id} />)}
                    </div>
                )
            }
        </section>
    );
}

function ChannelDetails({ channel }: { channel: Channel; }) {
    const details = getChannelDetails(channel);

    return (
        <section className={cl("section")}>
            <Heading tag="h2" size="md" weight="semibold" className={cl("section-title")}>Details</Heading>

            <dl className={cl("details")}>
                {details.map(({ label, value }) => (
                    <div key={label} className={cl("detail")}>
                        <dt className={cl("detail-label")}>
                            <Span size="xs" weight="medium" defaultColor={false}>{label}</Span>
                        </dt>
                        <dd className={cl("detail-value")}>
                            <Span weight="medium">{value}</Span>
                        </dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

export function HiddenChannelLockScreen({ channel }: { channel: Channel; }) {
    const isHidden = !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
    const scrollerClasses = classes(
        ChatScrollClasses.auto,
        ChatScrollClasses.customTheme,
        ChatScrollClasses.managedReactiveScroller
    );

    return (
        <div className={scrollerClasses}>
            <div className={cl("container")}>
                <ChannelHeader channel={channel} isHidden={isHidden} />
                {channel.isGuildVocal() && <ConnectedUsers channel={channel} />}
                <ChannelDetails channel={channel} />
                {!channel.hasFlag(ChannelFlags.OBFUSCATED) && channel.isForumLikeChannel() && <ForumDetails channel={channel} />}
                {!isHidden && !channel.hasFlag(ChannelFlags.OBFUSCATED) && <ChannelAccess channel={channel} />}
                <SubscriptionTiers channel={channel} />
            </div>
        </div>
    );
}
