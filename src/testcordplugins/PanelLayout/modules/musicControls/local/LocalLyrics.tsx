/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { CopyIcon } from "@components/Icons";
import { TooltipContainer } from "@components/TooltipContainer";
import { classNameFactory } from "@utils/css";
import { copyWithToast } from "@utils/discord";
import { areArraysTheSame } from "@utils/react";
import type { RenderModalProps } from "@vencord/discord-types";
import { ContextMenuApi, FluxDispatcher, Menu, Modal, openModalLazy, React, useEffect, useMemo, useState, useStateFromStores } from "@webpack/common";

import { settings } from "../settings";
import { usePlayerStyle } from "../usePlayerStyle";
import { LocalAudioStore, type LocalTrack } from "./LocalAudioStore";
import localStyles from "./localStyles.css?managed";

interface SyncedLyricLine {
    time: number;
    text: string;
}

const cl = classNameFactory("vc-local-lyrics-");
const MAX_CACHE_SIZE = 64;
const lyricsCache = new Map<string, SyncedLyricLine[] | null>();

export function clearLocalLyricsCache() {
    lyricsCache.clear();
}

function parseLrc(synced: string): SyncedLyricLine[] {
    const lines: SyncedLyricLine[] = [];
    for (const raw of synced.split("\n")) {
        const match = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)/);
        if (!match) continue;
        const minutes = Number.parseInt(match[1], 10);
        const seconds = Number.parseFloat(match[2]);
        if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) continue;
        lines.push({ time: minutes * 60 + seconds, text: match[3] });
    }
    return lines;
}

