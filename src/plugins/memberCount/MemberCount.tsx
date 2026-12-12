/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getCurrentChannel } from "@utils/discord";
import { isObjectEmpty } from "@utils/misc";
import { ChannelMemberStore, ChannelStore, GuildMemberCountStore, PermissionsBits, PermissionStore, SelectedChannelStore, ThreadMemberListStore, Tooltip, useEffect, useRef, useStateFromStores, VoiceStateStore } from "@webpack/common";

import { cl, numberFormat, settings } from ".";
import { CircleIcon } from "./CircleIcon";
import { OnlineMemberCountStore } from "./OnlineMemberCountStore";
import { VoiceIcon } from "./VoiceIcon";

function TooltipMemberCount({ guildId }: { guildId?: string; }) {
    const containerRef = useRef<HTMLDivElement | null>(null);

    const totalCount = useStateFromStores(
        [GuildMemberCountStore],
        () => guildId ? GuildMemberCountStore.getMemberCount(guildId) : null,
        [guildId]
    );

    const onlineCount = useStateFromStores(
        [OnlineMemberCountStore],
        () => guildId ? OnlineMemberCountStore.getCount(guildId) : null,
        [guildId]
    );

    const hasTotalCount = totalCount != null;

    useEffect(() => {
        if (!guildId || !hasTotalCount) return;
        const el = containerRef.current;
        // Discord's VoidTooltip eagerly renders rich tooltip nodes into a
        // hiddenVisually aria-describedby span for every guild icon at startup.
        // Only trigger channel preloading when rendered in an actually shown tooltip.
        if (!el || el.closest('[class*="hiddenVisually"]')) return;
        OnlineMemberCountStore.ensureCount(guildId);
    }, [guildId, hasTotalCount]);

    if (!hasTotalCount)
        return null;

    const formattedOnlineCount = onlineCount != null ? numberFormat(onlineCount) : "?";
    const formattedTotalCount = numberFormat(totalCount);

    return (
        <div ref={containerRef} className={cl("widget", { tooltip: true, "member-list": false })}>
            <div className={cl("container")} aria-label={`${formattedOnlineCount} online in this channel`}>
                <CircleIcon className={cl("online-count")} />
                <span className={cl("online")}>{formattedOnlineCount}</span>
            </div>

            <div className={cl("container")} aria-label={`${formattedTotalCount} total server members`}>
                <CircleIcon className={cl("total-count")} />
                <span className={cl("total")}>{formattedTotalCount}</span>
            </div>
        </div>
    );
}

function MemberListMemberCount({ tooltipGuildId }: { tooltipGuildId?: string; }) {
    const { voiceActivity } = settings.use(["voiceActivity"]);

    const currentChannel = useStateFromStores(
        [SelectedChannelStore, ChannelStore],
        () => getCurrentChannel(),
        [],
        (a, b) => a?.id === b?.id
    );

    const guildId = tooltipGuildId ?? currentChannel?.guild_id;
    const channelId = currentChannel?.id;

    const voiceActivityCount = useStateFromStores(
        [VoiceStateStore, ChannelStore, PermissionStore],
        () => {
            if (!voiceActivity || !guildId) return 0;

            const voiceStates = VoiceStateStore.getVoiceStates(guildId);
            if (!voiceStates) return 0;

            return Object.values(voiceStates)
                .filter(({ channelId }) => {
                    if (!channelId) return false;

                    const channel = ChannelStore.getChannel(channelId);
                    return channel && PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
                })
                .length;
        },
        [voiceActivity, guildId]
    );

    const totalCount = useStateFromStores(
        [GuildMemberCountStore],
        () => guildId ? GuildMemberCountStore.getMemberCount(guildId) : null,
        [guildId]
    );

    let onlineCount = useStateFromStores(
        [OnlineMemberCountStore],
        () => guildId ? OnlineMemberCountStore.getCount(guildId) : null,
        [guildId]
    );

    const memberListOnlineCount = useStateFromStores(
        [ChannelMemberStore],
        () => {
            if (!guildId) return null;

            const { groups } = ChannelMemberStore.getProps(guildId, channelId);

            if (groups.length > 0 && groups[0].id !== "unknown") {
                return groups.reduce(
                    (total, curr) => total + (curr.id === "offline" ? 0 : curr.count),
                    0
                );
            }

            return null;
        },
        [guildId, channelId]
    );

    const threadListOnlineCount = useStateFromStores(
        [ThreadMemberListStore],
        () => {
            const threadGroups = ThreadMemberListStore.getMemberListSections(channelId);

            if (threadGroups && !isObjectEmpty(threadGroups)) {
                return Object.values(threadGroups).reduce(
                    (total, curr) => total + (curr.sectionId === "offline" ? 0 : curr.userIds.length),
                    0
                );
            }

            return null;
        },
        [channelId]
    );

    if (memberListOnlineCount != null) onlineCount = memberListOnlineCount;
    if (threadListOnlineCount != null) onlineCount = threadListOnlineCount;

    useEffect(() => {
        if (guildId) {
            OnlineMemberCountStore.ensureCount(guildId);
        }
    }, [guildId]);

    if (totalCount == null)
        return null;

    const formattedVoiceCount = numberFormat(voiceActivityCount ?? 0);
    const formattedOnlineCount = onlineCount != null ? numberFormat(onlineCount) : "?";
    const formattedTotalCount = numberFormat(totalCount);

    return (
        <div className={cl("widget", { tooltip: false, "member-list": true })}>
            <Tooltip text={`${formattedOnlineCount} online in this channel`} position="bottom">
                {props => (
                    <div {...props} className={cl("container")}>
                        <CircleIcon className={cl("online-count")} />
                        <span className={cl("online")}>{formattedOnlineCount}</span>
                    </div>
                )}
            </Tooltip>

            <Tooltip text={`${formattedTotalCount} total server members`} position="bottom">
                {props => (
                    <div {...props} className={cl("container")}>
                        <CircleIcon className={cl("total-count")} />
                        <span className={cl("total")}>{formattedTotalCount}</span>
                    </div>
                )}
            </Tooltip>

            {voiceActivity && voiceActivityCount > 0 &&
                <Tooltip text={`${formattedVoiceCount} members in voice`} position="bottom">
                    {props => (
                        <div {...props} className={cl("container")}>
                            <VoiceIcon className={cl("voice-icon")} />
                            <span className={cl("voice")}>{formattedVoiceCount}</span>
                        </div>
                    )}
                </Tooltip>
            }
        </div>
    );
}

export function MemberCount({ isTooltip, tooltipGuildId }: { isTooltip?: true; tooltipGuildId?: string; }) {
    return isTooltip
        ? <TooltipMemberCount guildId={tooltipGuildId} />
        : <MemberListMemberCount tooltipGuildId={tooltipGuildId} />;
}
