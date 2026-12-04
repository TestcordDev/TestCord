/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { Devs, EquicordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ChannelType } from "@vencord/discord-types/enums";
import { findByPropsLazy } from "@webpack";
import { ApplicationStore, ChannelRouter, ChannelStore, Menu, RelationshipStore, SelectedChannelStore, showToast, Toasts, UserStore, VoiceStateStore } from "@webpack/common";

import { openCloneSoundModal } from "./components/CloneSoundModal";
import { LogIcon, OpenLogsButton } from "./components/LogsButton";
import { openSoundboardHistoryModal as showSoundboardHistoryModal } from "./components/VoiceChannelLogEntryComponent";
import { openVoiceChannelLog } from "./components/VoiceChannelLogModal";
import { addLogEntry, setCallStartTime } from "./logs";
import settings from "./settings";
import { getSoundPlayHistory, recordSoundPlay, shouldNotifyVoiceAlert } from "./soundHistory";
import { EmbeddedActivityEvent, PreviousVoiceState, SoundEvent, VoiceChannelLogEntry, VoiceState } from "./types";
import { soundActionSignal, startSoundActions, stopSoundActions } from "./utils";

const { fetchApplication } = findByPropsLazy("fetchApplication");

const loggedActivities = new Set<string>();
const attemptedApplications = new Set<string>();
const previousStates = new Map<string, PreviousVoiceState>();
const existingUsers = new Set<string>();
const lastNotifiedAt = new Map<string, number>();
let clientOldChannelId: string | undefined;
let clientJoinedAt = 0;
let generation = 0;
let active = false;

function isMyChannel(channelId?: string): boolean {
    return active && !!channelId && SelectedChannelStore.getVoiceChannelId() === channelId;
}

function shouldLog(userId: string): boolean {
    return !!userId && !(settings.store.ignoreBlockedUsers && RelationshipStore.isBlocked(userId));
}

function notifyVoiceStart(userId: string, channelId: string, kind: "stream" | "camera") {
    if (settings.store.ignoreSelf && userId === UserStore.getCurrentUser()?.id) return;
    if (settings.store.onlyCurrentChannel && !isMyChannel(channelId)) return;
    const key = `${userId}:${kind}`;
    const now = Date.now();
    const cooldown = settings.store.alertCooldown * 1000;
    if (!shouldNotifyVoiceAlert(lastNotifiedAt.get(key), now, cooldown)) return;
    lastNotifiedAt.set(key, now);
    const user = UserStore.getUser(userId);
    void showNotification({
        title: kind === "stream" ? "Screen share started" : "Camera enabled",
        body: `${user?.username ?? "Someone"} ${kind === "stream" ? "started sharing their screen" : "turned on their camera"}${ChannelStore.getChannel(channelId)?.name ? ` in ${ChannelStore.getChannel(channelId)?.name}` : ""}.`,
        icon: user?.getAvatarURL(),
        color: kind === "stream" ? "#5865f2" : "#3ba55c",
        permanent: settings.store.permanent,
        onClick: () => ChannelRouter.transitionToChannel(channelId)
    }).catch(error => console.error("[VoiceChannelLog] Failed to show voice alert:", error));
}

function log(entry: Omit<VoiceChannelLogEntry, "timestamp">) {
    addLogEntry({ ...entry, timestamp: new Date() });
}

function seedVoiceStates() {
    for (const states of Object.values(VoiceStateStore.getAllVoiceStates())) {
        for (const state of Object.values(states)) {
            if (!state.channelId || !shouldLog(state.userId)) continue;
            previousStates.set(state.userId, {
                mute: state.mute,
                deaf: state.deaf,
                selfVideo: state.selfVideo,
                selfStream: state.selfStream ?? false,
                channelId: state.channelId
            });
        }
    }
}

function stopVoiceLog() {
    active = false;
    generation++;
    clientOldChannelId = undefined;
    clientJoinedAt = 0;
    stopSoundActions();
    lastNotifiedAt.clear();
    previousStates.clear();
    loggedActivities.clear();
    attemptedApplications.clear();
    existingUsers.clear();
    setCallStartTime(null);
}

function startVoiceLog(logSyntheticJoin: boolean) {
    const userId = UserStore.getCurrentUser()?.id;
    if (!userId) return;
    active = true;
    generation++;
    startSoundActions();
    seedVoiceStates();
    clientOldChannelId = SelectedChannelStore.getVoiceChannelId() ?? undefined;
    if (clientOldChannelId) {
        clientJoinedAt = Date.now();
        setCallStartTime(new Date());
        if (logSyntheticJoin && settings.store.logJoinLeave) {
            log({ type: "join", userId, channelId: clientOldChannelId });
        }
        for (const id of Object.keys(VoiceStateStore.getVoiceStatesForChannel(clientOldChannelId))) existingUsers.add(id);
    }
}

