/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, HeaderBarButton,removeHeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { FolderIcon } from "@components/Icons";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { FluxDispatcher, useEffect, useState } from "@webpack/common";

const Native = VencordNative?.pluginHelpers?.EasyMusic as PluginNative<typeof import("./native")> | undefined;
const SOCKET_ID = "EasyMusic";
const settings = definePluginSettings({
    enableRPC: {
        type: OptionType.BOOLEAN,
        description: "Show the currently playing local song as a Rich Presence activity.",
        default: true
    }
});

type Listener = () => void;
let audio: HTMLAudioElement | null = null;
let songs: string[] = [];
let index = 0;
let playing = false;
let blobUrl: string | undefined;
const listeners = new Set<Listener>();
const notify = () => listeners.forEach(listener => listener());

function basename(file: string) { return file.split(/[\\/]/).pop() ?? file; }
function trackInfo(file: string) {
    const name = basename(file).replace(/\.[^.]+$/, "");
    const dash = name.indexOf(" - ");
    return dash < 0 ? { title: name, artist: "" } : { artist: name.slice(0, dash), title: name.slice(dash + 3) };
}
function activity(file: string, active: boolean) {
    if (!settings.store.enableRPC) return;
    const info = trackInfo(file);
    FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", socketId: SOCKET_ID, activity: active ? { name: SOCKET_ID, type: 2, details: info.title, state: info.artist, timestamps: { start: Date.now() } } : null });
}
function clearActivity() { FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", socketId: SOCKET_ID, activity: null }); }
function getAudio() {
    if (!audio) {
        audio = new Audio();
        audio.addEventListener("timeupdate", notify);
        audio.addEventListener("durationchange", notify);
        audio.addEventListener("ended", () => { if (songs.length) void loadTrack((index + 1) % songs.length, true); });
    }
    return audio;
}
async function loadTrack(next: number, autoplay = false) {
    if (!Native || !songs.length) return;
    index = (next + songs.length) % songs.length;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = undefined;
    try {
        const data = await Native.readSong(songs[index]);
        blobUrl = URL.createObjectURL(new Blob([data]));
        getAudio().src = blobUrl;
        if (autoplay) {
            await getAudio().play();
            playing = true;
            activity(songs[index], true);
        }
    } catch {
        playing = false;
    }
    notify();
}
async function refreshSongs() {
    if (!Native) return;
    songs = await Native.getSongs();
    if (index >= songs.length) index = 0;
    notify();
}
function togglePlay() {
    if (!songs.length) return;
    const player = getAudio();
    if (player.paused) {
        void player.play().then(() => { playing = true; activity(songs[index], true); notify(); }).catch(() => { playing = false; });
    } else {
        player.pause();
        playing = false;
        activity(songs[index], false);
        notify();
    }
}
function stopTrack() {
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    playing = false;
    clearActivity();
    notify();
}
function formatTime(value: number) {
    if (!Number.isFinite(value)) return "0:00";
    return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}
function MusicIcon({ width = 18, height = 18 }: { width?: number; height?: number }) {
    return <svg width={width} height={height} viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" /></svg>;
}
function PlayerPopup({ close }: { close(): void }) {
    const [, rerender] = useState(0);
    useEffect(() => { const listener = () => rerender(value => value + 1); listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
    const player = audio;
    const duration = player?.duration;
    const hasSongs = songs.length > 0;
    return (
        <div style={{ position: "fixed", top: 48, right: 54, zIndex: 9999, width: 280, padding: 14, borderRadius: 10, background: "var(--background-floating)", boxShadow: "0 12px 40px rgba(0,0,0,.55)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}><b>EasyMusic</b><button onClick={close}>✕</button></div>
            <div title={hasSongs ? basename(songs[index]) : undefined}>{hasSongs ? basename(songs[index]) : "No audio files found"}</div>
            <input type="range" min={0} max={duration || 0} step={0.1} value={player?.currentTime ?? 0} disabled={!hasSongs || !duration} onChange={event => { if (player) player.currentTime = Number(event.currentTarget.value); }} style={{ width: "100%" }} />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}><span>{formatTime(player?.currentTime ?? 0)}</span><span>{formatTime(duration ?? 0)}</span></div>
            <div style={{ display: "flex", justifyContent: "center", gap: 8, margin: "10px 0" }}>
                <button disabled={!hasSongs} onClick={() => void loadTrack(index - 1, playing)}>Prev</button>
                <button disabled={!hasSongs} onClick={togglePlay}>{playing ? "Pause" : "Play"}</button>
                <button disabled={!hasSongs} onClick={stopTrack}>Stop</button>
                <button disabled={!hasSongs} onClick={() => void loadTrack(index + 1, playing)}>Next</button>
            </div>
            <button onClick={() => Native?.openFolder()} style={{ width: "100%" }}><FolderIcon width={15} height={15} /> Open Music Folder</button>
        </div>
    );
}
function ToolbarButton() {
    const [open, setOpen] = useState(false);
    return <><HeaderBarButton icon={MusicIcon} tooltip="EasyMusic" selected={open} onClick={() => setOpen(value => !value)} />{open && <PlayerPopup close={() => setOpen(false)} />}</>;
}

export default definePlugin({
    id: "EasyMusic",
    name: "EasyMusic",
    description: "Play an ordered playlist of local audio files from a toolbar media-player popup.",
    authors: [{ name: "Vencipher", id: 1234567890123456789n }],
    settings,
    async start() {
        if (!Native) return;
        await Native.ensureFolder();
        await refreshSongs();
        addHeaderBarButton("EasyMusic", () => <ToolbarButton />, 10);
    },
    stop() {
        removeHeaderBarButton("EasyMusic");
        if (!audio) {
            clearActivity();
            return;
        }
        stopTrack();
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = undefined;
        audio?.pause();
        audio = null;
        songs = [];
        clearActivity();
    }
});
