/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, User } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import { ChannelActionCreators, ChannelActions, ChannelStore, UserProfileStore, UserStore, VoiceStateStore } from "@webpack/common";

import { openBlockedWarningModal } from "./BlockedWarningModal";
import { DetectBlockBadge } from "./DetectBlockBadge";
import { clearDetectionState, detectBlockedUsers, primeClear } from "./detection";
import managedStyle from "./styles.css?managed";

interface VoiceState {
    userId: string;
    channelId?: string;
}

const settings = definePluginSettings({
    showModal: {
        type: OptionType.BOOLEAN,
        description: "Show the blocked user warning modal",
        default: true,
        onChange: resetModalWarningState
    },
    voiceJoinModal: {
        type: OptionType.BOOLEAN,
        description: "Ask for confirmation before joining a voice channel with someone who blocked you",
        default: true,
        onChange: resetModalWarningState,
        get hidden() {
            return !settings.store.showModal;
        }
    },
    voiceLeaveModal: {
        type: OptionType.BOOLEAN,
        description: "Ask for confirmation before staying in a voice channel someone who blocked you joined",
        default: true,
        onChange: resetModalWarningState,
        get hidden() {
            return !settings.store.showModal;
        }
    },
    groupDmModal: {
        type: OptionType.BOOLEAN,
        description: "Ask for confirmation before staying in a group DM with someone who blocked you",
        default: true,
        onChange: resetModalWarningState,
        get hidden() {
            return !settings.store.showModal;
        }
    }
});

type WarningVariant = "voiceJoin" | "voiceLeave" | "group";

const MODAL_SETTING_KEYS = {
    voiceJoin: "voiceJoinModal",
    voiceLeave: "voiceLeaveModal",
    group: "groupDmModal"
} as const satisfies Record<WarningVariant, keyof typeof settings.store>;

function shouldShowModal(variant: WarningVariant) {
    return settings.store.showModal && settings.store[MODAL_SETTING_KEYS[variant]];
}

function resetModalWarningState() {
    warnedVoiceKeys.clear();
    warnedGroupChannels.clear();
    seenVoiceChannelMembers.clear();
}

const VoiceChannelActions = ChannelActions as {
    selectVoiceChannel(channelId: string | null): unknown;
};
const PrivateChannelActions = ChannelActionCreators as {
    closePrivateChannel(channelId: string): unknown;
};

const warnedVoiceKeys = new Map<string, string>();
const warnedGroupChannels = new Map<string, string>();
type PendingVoiceWarning = {
    promise: Promise<void>;
    needsRecheck: boolean;
};

const pendingVoiceJoins = new Map<string, Promise<void>>();
const pendingGroupWarnings = new Map<string, Promise<void>>();
const pendingVoiceWarnings = new Map<string, PendingVoiceWarning>();
const seenVoiceChannelMembers = new Map<string, Set<string>>();
let activeGeneration = 0;
let latestVoiceJoinAttempt = 0;

function getDisplayName(user: User | undefined) {
    if (!user) return "Unknown user";
    return user.globalName || user.username;
}

function getVoiceCandidateUserIds(channelId: string) {
    const states = VoiceStateStore.getVoiceStatesForChannel(channelId) as Record<string, VoiceState> | null;
    if (!states) return [];

    const currentUserId = UserStore.getCurrentUser()?.id;
    return Object.values(states)
        .map(state => state.userId)
        .filter(userId => userId && userId !== currentUserId);
}

function sameUserIds(left: string[], right: string[]) {
    if (left.length !== right.length) return false;
    return left.every((userId, index) => userId === right[index]);
}

async function getBlockedUsers(userIds: string[]) {
    const blockedIds = await detectBlockedUsers(userIds);
    if (!blockedIds.length) return [];

    return blockedIds.map(userId => ({
        userId,
        name: getDisplayName(UserStore.getUser(userId))
    }));
}

function shouldWarnForVoiceChannel(channel: Channel | undefined) {
    return channel != null && (
        channel.type === ChannelType.GUILD_VOICE ||
        channel.type === ChannelType.GUILD_STAGE_VOICE ||
        channel.type === ChannelType.DM ||
        channel.type === ChannelType.GROUP_DM
    );
}