const VOICE_CHANNEL_TYPES = new Set([ChannelType.GUILD_VOICE, ChannelType.GUILD_STAGE_VOICE, ChannelType.DM, ChannelType.GROUP_DM]);

const patchChannelContextMenu: NavContextMenuPatchCallback = (children, { channel }) => {
    if (!VOICE_CHANNEL_TYPES.has(channel.type)) return;
    children.push(
        <Menu.MenuItem
            id="vc-view-voice-channel-logs"
            label="View Voice Channel Logs"
            action={() => openVoiceChannelLog(channel)}
        />
    );
};

export default definePlugin({
    id: "VoiceChannelLog",
    name: "VoiceChannelLog",
    description: "Logs voice channel activity including joins, leaves, soundboard, mute, camera, screenshare, and more.",
    tags: ["Servers", "Utility", "Voice"],
    authors: [Devs.Sqaaakoi, Devs.thororen, Devs.nyx, Devs.Moxxie, EquicordDevs.Fres, Devs.amy],
    dependencies: ["AudioPlayerAPI", "HeaderBarAPI"],
    settings,
    contextMenus: {
        "channel-context": patchChannelContextMenu
    },

    toolboxActions: {
        "Voice Channel Logs"() {
            const channelId = SelectedChannelStore.getVoiceChannelId();
            if (!channelId) return;
            const channel = ChannelStore.getChannel(channelId);
            if (channel) openVoiceChannelLog(channel);
        }
    },

    headerBarButton: {
        icon: LogIcon,
        render: OpenLogsButton
    },

    flux: {
        CONNECTION_OPEN() {
            stopVoiceLog();
            startVoiceLog(false);
        },
        LOGOUT() {
            stopVoiceLog();
        },
        VOICE_CHANNEL_SELECT({ channelId, currentVoiceChannelId }: { channelId: string | null; currentVoiceChannelId: string | null; }) {
            if (!active) return;
            const leaving = channelId == null && currentVoiceChannelId != null;
            const joining = channelId != null && currentVoiceChannelId == null;
            const oldChannel = currentVoiceChannelId ?? clientOldChannelId;

            generation++;
            previousStates.clear();
            existingUsers.clear();
            loggedActivities.clear();
            attemptedApplications.clear();
            seedVoiceStates();
            clientOldChannelId = channelId ?? undefined;

            if (leaving && oldChannel) {
                const userId = UserStore.getCurrentUser().id;
                if (settings.store.logJoinLeave) {
                    log({ type: "leave", userId, channelId: oldChannel });
                }
                setCallStartTime(null);
            } else if (joining && channelId && channelId !== oldChannel) {
                clientJoinedAt = Date.now();
                setCallStartTime(new Date());
                if (settings.store.logJoinLeave) {
                    log({ type: "join", userId: UserStore.getCurrentUser().id, channelId });
                }
            }
        },

        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            if (!active || !voiceStates?.length) return;
            const clientUserId = UserStore.getCurrentUser()?.id;
            if (!clientUserId) return;
            const suppressJoins = Date.now() - clientJoinedAt < 5000;

            for (const state of voiceStates) {
                const { userId, channelId, oldChannelId } = state;
                if (!shouldLog(userId)) {
                    previousStates.delete(userId);
                    continue;
                }

                if (oldChannelId === channelId && !previousStates.has(userId)) {
                    previousStates.set(userId, {
                        mute: state.mute,
                        deaf: state.deaf,
                        selfVideo: state.selfVideo,
                        selfStream: state.selfStream ?? false,
                        channelId
                    });
                    continue;
                }

                const prev = previousStates.get(userId);
                const inMyChannel = isMyChannel(channelId) || isMyChannel(oldChannelId);

                if (prev && channelId) {
                    if (settings.store.notifyStream && state.selfStream && !prev.selfStream) notifyVoiceStart(userId, channelId, "stream");
                    if (settings.store.notifyCamera && state.selfVideo && !prev.selfVideo) notifyVoiceStart(userId, channelId, "camera");
                }

                if (userId !== clientUserId && oldChannelId !== channelId) {
                    if (!oldChannelId && channelId) {
                        const skipJoin = suppressJoins || existingUsers.delete(userId);
                        if (!skipJoin && settings.store.logJoinLeave && isMyChannel(channelId)) {
                            log({ type: "join", userId, channelId });
                        }
                    } else if (oldChannelId && !channelId) {
                        if (settings.store.logJoinLeave && isMyChannel(oldChannelId)) {
                            log({ type: "leave", userId, channelId: oldChannelId });
                        }
                    } else if (oldChannelId && channelId) {
                        if (settings.store.logJoinLeave) {
                            if (isMyChannel(oldChannelId)) {
                                log({ type: "move", userId, channelId: oldChannelId, oldChannelId, newChannelId: channelId });
                            }
                            if (isMyChannel(channelId)) {
                                log({ type: "move", userId, channelId, oldChannelId, newChannelId: channelId });
                            }
                        }
                    }
                }

                if (prev && channelId && inMyChannel && userId !== clientUserId) {
                    if (settings.store.logMuteDeafen) {
                        if (state.mute !== prev.mute) {
                            log({ type: "server_mute", userId, channelId, enabled: state.mute });
                        }
                        if (state.deaf !== prev.deaf) {
                            log({ type: "server_deafen", userId, channelId, enabled: state.deaf });
                        }
                    }
                    if (settings.store.logVideo && state.selfVideo !== prev.selfVideo) {
                        log({ type: "self_video", userId, channelId, enabled: state.selfVideo });
                    }
                    if (settings.store.logStream && (state.selfStream ?? false) !== prev.selfStream) {
                        log({ type: "self_stream", userId, channelId, enabled: state.selfStream ?? false });
                    }
                }

                if (channelId) {
                    previousStates.set(userId, {
                        mute: state.mute,
                        deaf: state.deaf,
                        selfVideo: state.selfVideo,
                        selfStream: state.selfStream ?? false,
                        channelId
                    });
                } else {
                    previousStates.delete(userId);
                }
            }
        },

        EMBEDDED_ACTIVITY_UPDATE_V2(event: EmbeddedActivityEvent) {
            if (!settings.store.logActivity) return;
            const channelId = event.location?.channel_id;
            if (!channelId || !isMyChannel(channelId)) return;

            const appId = event.applicationId;
            const currentUserIds = new Set((event.participants ?? []).map(p => p.user_id));
            const joined: string[] = [];
            for (const p of event.participants ?? []) {
                if (!shouldLog(p.user_id)) continue;
                const dedupKey = `${p.user_id}-${appId}`;
                if (loggedActivities.has(dedupKey)) continue;
                loggedActivities.add(dedupKey);
                joined.push(p.user_id);
            }
            const left: string[] = [];
            for (const key of loggedActivities) {
                if (!key.endsWith(`-${appId}`)) continue;
                const userId = key.slice(0, -(appId.length + 1));
                if (!currentUserIds.has(userId)) {
                    loggedActivities.delete(key);
                    left.push(userId);
                }
            }
            if (!joined.length && !left.length) return;

            const app = ApplicationStore.getApplication(appId);
            const currentGeneration = generation;
            const logWithName = (activityName: string) => {
                if (generation !== currentGeneration || !isMyChannel(channelId) || !settings.store.logActivity) return;
                for (const userId of joined)
                    if (shouldLog(userId)) log({ type: "activity", userId, channelId, activityName, applicationId: appId });
                for (const userId of left)
                    if (shouldLog(userId)) log({ type: "activity_stop", userId, channelId, activityName, applicationId: appId });
            };
            if (app) {
                logWithName(app.name);
            } else if (attemptedApplications.has(appId)) {
                logWithName("Unknown activity");
            } else {
                attemptedApplications.add(appId);
                fetchApplication(appId).then(fetched => logWithName(fetched?.name ?? "Unknown activity")).catch(() => logWithName("Unknown activity"));
            }
        },

        async VOICE_CHANNEL_EFFECT_SEND(event: SoundEvent) {
            if (!settings.store.logSoundboard || !event.soundId) return;
            if (!isMyChannel(event.channelId) || !shouldLog(event.userId)) return;
            const currentGeneration = generation;
            const accountId = UserStore.getCurrentUser()?.id;
            await recordSoundPlay({ soundId: event.soundId, userId: event.userId, channelId: event.channelId, timestamp: Date.now() });
            if (generation !== currentGeneration || UserStore.getCurrentUser()?.id !== accountId || !shouldLog(event.userId) || !settings.store.logSoundboard) return;
            log({
                type: "soundboard",
                userId: event.userId,
                channelId: event.channelId,
                soundId: event.soundId,
                emoji: event.emoji
            });
        }
    },

    openCloneSoundModal(soundId: string) { openCloneSoundModal(soundId); },

    async openSoundboardHistoryModal(soundId: string) {
        const currentGeneration = generation;
        try {
            const signal = soundActionSignal();
            const plays = await getSoundPlayHistory(soundId);
            if (!signal.aborted) showSoundboardHistoryModal(soundId, plays);
        } catch {
            if (generation === currentGeneration) showToast("Could not load sound history. Try again.", Toasts.Type.FAILURE);
        }
    },

    start() {
        startVoiceLog(true);
    },

    stop() {
        stopVoiceLog();
    }
});
