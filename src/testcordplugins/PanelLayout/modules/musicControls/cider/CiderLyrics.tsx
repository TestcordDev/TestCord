/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";

import { settings } from "../settings";
import { usePlayerStyle } from "../usePlayerStyle";
import { errorMessage } from "./api";
import ciderStyles from "./ciderStyles.css?managed";
import { KaraokeLine } from "./KaraokeLine";
import { loadLyricsSheet, type LyricSheet, lyricsPath, nearbyLyricLines } from "./lyricsCache";
import { ensurePlaybackConnection, trackId, trackKey, useLivePlayback } from "./playback";
import { openCiderModal } from "./Player";

export function CiderLyrics() {
    usePlayerStyle(ciderStyles);

    const { lyricDelay } = settings.use(["lyricDelay"]);
    const delaySeconds = (lyricDelay ?? 0) / 1000;

    const { connection, playback, position } = useLivePlayback();
    const [sheetState, setSheetState] = useState<{ key: string; value: LyricSheet; }>();
    const [lyricsProblem, setLyricsProblem] = useState("");
    const track = playback?.nowPlaying;
    const key = trackKey(track);
    const id = trackId(track);
    const token = connection?.token;
    const lyricsAllowed = !!connection?.scopes.includes("lyrics");

    useEffect(() => {
        if (connection) return;

        void ensurePlaybackConnection();
        const timer = setInterval(() => void ensurePlaybackConnection(), 10_000);
        return () => clearInterval(timer);
    }, [connection]);

    useEffect(() => {
        if (!lyricsAllowed || !track || token == null) {
            setSheetState(undefined);
            setLyricsProblem("");
            return;
        }

        let active = true;
        setSheetState(undefined);
        setLyricsProblem("");

        loadLyricsSheet(lyricsPath(id), token, !id).then(
            value => { if (active) setSheetState({ key, value }); },
            error => { if (active) setLyricsProblem(errorMessage(error)); }
        );

        return () => { active = false; };
    }, [lyricsAllowed, token, id, key]);

    if (!track || playback?.state === "stopped") return null;

    const effectivePosition = Math.max(0, position + delaySeconds);
    const sheet = sheetState?.key === key ? sheetState.value : undefined;
    const current = nearbyLyricLines(sheet, effectivePosition, 0, 1);

    return (
        <button
            type="button"
            className="vc-cider-panel-lyrics"
            onClick={() => openCiderModal("Lyrics")}
            aria-label="Open Cider lyrics"
        >
            {current.lines.length ? (
                current.lines.map(line => {
                    const active = line === current.current;
                    return (
                        <span
                            key={`${line.start}:${line.text}`}
                            className={active ? "vc-cider-dock-line vc-cider-dock-line-current" : "vc-cider-dock-line"}
                        >
                            <KaraokeLine
                                line={line}
                                active={active}
                                position={effectivePosition}
                                playing={playback?.state === "playing"}
                                delaySeconds={delaySeconds}
                            />
                        </span>
                    );
                })
            ) : (
                <span className="vc-cider-dock-line">
                    {lyricsProblem || (!lyricsAllowed ? "Grant Lyrics access in Cider to show lyrics here." : sheet ? "Open lyrics" : "Loading lyrics…")}
                </span>
            )}
        </button>
    );
}
