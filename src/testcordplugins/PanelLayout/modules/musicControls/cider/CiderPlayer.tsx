/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Flex } from "@components/Flex";
import { CopyIcon, ImageIcon, OpenExternalIcon } from "@components/Icons";
import { debounce } from "@shared/debounce";
import { copyWithToast, openImageModal } from "@utils/discord";
import { classes } from "@utils/misc";
import { ContextMenuApi, FluxDispatcher, Menu, React, useEffect, useState } from "@webpack/common";

import { SeekBar } from "../spotify/SeekBar";
import { usePlayerStyle } from "../usePlayerStyle";
import { errorMessage, type Track } from "./api";
import ciderStyles from "./ciderStyles.css?managed";
import { ensurePlaybackConnection, runPlaybackAction, useLivePlayback } from "./playback";
import { openCiderModal } from "./Player";

function msToHuman(ms: number) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

function Svg(path: string, label: string) {
    return () => (
        <svg
            height="24"
            width="24"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-label={label}
            focusable={false}
        >
            <path d={path} />
        </svg>
    );
}

const PlayIcon = Svg("M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z", "play");
const PauseIcon = Svg("M8 19c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2v10c0 1.1.9 2 2 2zm6-12v10c0 1.1.9 2 2 2s2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2z", "pause");
const SkipPrevIcon = Svg("M7 6c.55 0 1 .45 1 1v10c0 .55-.45 1-1 1s-1-.45-1-1V7c0-.55.45-1 1-1zm3.66 6.82l5.77 4.07c.66.47 1.58-.01 1.58-.82V7.93c0-.81-.91-1.28-1.58-.82l-5.77 4.07c-.57.4-.57 1.24 0 1.64z", "previous");
const SkipNextIcon = Svg("M7.58 16.89l5.77-4.07c.56-.4.56-1.24 0-1.63L7.58 7.11C6.91 6.65 6 7.12 6 7.93v8.14c0 .81.91 1.28 1.58.82zM16 7v10c0 .55.45 1 1 1s1-.45 1-1V7c0-.55-.45-1-1-1s-1 .45-1 1z", "next");
const RepeatIcon = Svg("M7 7h10v1.79c0 .45.54.67.85.35l2.79-2.79c.2-.2.2-.51 0-.71l-2.79-2.79c-.31-.31-.85-.09-.85.36V5H6c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1s1-.45 1-1V7zm10 10H7v-1.79c0-.45-.54-.67-.85-.35l-2.79 2.79c-.2.2-.2.51 0 .71l2.79 2.79c.31.31.85.09.85-.36V19h11c.55 0 1-.45 1-1v-4c0-.55-.45-1-1-1s-1 .45-1 1v3z", "repeat");
const ShuffleIcon = Svg("M10.59 9.17L6.12 4.7c-.39-.39-1.02-.39-1.41 0-.39.39-.39 1.02 0 1.41l4.46 4.46 1.42-1.4zm4.76-4.32l1.19 1.19L4.7 17.88c-.39.39-.39 1.02 0 1.41.39.39 1.02.39 1.41 0L17.96 7.46l1.19 1.19c.31.31.85.09.85-.36V4.5c0-.28-.22-.5-.5-.5h-3.79c-.45 0-.67.54-.36.85zm-.52 8.56l-1.41 1.41 3.13 3.13-1.2 1.2c-.31.31-.09.85.36.85h3.79c.28 0 .5-.22.5-.5v-3.79c0-.45-.54-.67-.85-.35l-1.19 1.19-3.13-3.14z", "shuffle");
const MusicNoteIcon = Svg("M10 5.4v11.1a3.5 3.5 0 1 1-2-3.16V4l13-2v12.5a3.5 3.5 0 1 1-2-3.16V4.32z", "open cider");

const debouncedSeek = debounce((seconds: number) => {
    void runPlaybackAction("playback/seek", "POST", { position: seconds }).catch(() => {});
}, 150);