async function fetchLocalLyrics(track: LocalTrack, signal: AbortSignal): Promise<SyncedLyricLine[] | null> {
    if (!track.name || !track.artist) return null;

    const cacheKey = `${track.artist.toLowerCase()}\u0000${track.name.toLowerCase()}`;
    if (lyricsCache.has(cacheKey)) {
        return lyricsCache.get(cacheKey) ?? null;
    }

    const url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(track.name)}&artist_name=${encodeURIComponent(track.artist)}`;
    try {
        const res = await fetch(url, { signal });
        if (!res.ok) {
            if (res.status === 404) {
                cacheLyrics(cacheKey, null);
            }
            return null;
        }
        const data = await res.json() as { syncedLyrics?: string | null; };
        const parsed = data.syncedLyrics ? parseLrc(data.syncedLyrics) : [];
        const result = parsed.length ? parsed : null;
        cacheLyrics(cacheKey, result);
        return result;
    } catch {
        return null;
    }
}

function cacheLyrics(key: string, value: SyncedLyricLine[] | null) {
    if (lyricsCache.size >= MAX_CACHE_SIZE) {
        const oldest = lyricsCache.keys().next().value;
        if (oldest !== undefined) lyricsCache.delete(oldest);
    }
    lyricsCache.set(key, value);
}

function NoteIcon({ className }: { className?: string; }) {
    return (
        <svg
            className={className}
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="currentColor"
            aria-hidden="true"
        >
            <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
        </svg>
    );
}

function useLocalSyncedLyrics(track: LocalTrack | null, scroll: boolean) {
    const { lyricDelay } = settings.use(["lyricDelay"]);
    const [rawLyrics, setRawLyrics] = useState<SyncedLyricLine[] | null>(null);
    const isPlaying = useStateFromStores([LocalAudioStore], () => LocalAudioStore.isPlaying);
    const mPosition = useStateFromStores([LocalAudioStore], () => LocalAudioStore.mPosition);
    const [positionSec, setPositionSec] = useState(() => LocalAudioStore.position / 1000);

    useEffect(() => {
        if (!track || !track.artist) {
            setRawLyrics(null);
            return;
        }

        const controller = new AbortController();
        void fetchLocalLyrics(track, controller.signal).then(result => {
            if (!controller.signal.aborted) {
                setRawLyrics(result);
            }
        });

        return () => controller.abort();
    }, [track?.file, track?.name, track?.artist]);

    useEffect(() => {
        setPositionSec(LocalAudioStore.position / 1000);
        if (!isPlaying) return;
        const interval = setInterval(() => {
            setPositionSec(LocalAudioStore.position / 1000);
        }, 250);
        return () => clearInterval(interval);
    }, [isPlaying, mPosition, track?.file]);

    const lyrics = useMemo(() => {
        if (!rawLyrics) return null;
        const offset = (lyricDelay ?? 0) / 1000;
        return rawLyrics.map(line => ({ ...line, time: line.time + offset }));
    }, [rawLyrics, lyricDelay]);

    const lyricRefs = useMemo(() => {
        if (!lyrics) return [];
        return Array.from({ length: lyrics.length }, () => React.createRef<HTMLDivElement>());
    }, [lyrics]);

    const currIndex = useMemo(() => {
        if (!lyrics) return -1;
        for (let i = 0; i < lyrics.length; i++) {
            const nextTime = lyrics[i + 1]?.time ?? Infinity;
            if (positionSec >= lyrics[i].time && positionSec < nextTime) {
                return i;
            }
        }
        return -1;
    }, [lyrics, positionSec]);

    useEffect(() => {
        if (!scroll || currIndex < 0) return;
        lyricRefs[currIndex]?.current?.scrollIntoView({
            behavior: settings.store.smoothScroll ? "smooth" : "auto",
            block: "center",
        });
    }, [currIndex, scroll, lyricRefs]);

    return { lyrics, lyricRefs, currIndex };
}

function LocalLyricsContextMenu({ currentLine }: { currentLine?: string; }) {
    return (
        <Menu.Menu
            navId="vc-local-lyrics-menu"
            onClose={() => FluxDispatcher.dispatch({ type: "CONTEXT_MENU_CLOSE" })}
            aria-label="Local Lyrics Menu"
        >
            {currentLine && (
                <Menu.MenuItem
                    id="vc-local-lyrics-copy"
                    label="Copy Current Lyric"
                    icon={CopyIcon}
                    action={() => copyWithToast(currentLine)}
                />
            )}
            <Menu.MenuItem
                id="vc-local-lyrics-open"
                label="Open Full Lyrics"
                action={() => openModalLazy(async () => props => <LocalLyricsModal rootProps={props} />)}
            />
        </Menu.Menu>
    );
}

function LocalLyricsModal({ rootProps }: { rootProps: RenderModalProps; }) {
    usePlayerStyle(localStyles);
    const track = useStateFromStores([LocalAudioStore], () => LocalAudioStore.track);
    const { lyrics, lyricRefs, currIndex } = useLocalSyncedLyrics(track, true);

    return (
        <Modal
            size="md"
            title={
                <Flex flexDirection="column" gap={4}>
                    <Heading tag="h2" style={{ margin: 0 }}>
                        {track?.name ?? "Local Lyrics"}
                    </Heading>
                    {track?.artist && (
                        <BaseText size="xs" color="text-muted">
                            {track.artist}
                        </BaseText>
                    )}
                </Flex>
            }
            {...rootProps}
        >
            <div className={cl("modal-body")}>
                {!lyrics || lyrics.length === 0 ? (
                    <div className={cl("modal-empty")}>
                        <NoteIcon />
                        <div>
                            {track?.artist
                                ? "No synchronized lyrics found for this track."
                                : "Name files as \"Artist - Title\" to enable LRCLIB synced lyrics."}
                        </div>
                    </div>
                ) : (
                    lyrics.map((line, i) => {
                        const isCurrent = currIndex === i;
                        return (
                            <div
                                key={`${line.time}:${i}`}
                                ref={lyricRefs[i]}
                                className={isCurrent ? cl("modal-line", "modal-line-current") : cl("modal-line")}
                                onClick={() => LocalAudioStore.seek(line.time * 1000)}
                                onContextMenu={() => copyWithToast(line.text)}
                            >
                                <BaseText size={isCurrent ? "md" : "sm"}>
                                    {line.text || <NoteIcon />}
                                </BaseText>
                            </div>
                        );
                    })
                )}
            </div>
        </Modal>
    );
}

export function LocalLyrics() {
    usePlayerStyle(localStyles);

    const { showMusicNoteOnNoLyrics } = settings.use(["showMusicNoteOnNoLyrics"]);
    const [track, isStopped] = useStateFromStores(
        [LocalAudioStore],
        () => [LocalAudioStore.track, LocalAudioStore.isStopped] as const,
        [],
        areArraysTheSame
    );

    const activeTrack = !isStopped ? track : null;
    const { lyrics, lyricRefs, currIndex } = useLocalSyncedLyrics(activeTrack, true);

    if (!activeTrack) return null;

    const currentText = currIndex >= 0 ? lyrics?.[currIndex]?.text : undefined;

    if (!lyrics) {
        return showMusicNoteOnNoLyrics ? (
            <div
                className="vc-local-lyrics"
                onClick={() => openModalLazy(async () => props => <LocalLyricsModal rootProps={props} />)}
                onContextMenu={e => ContextMenuApi.openContextMenu(e, () => <LocalLyricsContextMenu />)}
            >
                <TooltipContainer text={activeTrack.artist ? "No lyrics found" : "Use \"Artist - Title\" filenames for lyrics"}>
                    <NoteIcon className={cl("music-note")} />
                </TooltipContainer>
            </div>
        ) : null;
    }

    return (
        <div
            className="vc-local-lyrics"
            onClick={() => openModalLazy(async () => props => <LocalLyricsModal rootProps={props} />)}
            onContextMenu={e => ContextMenuApi.openContextMenu(e, () => <LocalLyricsContextMenu currentLine={currentText} />)}
        >
            {lyrics.map((line, i) => {
                const stateClass = currIndex < 0
                    ? ""
                    : i === currIndex
                        ? cl("current")
                        : i > currIndex
                            ? cl("next")
                            : cl("prev");
                return (
                    <div ref={lyricRefs[i]} key={`${line.time}:${i}`}>
                        <BaseText size={currIndex === i ? "sm" : "xs"} className={stateClass}>
                            {line.text || <NoteIcon className={cl("music-note")} />}
                        </BaseText>
                    </div>
                );
            })}
        </div>
    );
}