async function maybeWarnBeforeVoiceJoin(channelId: string, proceed: () => void | Promise<void>) {
    if (!shouldShowModal("voiceJoin")) return void proceed();

    const pendingJoin = pendingVoiceJoins.get(channelId);
    if (pendingJoin) return pendingJoin;

    const generation = activeGeneration;
    const attemptId = latestVoiceJoinAttempt;

    const pendingPromise = (async () => {
        const channel = ChannelStore.getChannel(channelId);
        if (!shouldWarnForVoiceChannel(channel)) {
            return Promise.resolve(proceed());
        }

        const candidateUserIds = getVoiceCandidateUserIds(channelId).sort();
        const blockedUsers = await getBlockedUsers(candidateUserIds);
        if (generation !== activeGeneration || attemptId !== latestVoiceJoinAttempt) return;
        if (!blockedUsers.length) {
            return Promise.resolve(proceed());
        }

        const latestCandidateUserIds = getVoiceCandidateUserIds(channelId).sort();
        if (!latestCandidateUserIds.length || !sameUserIds(candidateUserIds, latestCandidateUserIds)) {
            return Promise.resolve(proceed());
        }

        const blockedUserIds = blockedUsers.map(user => user.userId);
        openBlockedWarningModal({
            blockedNames: blockedUsers.map(user => user.name),
            blockedUserIds,
            variant: "voiceJoin",
            onConfirm: () => {
                if (generation !== activeGeneration || attemptId !== latestVoiceJoinAttempt) return;
                void proceed();
            }
        });
    })().finally(() => {
        if (pendingVoiceJoins.get(channelId) === pendingPromise) {
            pendingVoiceJoins.delete(channelId);
        }
    });

    pendingVoiceJoins.set(channelId, pendingPromise);
    return pendingPromise;
}

async function maybeWarnForCurrentVoiceChannel(channelId: string) {
    if (!shouldShowModal("voiceLeave")) return;

    const pendingWarning = pendingVoiceWarnings.get(channelId);
    if (pendingWarning) {
        pendingWarning.needsRecheck = true;
        return pendingWarning.promise;
    }

    const generation = activeGeneration;
    const pendingState: PendingVoiceWarning = {
        promise: Promise.resolve(),
        needsRecheck: false
    };

    pendingState.promise = (async () => {
        const candidateUserIds = getVoiceCandidateUserIds(channelId).sort();
        const previousCandidateUserIds = seenVoiceChannelMembers.get(channelId);

        if (!candidateUserIds.length) {
            seenVoiceChannelMembers.delete(channelId);
            warnedVoiceKeys.delete(channelId);
            return;
        }

        const hasNewCandidateUser = previousCandidateUserIds == null || candidateUserIds.some(userId => !previousCandidateUserIds.has(userId));
        if (!hasNewCandidateUser) {
            if (previousCandidateUserIds && previousCandidateUserIds.size !== candidateUserIds.length) {
                seenVoiceChannelMembers.set(channelId, new Set(candidateUserIds));
                warnedVoiceKeys.delete(channelId);
            }
            return;
        }

        const blockedUsers = await getBlockedUsers(candidateUserIds);
        if (generation !== activeGeneration) return;

        const latestCandidateUserIds = getVoiceCandidateUserIds(channelId).sort();
        if (!latestCandidateUserIds.length) {
            seenVoiceChannelMembers.delete(channelId);
            warnedVoiceKeys.delete(channelId);
            return;
        }

        if (!sameUserIds(candidateUserIds, latestCandidateUserIds)) return;

        seenVoiceChannelMembers.set(channelId, new Set(latestCandidateUserIds));

        if (!blockedUsers.length) {
            warnedVoiceKeys.delete(channelId);
            return;
        }

        const blockedUserIds = blockedUsers.map(user => user.userId);
        const warningKey = blockedUserIds.join(",");
        if (warnedVoiceKeys.get(channelId) === warningKey) return;

        warnedVoiceKeys.set(channelId, warningKey);

        openBlockedWarningModal({
            blockedNames: blockedUsers.map(user => user.name),
            blockedUserIds,
            variant: "voiceLeave",
            onConfirm: () => {
                if (generation !== activeGeneration) return;
                void VoiceChannelActions.selectVoiceChannel(null);
            }
        });
    })().finally(() => {
        if (pendingVoiceWarnings.get(channelId) === pendingState) {
            pendingVoiceWarnings.delete(channelId);
        }

        if (pendingState.needsRecheck && generation === activeGeneration) {
            void maybeWarnForCurrentVoiceChannel(channelId);
        }
    });

    pendingVoiceWarnings.set(channelId, pendingState);
    return pendingState.promise;
}