function CiderContextMenu({ track, artworkUrl }: { track: Track; artworkUrl?: string; }) {
    return (
        <Menu.Menu
            navId="vc-cider-player-menu"
            onClose={() => FluxDispatcher.dispatch({ type: "CONTEXT_MENU_CLOSE" })}
            aria-label="Cider Player Menu"
        >
            <Menu.MenuItem
                id="vc-cider-open-player"
                label="Open Cider Controls"
                action={() => openCiderModal("Player")}
            />
            <Menu.MenuItem
                id="vc-cider-open-lyrics"
                label="Open Cider Lyrics"
                action={() => openCiderModal("Lyrics")}
            />
            <Menu.MenuSeparator />
            {artworkUrl && (
                <Menu.MenuItem
                    id="vc-cider-view-cover"
                    label="View Album Cover"
                    icon={ImageIcon}
                    action={() => openImageModal({ url: artworkUrl })}
                />
            )}
            {track.name && (
                <Menu.MenuItem
                    id="vc-cider-copy-track"
                    label="Copy Track Name"
                    icon={CopyIcon}
                    action={() => copyWithToast(track.name!)}
                />
            )}
            {track.artistName && (
                <Menu.MenuItem
                    id="vc-cider-copy-artist"
                    label="Copy Artist Name"
                    icon={CopyIcon}
                    action={() => copyWithToast(track.artistName!)}
                />
            )}
            {track.url?.startsWith("https://music.apple.com/") && (
                <Menu.MenuItem
                    id="vc-cider-open-apple-music"
                    label="Open in Apple Music"
                    icon={OpenExternalIcon}
                    action={() => window.open(track.url, "_blank", "noopener,noreferrer")}
                />
            )}
        </Menu.Menu>
    );
}

