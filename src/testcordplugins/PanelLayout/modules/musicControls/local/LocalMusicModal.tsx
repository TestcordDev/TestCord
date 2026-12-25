/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { FolderIcon } from "@components/Icons";
import { classNameFactory } from "@utils/css";
import { classes } from "@utils/misc";
import { areArraysTheSame } from "@utils/react";
import type { RenderModalProps } from "@vencord/discord-types";
import { closeModal, Modal, openModal, showToast, Slider, TextInput, Toasts, useEffect, useMemo, useState, useStateFromStores } from "@webpack/common";

import { settings } from "../settings";
import { SeekBar } from "../spotify/SeekBar";
import { usePlayerStyle } from "../usePlayerStyle";
import { LocalAudioStore } from "./LocalAudioStore";
import localStyles from "./localStyles.css?managed";
import { startLocalPresence } from "./presence";
import { formatLocalTime, parseLocalTrackFilename } from "./utils";

const cl = classNameFactory("vc-local-");

let activeModalKey: string | undefined;

export function openLocalMusicModal() {
    if (activeModalKey) return;
    activeModalKey = openModal(
        props => <LocalMusicModal {...props} />,
        { onCloseCallback: () => { activeModalKey = undefined; } }
    );
}

export function closeLocalMusicModal() {
    if (activeModalKey) {
        closeModal(activeModalKey);
        activeModalKey = undefined;
    }
}

export function useLocalPlaybackPosition() {
    const [mPosition, isPlaying, duration, file] = useStateFromStores(
        [LocalAudioStore],
        () => [LocalAudioStore.mPosition, LocalAudioStore.isPlaying, LocalAudioStore.track?.duration ?? 0, LocalAudioStore.track?.file ?? ""] as const,
        [],
        areArraysTheSame
    );

    const [position, setPosition] = useState(() => LocalAudioStore.position);

    useEffect(() => {
        setPosition(LocalAudioStore.position);
        if (!isPlaying) return;
        const interval = setInterval(() => {
            setPosition(LocalAudioStore.position);
        }, 500);
        return () => clearInterval(interval);
    }, [mPosition, isPlaying, duration, file]);

    return { position, duration, setPosition };
}

function LocalMusicModal(props: RenderModalProps) {
    usePlayerStyle(localStyles);

    const [songs, index, track, isPlaying, isStopped, shuffle, repeat, volume, folderPath, loading, error] = useStateFromStores(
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
            LocalAudioStore.folderPath,
            LocalAudioStore.loading,
            LocalAudioStore.error,
        ] as const,
        [],
        areArraysTheSame
    );

    const { position, duration, setPosition } = useLocalPlaybackPosition();
    const [search, setSearch] = useState("");

    useEffect(() => {
        void LocalAudioStore.refreshSongs();
        if (settings.store.localRichPresence) startLocalPresence();
    }, []);

    const filteredSongs = useMemo(() => {
        const query = search.trim().toLowerCase();
        return songs
            .map((file, idx) => ({ file, idx, meta: parseLocalTrackFilename(file) }))
            .filter(item => !query || item.file.toLowerCase().includes(query) || item.meta.title.toLowerCase().includes(query) || item.meta.artist.toLowerCase().includes(query));
    }, [songs, search]);

    const hasSongs = songs.length > 0;
    const handleSeek = (ms: number) => {
        setPosition(ms);
        LocalAudioStore.seek(ms);
    };

    const handleOpenFolder = async () => {
        const err = await LocalAudioStore.openFolder();
        if (err) showToast(err, Toasts.Type.FAILURE);
    };

    const repeatLabel = repeat === "track" ? "Repeat: Track" : repeat === "playlist" ? "Repeat: Playlist" : "Repeat: Off";

    return (
        <Modal
            {...props}
            size="lg"
            title="Local Music Player"
            actionBarInput={
                <Button variant="secondary" onClick={props.onClose}>
                    Done
                </Button>
            }
        >
            <div className={cl("modal")}>
                <div>
                    <BaseText size="md" weight="semibold" className={cl("ellipoverflow")}>
                        {!isStopped && track ? track.name : hasSongs ? parseLocalTrackFilename(songs[index]).title : "No audio files found"}
                    </BaseText>
                    <BaseText size="xs" color="text-muted" className={cl("ellipoverflow")}>
                        {!isStopped && track
                            ? [track.artist, `${index + 1} / ${songs.length}`, loading ? "Loading…" : ""].filter(Boolean).join(" · ")
                            : hasSongs
                                ? `${songs.length} local ${songs.length === 1 ? "track" : "tracks"} ready`
                                : "Drop .mp3, .wav, .ogg, .flac, .m4a, .aac, .opus, or .webm files into your music folder."}
                    </BaseText>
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

                <div className={cl("modal-row")}>
                    <Button variant="secondary" size="small" disabled={!hasSongs} onClick={() => LocalAudioStore.previous()}>
                        Previous
                    </Button>
                    <Button variant="primary" size="small" disabled={!hasSongs} onClick={() => void LocalAudioStore.togglePlay()}>
                        {isPlaying ? "Pause" : "Play"}
                    </Button>
                    <Button variant="secondary" size="small" disabled={isStopped && !isPlaying} onClick={() => LocalAudioStore.stop()}>
                        Stop
                    </Button>
                    <Button variant="secondary" size="small" disabled={!hasSongs} onClick={() => LocalAudioStore.next()}>
                        Next
                    </Button>
                    <Button variant={shuffle ? "primary" : "secondary"} size="small" disabled={!hasSongs} onClick={() => LocalAudioStore.setShuffle(!shuffle)}>
                        Shuffle: {shuffle ? "On" : "Off"}
                    </Button>
                    <Button variant={repeat !== "off" ? "primary" : "secondary"} size="small" disabled={!hasSongs} onClick={() => LocalAudioStore.cycleRepeat()}>
                        {repeatLabel}
                    </Button>
                </div>

                <div className={cl("volume-row")}>
                    <span className={cl("volume-label")}>Volume {volume}%</span>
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

                <div className={cl("modal-row")}>
                    <div className={cl("modal-search")}>
                        <TextInput
                            placeholder="Filter local tracks..."
                            value={search}
                            onChange={setSearch}
                        />
                    </div>
                    <Button variant="secondary" size="small" onClick={() => void LocalAudioStore.refreshSongs()}>
                        Refresh
                    </Button>
                    <Button variant="secondary" size="small" onClick={() => void handleOpenFolder()}>
                        <Flex alignItems="center" gap={6}>
                            <FolderIcon width={14} height={14} />
                            <span>Open Folder</span>
                        </Flex>
                    </Button>
                </div>

                {folderPath && (
                    <div className={cl("folder-path")} title={folderPath}>
                        Folder: {folderPath}
                    </div>
                )}

                <div className={classes(cl("track-list"), cl("modal-list"))}>
                    {filteredSongs.length === 0 ? (
                        <div className={cl("empty")}>
                            {hasSongs ? "No matching tracks." : "Your music folder is empty."}
                        </div>
                    ) : (
                        filteredSongs.map(({ file, idx, meta }) => {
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
                                        <BaseText size="sm" weight={isActive ? "semibold" : "medium"} className={cl("ellipoverflow")}>
                                            {meta.title}
                                        </BaseText>
                                        {meta.artist && (
                                            <BaseText size="xs" color="text-muted" className={cl("ellipoverflow")}>
                                                {meta.artist}
                                            </BaseText>
                                        )}
                                    </span>
                                </button>
                            );
                        })
                    )}
                </div>
            </div>
        </Modal>
    );
}