async function maybeWarnForGroupChannel(channelId: string) {
    if (!shouldShowModal("group")) return;

    const channel = ChannelStore.getChannel(channelId);
    if (channel?.type !== ChannelType.GROUP_DM) return;
    const pendingWarning = pendingGroupWarnings.get(channelId);
    if (pendingWarning) return pendingWarning;

    const currentRecipientKey = [...channel.recipients].sort().join(",");
    if (warnedGroupChannels.get(channelId) === currentRecipientKey) return;
    const generation = activeGeneration;

    const pendingPromise = (async () => {
        const blockedUsers = await getBlockedUsers(channel.recipients);
        if (generation !== activeGeneration) return;

        const latestChannel = ChannelStore.getChannel(channelId);
        if (latestChannel?.type !== ChannelType.GROUP_DM) return;

        const latestRecipientKey = [...latestChannel.recipients].sort().join(",");
        if (latestRecipientKey !== currentRecipientKey) return;
        if (!blockedUsers.length) {
            warnedGroupChannels.delete(channelId);
            return;
        }

        warnedGroupChannels.set(channelId, latestRecipientKey);

        openBlockedWarningModal({
            blockedNames: blockedUsers.map(user => user.name),
            blockedUserIds: blockedUsers.map(user => user.userId),
            variant: "group",
            onConfirm: () => {
                if (generation !== activeGeneration) return;
                void PrivateChannelActions.closePrivateChannel(channelId);
            }
        });
    })().finally(() => {
        if (pendingGroupWarnings.get(channelId) === pendingPromise) {
            pendingGroupWarnings.delete(channelId);
        }
    });

    pendingGroupWarnings.set(channelId, pendingPromise);
    return pendingPromise;
}

let originalSelectVoiceChannel: typeof VoiceChannelActions.selectVoiceChannel | null = null;
let patchedSelectVoiceChannel: typeof VoiceChannelActions.selectVoiceChannel | null = null;
let pluginRunning = false;

export default definePlugin({
    id: "DetectBlock",
    name: "DetectBlock",
    description: "Detects users who have blocked you and warns when they appear in voice channels or group DMs.",
    authors: [
        { name: "justjxke", id: 852558183087472640n },
        { name: "irritably", id: 928787166916640838n }
    ],
    tags: ["Privacy", "Utility"],
    settings,
    managedStyle,
    flux: {
        USER_PROFILE_FETCH_SUCCESS({ userProfile }: { userProfile: { user: User; user_profile: unknown | null; }; }) {
            const userId = userProfile?.user?.id;
            if (!userId) return;
            if (userProfile.user_profile != null && UserProfileStore.getUserProfile(userId) != null) {
                primeClear(userId);
            }
        },
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (!currentUserId) return;
            const myState = VoiceStateStore.getVoiceStateForUser(currentUserId);
            if (!myState?.channelId) {
                warnedVoiceKeys.clear();
                seenVoiceChannelMembers.clear();
                return;
            }

            const seenMembers = seenVoiceChannelMembers.get(myState.channelId);
            const changedCurrentChannel = voiceStates.some(state =>
                state.userId !== currentUserId &&
                (state.channelId === myState.channelId || seenMembers?.has(state.userId))
            );

            if (!changedCurrentChannel) return;

            void maybeWarnForCurrentVoiceChannel(myState.channelId);
        },
        CHANNEL_SELECT({ channelId }: { channelId?: string; }) {
            if (!channelId) return;
            const channel = ChannelStore.getChannel(channelId);
            if (channel?.type !== ChannelType.GROUP_DM) return;

            void maybeWarnForGroupChannel(channelId);
        }
    },
    start() {
        activeGeneration++;
        pluginRunning = true;
        const orig = VoiceChannelActions.selectVoiceChannel;
        originalSelectVoiceChannel = orig;
        const wrapper = (function selectVoiceChannel(channelId: string | null) {
            if (!orig) return;
            if (!pluginRunning || channelId == null) {
                return orig.call(VoiceChannelActions, channelId);
            }

            latestVoiceJoinAttempt++;
            return maybeWarnBeforeVoiceJoin(channelId, () => {
                orig.call(VoiceChannelActions, channelId);
            });
        }) as typeof VoiceChannelActions.selectVoiceChannel;
        patchedSelectVoiceChannel = wrapper;
        VoiceChannelActions.selectVoiceChannel = wrapper;
    },
    stop() {
        activeGeneration++;
        pluginRunning = false;
        if (originalSelectVoiceChannel && VoiceChannelActions.selectVoiceChannel === patchedSelectVoiceChannel) {
            VoiceChannelActions.selectVoiceChannel = originalSelectVoiceChannel;
        }
        originalSelectVoiceChannel = null;
        patchedSelectVoiceChannel = null;

        warnedVoiceKeys.clear();
        warnedGroupChannels.clear();
        pendingVoiceJoins.clear();
        pendingGroupWarnings.clear();
        pendingVoiceWarnings.clear();
        seenVoiceChannelMembers.clear();
        clearDetectionState();
    },
    renderNicknameIcon({ userId }) {
        return <DetectBlockBadge user={UserStore.getUser(userId)} isProfile />;
    },
    renderMemberListDecorator({ user }) {
        return <DetectBlockBadge user={user} isMemberList />;
    },
    renderMessageDecoration({ message }) {
        return <DetectBlockBadge user={message?.author} isMessage />;
    }
});
