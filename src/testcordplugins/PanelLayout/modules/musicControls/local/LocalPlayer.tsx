/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, HeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { CopyIcon, FolderIcon } from "@components/Icons";
import { debounce } from "@shared/debounce";
import { classNameFactory } from "@utils/css";
import { copyWithToast } from "@utils/discord";
import { classes } from "@utils/misc";
import { areArraysTheSame } from "@utils/react";
import { ContextMenuApi, FluxDispatcher, Menu, Popout, showToast, Slider, Toasts, useEffect, useRef, useState, useStateFromStores } from "@webpack/common";

import { settings } from "../settings";
import { SeekBar } from "../spotify/SeekBar";
import { usePlayerStyle } from "../usePlayerStyle";
import { LocalAudioStore, type LocalTrack } from "./LocalAudioStore";
import { openLocalMusicModal, useLocalPlaybackPosition } from "./LocalMusicModal";
import localStyles from "./localStyles.css?managed";
import { startLocalPresence } from "./presence";
import { formatLocalTime, parseLocalTrackFilename } from "./utils";

const cl = classNameFactory("vc-local-");
const HEADER_BAR_BUTTON_ID = "vc-music-controls-local";

function Svg(path: string, label: string) {
    return ({ width = 20, height = 20 }: { width?: number; height?: number; }) => (
        <svg
            height={height}
            width={width}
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
const StopIcon = Svg("M6 6h12v12H6z", "stop");
const SkipPrevIcon = Svg("M7 6c.55 0 1 .45 1 1v10c0 .55-.45 1-1 1s-1-.45-1-1V7c0-.55.45-1 1-1zm3.66 6.82l5.77 4.07c.66.47 1.58-.01 1.58-.82V7.93c0-.81-.91-1.28-1.58-.82l-5.77 4.07c-.57.4-.57 1.24 0 1.64z", "previous");
const SkipNextIcon = Svg("M7.58 16.89l5.77-4.07c.56-.4.56-1.24 0-1.63L7.58 7.11C6.91 6.65 6 7.12 6 7.93v8.14c0 .81.91 1.28 1.58.82zM16 7v10c0 .55.45 1 1 1s1-.45 1-1V7c0-.55-.45-1-1-1s-1 .45-1 1z", "next");
const RepeatIcon = Svg("M7 7h10v1.79c0 .45.54.67.85.35l2.79-2.79c.2-.2.2-.51 0-.71l-2.79-2.79c-.31-.31-.85-.09-.85.36V5H6c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1s1-.45 1-1V7zm10 10H7v-1.79c0-.45-.54-.67-.85-.35l-2.79 2.79c-.2.2-.2.51 0 .71l2.79 2.79c.31.31.85.09.85-.36V19h11c.55 0 1-.45 1-1v-4c0-.55-.45-1-1-1s-1 .45-1 1v3z", "repeat");
const ShuffleIcon = Svg("M10.59 9.17L6.12 4.7c-.39-.39-1.02-.39-1.41 0-.39.39-.39 1.02 0 1.41l4.46 4.46 1.42-1.4zm4.76-4.32l1.19 1.19L4.7 17.88c-.39.39-.39 1.02 0 1.41.39.39 1.02.39 1.41 0L17.96 7.46l1.19 1.19c.31.31.85.09.85-.36V4.5c0-.28-.22-.5-.5-.5h-3.79c-.45 0-.67.54-.36.85zm-.52 8.56l-1.41 1.41 3.13 3.13-1.2 1.2c-.31.31-.09.85.36.85h3.79c.28 0 .5-.22.5-.5v-3.79c0-.45-.54-.67-.85-.35l-1.19 1.19-3.13-3.14z", "shuffle");
const MusicNoteIcon = Svg("M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z", "local music");
const PlaylistIcon = Svg("M4 6h12v2H4zm0 4h12v2H4zm0 4h8v2H4zm10 0v6l5-3z", "playlist");
const RefreshIcon = Svg("M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4z", "refresh");

const debouncedVolume = debounce((v: number) => LocalAudioStore.setVolume(v), 50);

async function openFolderWithToast() {
    const err = await LocalAudioStore.openFolder();
    if (err) showToast(err, Toasts.Type.FAILURE);
}

function LocalContextMenu({ track }: { track: LocalTrack | null; }) {
    const volume = useStateFromStores([LocalAudioStore], () => LocalAudioStore.volume);

    return (
        <Menu.Menu
            navId="vc-local-player-menu"
            onClose={() => FluxDispatcher.dispatch({ type: "CONTEXT_MENU_CLOSE" })}
            aria-label="Local Music Menu"
        >
            <Menu.MenuItem
                id="vc-local-open-library"
                label="Open Local Library"
                action={openLocalMusicModal}
            />
            <Menu.MenuItem
                id="vc-local-open-folder"
                label="Open Music Folder"
                icon={FolderIcon}
                action={() => void openFolderWithToast()}
            />
            <Menu.MenuItem
                id="vc-local-refresh-songs"
                label="Refresh Songs"
                action={() => void LocalAudioStore.refreshSongs()}
            />
            {track && (
                <>
                    <Menu.MenuSeparator />
                    <Menu.MenuItem
                        id="vc-local-copy-track"
                        label="Copy Track Name"
                        icon={CopyIcon}
                        action={() => copyWithToast(track.name)}
                    />
                    {track.artist && (
                        <Menu.MenuItem
                            id="vc-local-copy-artist"
                            label="Copy Artist Name"
                            icon={CopyIcon}
                            action={() => copyWithToast(track.artist)}
                        />
                    )}
                </>
            )}
            {Menu.MenuSliderControl && (
                <>
                    <Menu.MenuSeparator />
                    <Menu.MenuControlItem
                        id="vc-local-volume"
                        label="Volume"
                        control={(props, ref) => (
                            <Menu.MenuSliderControl
                                {...props}
                                ref={ref}
                                value={volume}
                                minValue={0}
                                maxValue={100}
                                onChange={debouncedVolume}
                            />
                        )}
                    />
                </>
            )}
        </Menu.Menu>
    );
}

export function LocalPlayer() {
    usePlayerStyle(localStyles);

    const { localShowWhenIdle } = settings.use(["localShowWhenIdle"]);
    const [songs, index, track, isPlaying, isStopped, shuffle, repeat, loading, error] = useStateFromStores(
        [LocalAudioStore],
        () => [
            LocalAudioStore.songs,
            LocalAudioStore.index,
            LocalAudioStore.track,
            LocalAudioStore.isPlaying,
            LocalAudioStore.isStopped,
            LocalAudioStore.shuffle,
            LocalAudioStore.repeat,
            LocalAudioStore.loading,
            LocalAudioStore.error,
        ] as const,
        [],
        areArraysTheSame
    );

    const { position, duration, setPosition } = useLocalPlaybackPosition();

    useEffect(() => {
        void LocalAudioStore.ensureInitialized();
        if (settings.store.localRichPresence) startLocalPresence();
    }, []);

    const openContext = (e: React.MouseEvent) => {
        ContextMenuApi.openContextMenu(e, () => <LocalContextMenu track={isStopped ? null : track} />);
    };

    const hasSongs = songs.length > 0;

    if (isStopped || !track) {
        if (!localShowWhenIdle) return null;

        return (
            <div id="vc-local-player" className={cl("idle")} onContextMenu={openContext}>
                <div className={cl("idle-row")}>
                    <button
                        type="button"
                        className={cl("cover-placeholder")}
                        title="Open Local Library"
                        aria-label="Open Local Library"
                        onClick={openLocalMusicModal}
                    >
                        <MusicNoteIcon />
                    </button>
                    <div id="vc-local-titles">
                        <BaseText
                            size="sm"
                            weight="semibold"
                            id="vc-local-song-title"
                            className={cl("ellipoverflow")}
                            onClick={openLocalMusicModal}
                        >
                            Local Music
                        </BaseText>
                        <BaseText size="xs" className={classes(cl("secondary-song-info"), cl("ellipoverflow"))}>
                            {error || (hasSongs
                                ? `${songs.length} ${songs.length === 1 ? "song" : "songs"} ready`
                                : "No audio files found")}
                        </BaseText>
                    </div>
                    <div className={cl("idle-actions")}>
                        <button
                            type="button"
                            className={cl("button")}
                            title={hasSongs ? "Play" : "Refresh & Play"}
                            aria-label="Play local music"
                            onClick={() => void LocalAudioStore.togglePlay()}
                        >
                            <PlayIcon />
                        </button>
                        <button
                            type="button"
                            className={cl("button")}
                            title="Open Local Library"
                            aria-label="Open Local Library"
                            onClick={openLocalMusicModal}
                        >
                            <PlaylistIcon />
                        </button>
                        <button
                            type="button"
                            className={cl("button")}
                            title="Open Music Folder"
                            aria-label="Open Music Folder"
                            onClick={() => void openFolderWithToast()}
                        >
                            <FolderIcon width={17} height={17} />
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const handleSeek = (ms: number) => {
        setPosition(ms);
        LocalAudioStore.seek(ms);
    };

    const isRepeatActive = repeat !== "off";
    const repeatTitle = repeat === "track" ? "Repeat: Track" : repeat === "playlist" ? "Repeat: Playlist" : "Repeat: Off";

    return (
        <div id="vc-local-player" onContextMenu={openContext}>
            <div id="vc-local-info-wrapper">
                <button
                    type="button"
                    className={cl("cover-placeholder")}
                    title="Open Local Library"
                    aria-label="Open Local Library"
                    onClick={openLocalMusicModal}
                >
                    <MusicNoteIcon />
                </button>
                <div id="vc-local-titles">
                    <BaseText
                        size="sm"
                        weight="semibold"
                        id="vc-local-song-title"
                        className={cl("ellipoverflow")}
                        title={track.file}
                        onClick={openLocalMusicModal}
                    >
                        {track.name}
                    </BaseText>
                    <BaseText
                        size="xs"
                        className={classes(cl("secondary-song-info"), cl("ellipoverflow"))}
                        title={track.artist || track.file}
                    >
                        {[track.artist, `${index + 1}/${songs.length}`, loading ? "Loading…" : ""].filter(Boolean).join(" · ")}
                    </BaseText>
                </div>
            </div>

            {error && <div className={cl("problem")} role="status">{error}</div>}

            {duration > 0 && (
                <div id="vc-local-progress-bar">
                    <BaseText
                        size="xs"
                        weight="medium"
                        className={classes(cl("progress-time"), cl("time-left"))}
                        aria-label="Progress"
                    >
                        {formatLocalTime(position)}
                    </BaseText>
                    <SeekBar
                        initialValue={position}
                        minValue={0}
                        maxValue={duration}
                        onValueChange={handleSeek}
                        asValueChanges={handleSeek}
                        onValueRender={formatLocalTime}
                    />
                    <BaseText
                        size="xs"
                        weight="medium"
                        className={classes(cl("progress-time"), cl("time-right"))}
                        aria-label="Total Duration"
                    >
                        {formatLocalTime(duration)}
                    </BaseText>
                </div>
            )}

            <Flex className={cl("button-row")} style={{ gap: 0 }}>
                <button
                    type="button"
                    className={classes(cl("button"), shuffle && cl("button-active"))}
                    title={shuffle ? "Shuffle: On" : "Shuffle: Off"}
                    aria-label="Toggle shuffle"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.setShuffle(!shuffle)}
                >
                    <ShuffleIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Previous"
                    aria-label="Previous track"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.previous()}
                >
                    <SkipPrevIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title={isPlaying ? "Pause" : "Play"}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    disabled={!hasSongs}
                    onClick={() => void LocalAudioStore.togglePlay()}
                >
                    {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Stop"
                    aria-label="Stop playback"
                    onClick={() => LocalAudioStore.stop()}
                >
                    <StopIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Next"
                    aria-label="Next track"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.next()}
                >
                    <SkipNextIcon />
                </button>
                <button
                    type="button"
                    className={classes(cl("button"), isRepeatActive && cl("button-active"))}
                    title={repeatTitle}
                    aria-label={repeatTitle}
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.cycleRepeat()}
                >
                    {repeat === "track" && <span className={cl("repeat-1")}>1</span>}
                    <RepeatIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Open Local Library"
                    aria-label="Open Local Library"
                    onClick={openLocalMusicModal}
                >
                    <PlaylistIcon />
                </button>
            </Flex>
        </div>
    );
}

function LocalQuickPopout({ closePopout }: { closePopout: () => void; }) {
    usePlayerStyle(localStyles);

    const [songs, index, track, isPlaying, isStopped, shuffle, repeat, volume, error] = useStateFromStores(
        [LocalAudioStore],
        () => [
            LocalAudioStore.songs,
            LocalAudioStore.index,
            LocalAudioStore.track,
            LocalAudioStore.isPlaying,
            LocalAudioStore.isStopped,
            LocalAudioStore.shuffle,
            LocalAudioStore.repeat,
            LocalAudioStore.volume,
            LocalAudioStore.error,
        ] as const,
        [],
        areArraysTheSame
    );

    const { position, duration, setPosition } = useLocalPlaybackPosition();

    useEffect(() => {
        void LocalAudioStore.refreshSongs();
        if (settings.store.localRichPresence) startLocalPresence();
    }, []);

    const hasSongs = songs.length > 0;
    const displayTrack = !isStopped && track
        ? track
        : hasSongs
            ? { file: songs[index], name: parseLocalTrackFilename(songs[index]).title, artist: parseLocalTrackFilename(songs[index]).artist }
            : null;

    const handleSeek = (ms: number) => {
        setPosition(ms);
        LocalAudioStore.seek(ms);
    };

    const repeatTitle = repeat === "track" ? "Repeat: Track" : repeat === "playlist" ? "Repeat: Playlist" : "Repeat: Off";

    return (
        <div className={cl("popout")}>
            <div className={cl("popout-header")}>
                <BaseText size="sm" weight="semibold">Local Music</BaseText>
                <div className={cl("popout-header-actions")}>
                    <button
                        type="button"
                        className={cl("button")}
                        title="Refresh Songs"
                        aria-label="Refresh Songs"
                        onClick={() => void LocalAudioStore.refreshSongs()}
                    >
                        <RefreshIcon width={16} height={16} />
                    </button>
                    <button
                        type="button"
                        className={cl("button")}
                        title="Open Full Library"
                        aria-label="Open Full Library"
                        onClick={() => {
                            closePopout();
                            openLocalMusicModal();
                        }}
                    >
                        <PlaylistIcon width={17} height={17} />
                    </button>
                </div>
            </div>

            <div>
                <BaseText size="sm" weight="semibold" className={cl("ellipoverflow")} title={displayTrack?.file}>
                    {displayTrack ? displayTrack.name : "No audio files found"}
                </BaseText>
                {displayTrack?.artist && (
                    <BaseText size="xs" color="text-muted" className={cl("ellipoverflow")}>
                        {displayTrack.artist}
                    </BaseText>
                )}
                {error && <div className={cl("problem")} role="status">{error}</div>}
            </div>

            {!isStopped && duration > 0 && (
                <div className={cl("seek-bar")}>
                    <BaseText size="xs" weight="medium" className={classes(cl("progress-time"), cl("time-left"))}>
                        {formatLocalTime(position)}
                    </BaseText>
                    <SeekBar
                        initialValue={position}
                        minValue={0}
                        maxValue={duration}
                        onValueChange={handleSeek}
                        asValueChanges={handleSeek}
                        onValueRender={formatLocalTime}
                    />
                    <BaseText size="xs" weight="medium" className={classes(cl("progress-time"), cl("time-right"))}>
                        {formatLocalTime(duration)}
                    </BaseText>
                </div>
            )}

            <Flex justifyContent="center" style={{ gap: 2 }}>
                <button
                    type="button"
                    className={classes(cl("button"), shuffle && cl("button-active"))}
                    title={shuffle ? "Shuffle: On" : "Shuffle: Off"}
                    aria-label="Toggle shuffle"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.setShuffle(!shuffle)}
                >
                    <ShuffleIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Previous"
                    aria-label="Previous track"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.previous()}
                >
                    <SkipPrevIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title={isPlaying ? "Pause" : "Play"}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    disabled={!hasSongs}
                    onClick={() => void LocalAudioStore.togglePlay()}
                >
                    {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Stop"
                    aria-label="Stop playback"
                    disabled={isStopped && !isPlaying}
                    onClick={() => LocalAudioStore.stop()}
                >
                    <StopIcon />
                </button>
                <button
                    type="button"
                    className={cl("button")}
                    title="Next"
                    aria-label="Next track"
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.next()}
                >
                    <SkipNextIcon />
                </button>
                <button
                    type="button"
                    className={classes(cl("button"), repeat !== "off" && cl("button-active"))}
                    title={repeatTitle}
                    aria-label={repeatTitle}
                    disabled={!hasSongs}
                    onClick={() => LocalAudioStore.cycleRepeat()}
                >
                    {repeat === "track" && <span className={cl("repeat-1")}>1</span>}
                    <RepeatIcon />
                </button>
            </Flex>

            <div className={cl("volume-row")}>
                <span className={cl("volume-label")}>Vol {volume}%</span>
                <div className={cl("volume-slider")}>
                    <Slider
                        initialValue={volume}
                        minValue={0}
                        maxValue={100}
                        onValueChange={v => LocalAudioStore.setVolume(v)}
                        asValueChanges={v => LocalAudioStore.setVolume(v)}
                        onValueRender={v => `${Math.round(v)}%`}
                    />
                </div>
            </div>

            {hasSongs && (
                <div className={cl("track-list")}>
                    {songs.map((file, idx) => {
                        const meta = parseLocalTrackFilename(file);
                        const isActive = !isStopped && idx === index && track?.file === file;
                        return (
                            <button
                                key={file}
                                type="button"
                                className={classes(cl("track-item"), isActive && cl("track-item-active"))}
                                onClick={() => void LocalAudioStore.playTrack(idx)}
                            >
                                <span className={cl("track-index")}>{isActive && isPlaying ? "▶" : idx + 1}</span>
                                <span className={cl("track-meta")}>
                                    <BaseText size="xs" weight={isActive ? "semibold" : "medium"} className={cl("ellipoverflow")}>
                                        {meta.title}
                                    </BaseText>
                                    {meta.artist && (
                                        <BaseText size="xxs" color="text-muted" className={cl("ellipoverflow")}>
                                            {meta.artist}
                                        </BaseText>
                                    )}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}

            <Button variant="secondary" size="small" onClick={() => void openFolderWithToast()}>
                <Flex alignItems="center" justifyContent="center" gap={6}>
                    <FolderIcon width={14} height={14} />
                    <span>Open Music Folder</span>
                </Flex>
            </Button>
        </div>
    );
}

const LocalHeaderToolbarButton = ErrorBoundary.wrap(function LocalHeaderToolbarButton() {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef<HTMLDivElement>(null);

    return (
        <Popout
            position="bottom"
            align="right"
            shouldShow={open}
            onRequestClose={() => setOpen(false)}
            targetElementRef={triggerRef}
            nudgeAlignIntoViewport
            renderPopout={({ closePopout, setPopoutRef }) => (
                <div ref={setPopoutRef}>
                    <LocalQuickPopout closePopout={closePopout} />
                </div>
            )}
        >
            {() => (
                <div ref={triggerRef} style={{ display: "inline-flex" }}>
                    <HeaderBarButton
                        icon={MusicNoteIcon}
                        tooltip={open ? null : "Local Music"}
                        selected={open}
                        onClick={() => setOpen(v => !v)}
                    />
                </div>
            )}
        </Popout>
    );
}, { noop: true });

export function syncLocalHeaderBarButton(enabled: boolean) {
    if (enabled) {
        addHeaderBarButton(HEADER_BAR_BUTTON_ID, () => <LocalHeaderToolbarButton />, 10);
    } else {
        removeHeaderBarButton(HEADER_BAR_BUTTON_ID);
    }
}