export function CiderPlayer() {
    usePlayerStyle(ciderStyles);

    const { connection, playback, position, problem } = useLivePlayback();
    const [actionProblem, setActionProblem] = useState("");
    const [busy, setBusy] = useState(false);
    const [coverExpanded, setCoverExpanded] = useState(false);
    const [seekPreviewMs, setSeekPreviewMs] = useState<number | null>(null);

    useEffect(() => {
        if (connection) return;

        void ensurePlaybackConnection();
        const timer = setInterval(() => void ensurePlaybackConnection(), 10_000);
        return () => clearInterval(timer);
    }, [connection]);

    const track = playback?.nowPlaying;
    if (!track || playback?.state === "stopped") return null;

    const isPlaying = playback?.state === "playing";
    const durationSec = playback?.time?.duration ?? 0;
    const durationMs = Math.round(durationSec * 1000);
    const currentMs = seekPreviewMs ?? Math.round(position * 1000);
    const artworkThumb = track.artwork?.url?.replaceAll("{w}", "96").replaceAll("{h}", "96");
    const artworkLarge = track.artwork?.url?.replaceAll("{w}", "512").replaceAll("{h}", "512");
    const safeThumb = artworkThumb?.startsWith("https://") ? artworkThumb : undefined;
    const safeLarge = artworkLarge?.startsWith("https://") ? artworkLarge : undefined;
    const status = problem || actionProblem;

    const repeatMode = (playback?.repeatMode ?? "none").toLowerCase();
    const isRepeatActive = repeatMode !== "none" && repeatMode !== "off" && repeatMode !== "";
    const isRepeatOne = repeatMode === "one";
    const isShuffleActive = !!playback?.shuffleMode;

    async function act(path: string) {
        if (busy) return;
        setBusy(true);
        setActionProblem("");
        try {
            await runPlaybackAction(path);
        } catch (error) {
            setActionProblem(errorMessage(error));
        } finally {
            setBusy(false);
        }
    }

    const handleSeekChange = (ms: number) => {
        setSeekPreviewMs(ms);
        debouncedSeek(ms / 1000);
    };

    const handleSeekCommit = (ms: number) => {
        setSeekPreviewMs(null);
        debouncedSeek(ms / 1000);
    };

    const openContext = (e: React.MouseEvent) => {
        ContextMenuApi.openContextMenu(e, () => <CiderContextMenu track={track} artworkUrl={safeLarge} />);
    };

    return (
        <div id="vc-cider-player" onContextMenu={openContext}>
            {coverExpanded && safeLarge ? (
                <div id="vc-cider-album-expanded-wrapper">
                    <img
                        src={safeLarge}
                        alt={track.albumName || track.name || "Album cover"}
                        onClick={() => setCoverExpanded(false)}
                    />
                </div>
            ) : (
                <div id="vc-cider-info-wrapper">
                    {safeThumb ? (
                        <img
                            id="vc-cider-album-image"
                            src={safeThumb}
                            alt=""
                            onClick={() => setCoverExpanded(true)}
                        />
                    ) : (
                        <div
                            className="vc-cider-cover-placeholder"
                            title="Open Cider Controls"
                            onClick={() => openCiderModal("Player")}
                        >
                            <MusicNoteIcon />
                        </div>
                    )}
                    <div id="vc-cider-titles">
                        <BaseText
                            size="sm"
                            weight="semibold"
                            id="vc-cider-song-title"
                            className="vc-cider-ellipoverflow"
                            title={track.name ?? "Cider"}
                            onClick={() => openCiderModal("Player")}
                        >
                            {track.name ?? "Cider"}
                        </BaseText>
                        {track.artistName && (
                            <BaseText
                                size="xs"
                                className="vc-cider-secondary-song-info vc-cider-ellipoverflow"
                                title={track.artistName}
                            >
                                {track.artistName}
                            </BaseText>
                        )}
                    </div>
                </div>
            )}

            {status && <div className="vc-cider-panel-problem" role="status">{status}</div>}

            {durationMs > 0 && (
                <div id="vc-cider-progress-bar">
                    <BaseText
                        size="xs"
                        weight="medium"
                        className="vc-cider-progress-time vc-cider-time-left"
                        aria-label="Progress"
                    >
                        {msToHuman(currentMs)}
                    </BaseText>
                    <SeekBar
                        initialValue={currentMs}
                        minValue={0}
                        maxValue={durationMs}
                        onValueChange={handleSeekCommit}
                        asValueChanges={handleSeekChange}
                        onValueRender={msToHuman}
                    />
                    <BaseText
                        size="xs"
                        weight="medium"
                        className="vc-cider-progress-time vc-cider-time-right"
                        aria-label="Total Duration"
                    >
                        {msToHuman(durationMs)}
                    </BaseText>
                </div>
            )}

            <Flex className="vc-cider-button-row" style={{ gap: 0 }}>
                <button
                    type="button"
                    className={classes("vc-cider-button", isShuffleActive && "vc-cider-button-active")}
                    title={isShuffleActive ? "Shuffle: On" : "Shuffle: Off"}
                    aria-label="Toggle shuffle"
                    disabled={busy}
                    onClick={() => void act("playback/shuffle/toggle")}
                >
                    <ShuffleIcon />
                </button>
                <button
                    type="button"
                    className="vc-cider-button"
                    title="Previous"
                    aria-label="Previous track"
                    disabled={busy}
                    onClick={() => void act("playback/previous")}
                >
                    <SkipPrevIcon />
                </button>
                <button
                    type="button"
                    className="vc-cider-button"
                    title={isPlaying ? "Pause" : "Play"}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    disabled={busy}
                    onClick={() => void act("playback/toggle")}
                >
                    {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
                <button
                    type="button"
                    className="vc-cider-button"
                    title="Next"
                    aria-label="Next track"
                    disabled={busy}
                    onClick={() => void act("playback/next")}
                >
                    <SkipNextIcon />
                </button>
                <button
                    type="button"
                    className={classes("vc-cider-button", isRepeatActive && "vc-cider-button-active")}
                    title={`Repeat: ${playback?.repeatMode ?? "none"}`}
                    aria-label="Toggle repeat"
                    disabled={busy}
                    onClick={() => void act("playback/repeat/toggle")}
                >
                    {isRepeatOne && <span className="vc-cider-repeat-1">1</span>}
                    <RepeatIcon />
                </button>
                <button
                    type="button"
                    className="vc-cider-button"
                    title="Open Cider Controls"
                    aria-label="Open Cider Controls"
                    onClick={() => openCiderModal("Player")}
                >
                    <MusicNoteIcon />
                </button>
            </Flex>
        </div>
    );
}
