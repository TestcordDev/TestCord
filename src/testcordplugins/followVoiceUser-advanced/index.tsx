/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Channel, User, VoiceState } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { Forms, Menu, React, VoiceStateStore } from "@webpack/common";

type TFollowedUserInfo = {
    lastChannelId: string | null;
    userId: string;
} | null;

interface UserContextProps {
    channel: Channel;
    user?: User | null;
    guildId?: string;
}

let followedUserInfo: TFollowedUserInfo = null;

const voiceChannelAction = findByPropsLazy("selectVoiceChannel");
const UserStore = findStoreLazy("UserStore");
// const RelationshipStore = findStoreLazy("RelationshipStore");  // Artık gerek yok

const settings = definePluginSettings({
    onlyWhenInVoice: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Only follow the user when you are in a voice channel"
    },
    leaveWhenUserLeaves: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Leave the voice channel when the user leaves. (That can cause you to sometimes enter infinite leave/join loop)"
    }
});

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: UserContextProps) => {
    const myId = UserStore.getCurrentUser()?.id;
    if (!user?.id || !myId || myId === user.id) return;
    const isFollowed = followedUserInfo?.userId === user.id;
    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuCheckboxItem
            id="fvu-adv-follow-user"
            label="Follow User"
            checked={isFollowed}
            action={() => {
                if (followedUserInfo?.userId === user.id) {
                    followedUserInfo = null;
                    return;
                }

                const targetChannelId = VoiceStateStore.getVoiceStateForUser(user.id)?.channelId ?? null;
                followedUserInfo = {
                    lastChannelId: targetChannelId,
                    userId: user.id
                };
                if (
                    targetChannelId
                    && (!settings.store.onlyWhenInVoice || VoiceStateStore.getVoiceStateForUser(myId)?.channelId != null)
                ) {
                    voiceChannelAction.selectVoiceChannel(targetChannelId);
                }
            }}
        />
    );
};

export default definePlugin({
    id: "FollowVoiceUser-Extand",
    name: "FollowVoiceUser-Extand",
    description: "Follow a friend in voice chat.",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["ContextMenuAPI"],
    settings,
    settingsAboutComponent: () => <>
        <Forms.FormText className="plugin-warning">
            This Plugin is used to follow a Friend/Friends into voice chat(s).
        </Forms.FormText>
    </>,
    flux: {
        async VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            if (!followedUserInfo) return;
            const myId = UserStore.getCurrentUser()?.id;
            if (!myId) return;
            const canFollow = !settings.store.onlyWhenInVoice
                || VoiceStateStore.getVoiceStateForUser(myId)?.channelId != null;

            voiceStates.forEach(voiceState => {
                if (!followedUserInfo) return;
                if (
                    canFollow
                    && voiceState.userId === followedUserInfo.userId
                    && voiceState.channelId
                    && voiceState.channelId !== followedUserInfo.lastChannelId
                ) {
                    followedUserInfo.lastChannelId = voiceState.channelId;
                    voiceChannelAction.selectVoiceChannel(followedUserInfo.lastChannelId);
                } else if (
                    voiceState.userId === followedUserInfo.userId
                    && !voiceState.channelId
                ) {
                    followedUserInfo.lastChannelId = null;
                    if (settings.store.leaveWhenUserLeaves) voiceChannelAction.selectVoiceChannel(null);
                }
            });
        }
    },
    contextMenus: {
        "user-context": UserContextMenuPatch
    },
    stop() {
        followedUserInfo = null;
    }
});
