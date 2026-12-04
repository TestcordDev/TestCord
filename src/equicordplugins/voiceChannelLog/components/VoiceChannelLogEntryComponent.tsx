/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./VoiceChannelLogEntryComponent.css";

import { Paragraph } from "@components/Paragraph";
import { openUserProfile } from "@utils/discord";
import { Channel } from "@vencord/discord-types";
import { ApplicationStore, Clickable, closeAllModals, IconUtils, Modal, NavigationRouter, openModal, showToast, Timestamp, Toasts, Tooltip, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";

import { getCallStartTime } from "../logs";
import { formatSoundPlaySummary, getSoundPlayHistory, getSoundPlaySummary, type SoundPlayRecord } from "../soundHistory";
import { VoiceChannelLogEntry } from "../types";
import { cl, downloadSound, formatElapsedTime, getEmojiUrl, getSoundName, playSound, soundActionSignal } from "../utils";
import { openCloneSoundModal } from "./CloneSoundModal";
import EventIcon from "./VoiceChannelLogEntryIcons";

function getEventDescription(entry: VoiceChannelLogEntry): string {
    switch (entry.type) {
        case "join": return "Joined the channel";
        case "leave": return "Left the channel";
        case "move":
            if (entry.newChannelId && entry.oldChannelId && entry.channelId === entry.oldChannelId) return "Moved to another channel";
            return "Moved from another channel";
        case "soundboard": return "";
        case "server_mute": return entry.enabled ? "Server muted" : "Server unmuted";
        case "server_deafen": return entry.enabled ? "Server deafened" : "Server undeafened";
        case "self_video": return entry.enabled ? "Turned on camera" : "Turned off camera";
        case "self_stream": return entry.enabled ? "Started screensharing" : "Stopped screensharing";
        case "activity": return `Started ${entry.activityName ?? "an activity"}`;
        case "activity_stop": return `Stopped ${entry.activityName ?? "an activity"}`;
    }
}

function SoundboardActions({ soundId }: { soundId: string; }) {
    const accountId = useStateFromStores([UserStore], () => UserStore.getCurrentUser()?.id);
    const [savedHistory, setHistory] = useState<{ accountId?: string; plays: SoundPlayRecord[]; }>({ plays: [] });
    const history = savedHistory.accountId === accountId ? savedHistory.plays : [];
    const [loadError, setLoadError] = useState("");
    useEffect(() => {
        let active = true;
        setHistory({ accountId, plays: [] });
        setLoadError("");
        void getSoundPlayHistory(soundId).then(plays => { if (active) setHistory({ accountId, plays }); })
            .catch(() => { if (active) setLoadError("Could not load sound history."); });
        return () => { active = false; };
    }, [soundId, accountId]);
    const summary = getSoundPlaySummary(history);
    const showHistory = async () => {
        try {
            const signal = soundActionSignal();
            const plays = await getSoundPlayHistory(soundId);
            if (!signal.aborted) openSoundboardHistoryModal(soundId, plays);
        } catch {
            showToast("Could not load sound history. Try again.", Toasts.Type.FAILURE);
        }
    };
    return (
        <>
            <div className={cl("soundboard-history")}>
                <span>{loadError || formatSoundPlaySummary(summary)}</span>
                {summary.users.length > 0 && <span>{summary.users.slice(0, 3).map(userId => `${UserStore.getUser(userId)?.username ?? userId} (${history.filter(play => play.userId === userId).length})`).join(", ")}</span>}
            </div>
            <div className={cl("soundboard-actions")}>
                <Tooltip text="Play sound">{tooltipProps => (
                    <Clickable {...tooltipProps} className={cl("soundboard-action")} aria-label="Play sound" onClick={() => playSound(soundId)}>
                        <svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z" /></svg>
                    </Clickable>
                )}</Tooltip>
                <Tooltip text="Save sound">{tooltipProps => (
                    <Clickable {...tooltipProps} className={cl("soundboard-action")} aria-label="Save sound" onClick={() => downloadSound(soundId)}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
                    </Clickable>
                )}</Tooltip>
                <Tooltip text="Clone to server">{tooltipProps => (
                    <Clickable {...tooltipProps} className={cl("soundboard-action")} aria-label="Clone to server" onClick={() => openCloneSoundModal(soundId)}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" /></svg>
                    </Clickable>
                )}</Tooltip>
                <Tooltip text="View play history">{tooltipProps => (
                    <Clickable {...tooltipProps} className={cl("soundboard-action")} aria-label="View play history" onClick={showHistory}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2"/><path d="M12 7v5l3 2" stroke="currentColor" strokeWidth="2"/></svg>
                    </Clickable>
                )}</Tooltip>
            </div>
        </>
    );
}

function SoundboardHistoryRows({ plays, accountId }: { plays: readonly SoundPlayRecord[]; accountId: string | undefined; }) {
    const currentAccountId = useStateFromStores([UserStore], () => UserStore.getCurrentUser()?.id);
    if (!accountId || currentAccountId !== accountId) return <Paragraph>Account changed. Open sound history again.</Paragraph>;
    return plays.length ? [...plays].reverse().map((play, index) => (
        <Paragraph key={`${play.timestamp}-${play.userId}-${play.channelId}-${index}`}>
            {new Date(play.timestamp).toLocaleString()} · {UserStore.getUser(play.userId)?.username ?? play.userId} · {play.channelId}
        </Paragraph>
    )) : <Paragraph>No plays saved.</Paragraph>;
}

export function openSoundboardHistoryModal(soundId: string, plays: readonly SoundPlayRecord[]) {
    const accountId = UserStore.getCurrentUser()?.id;
    openModal(props => <Modal {...props} size="sm" title={`${getSoundName(soundId)} play history`}><SoundboardHistoryRows plays={plays} accountId={accountId} /></Modal>);
}

export function VoiceChannelLogEntryComponent({ logEntry, channel }: { logEntry: VoiceChannelLogEntry; channel: Channel; }) {
    const user = UserStore.getUser(logEntry.userId);
    const username = user?.globalName ?? user?.username ?? "Unknown";
    const elapsed = formatElapsedTime(getCallStartTime(), logEntry.timestamp);
    const description = getEventDescription(logEntry);
    return (
        <li className={cl("entry")}>
            <div className={cl("entry-timestamp")}>
                <Timestamp className={cl("timestamp")} timestamp={new Date(logEntry.timestamp)} compact isInline={false} cozyAlt />
                {elapsed && <span className={cl("elapsed")}>{elapsed}</span>}
            </div>
            {(logEntry.type === "activity" || logEntry.type === "activity_stop") && logEntry.applicationId
                ? <img className={cl("app-icon")} src={IconUtils.getApplicationIconURL({ id: logEntry.applicationId, icon: ApplicationStore.getApplication(logEntry.applicationId)?.icon })} alt={logEntry.activityName ?? "Activity"} />
                : <EventIcon type={logEntry.type} />}
            <Tooltip text={username}>{(tooltipProps: any) => <img {...tooltipProps} className={cl("avatar")} onClick={() => openUserProfile(logEntry.userId)} src={user ? user.getAvatarURL(channel.getGuildId()) : IconUtils.getDefaultAvatarURL(logEntry.userId)} alt={username} />}</Tooltip>
            <div className={cl("content")}>
                <span className={cl("username")} onClick={() => openUserProfile(logEntry.userId)}>{username}</span>
                {logEntry.type === "soundboard" ? (
                    <div className={cl("soundboard-info")}>
                        {logEntry.emoji?.name && <img className={cl("soundboard-emoji")} src={getEmojiUrl(logEntry.emoji)} alt={logEntry.emoji.name} />}
                        <span className={cl("soundboard-id")}>{logEntry.soundId ? getSoundName(logEntry.soundId) : "Unknown sound"}</span>
                        {logEntry.soundId && <SoundboardActions soundId={logEntry.soundId} />}
                    </div>
                ) : (logEntry.type === "activity" || logEntry.type === "activity_stop") && logEntry.applicationId ? (
                    <div className={cl("soundboard-info")}>
                        <span className={cl("soundboard-id")}>{description}</span>
                        <div className={cl("soundboard-actions")}>
                            <Tooltip text="View activity">{tooltipProps => <Clickable {...tooltipProps} className={cl("soundboard-action")} onClick={() => { closeAllModals(); NavigationRouter.transitionTo(`/application-directory/${logEntry.applicationId}`); }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3" /></svg></Clickable>}</Tooltip>
                        </div>
                    </div>
                ) : <span className={cl("description")}>{description}</span>}
            </div>
        </li>
    );
}
