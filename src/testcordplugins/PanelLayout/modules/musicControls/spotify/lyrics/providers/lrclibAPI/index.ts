/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { LyricsData, Provider } from "@testcordplugins/PanelLayout/modules/musicControls/spotify/lyrics/providers/types";
import { Track } from "@testcordplugins/PanelLayout/modules/musicControls/spotify/SpotifyStore";

const baseUrlLrclib = "https://lrclib.net/api/get";

interface LrcLibResponse {
    id: number;
    name: string;
    trackName: string;
    artistName: string;
    albumName: string;
    duration: number;
    instrumental: boolean;
    plainLyrics: string | null;
    syncedLyrics: string | null;
}

function lyricTimeToSeconds(time: string) {
    const [minutes, seconds] = time.slice(1, -1).split(":").map(Number);
    return minutes * 60 + seconds;
}

export async function getLyricsLrclib(track: Track): Promise<LyricsData | null> {
    const artistName = track.artists?.[0]?.name ?? "";
    if (!track.name || !artistName) return null;

    const info = {
        track_name: track.name,
        artist_name: artistName,
        album_name: track.album?.name ?? "",
        duration: String(track.duration / 1000)
    };

    const params = new URLSearchParams(info);
    const url = `${baseUrlLrclib}?${params.toString()}`;
    let data: LrcLibResponse;
    try {
        const response = await fetch(url, {
            headers: {
                "User-Agent": "SpotifyLyrics for Equicord (https://github.com/Masterjoona/vc-spotifylyrics)"
            }
        });

        if (!response.ok) return null;
        data = await response.json() as LrcLibResponse;
    } catch {
        return null;
    }

    if (!data?.syncedLyrics) return null;

    const lines = data.syncedLyrics.split("\n").filter(line => line.includes("]") && line.trim() !== "");
    if (!lines.length) return null;

    return {
        useLyric: Provider.Lrclib,
        lyricsVersions: {
            LRCLIB: lines.map(line => {
                const sepIdx = line.indexOf("]");
                const lrcTime = line.slice(0, sepIdx + 1);
                const trimmedText = line.slice(sepIdx + 1).trim();
                return {
                    time: lyricTimeToSeconds(lrcTime),
                    text: (trimmedText === "" || trimmedText === "♪") ? null : trimmedText
                };
            })
        }
    };
}
