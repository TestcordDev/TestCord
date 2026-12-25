/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";
import "./spotify/lyrics/spicyAnimator/spicyWordAnimation.css";

import { Button } from "@components/Button";
import { Card } from "@components/Card";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { FolderIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { Devs, EquicordDevs, TestcordDevs } from "@utils/constants";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModalLazy, React, Select, showToast, Slider, Toasts, useState } from "@webpack/common";

import type { UserAreaModule } from "../types";
import { CiderLyrics } from "./cider/CiderLyrics";
import { CiderPlayer } from "./cider/CiderPlayer";
import { clearCiderLyricsCache } from "./cider/lyricsCache";
import { clearPlaybackConnection as clearCiderPlaybackConnection } from "./cider/playback";
import { closeCiderModal, openCiderModal } from "./cider/Player";
import { configureCiderPresence, startCiderPresence, stopCiderPresence } from "./cider/presence";
import { Input } from "./Input";
import { LocalAudioStore, stopLocalAudioStore } from "./local/LocalAudioStore";
import { clearLocalLyricsCache, LocalLyrics } from "./local/LocalLyrics";
import { closeLocalMusicModal, openLocalMusicModal } from "./local/LocalMusicModal";
import { LocalPlayer, syncLocalHeaderBarButton } from "./local/LocalPlayer";
import { startLocalPresence, stopLocalPresence } from "./local/presence";
import { settings, toggleBetterSpotifyControls, toggleHoverControls } from "./settings";
import { clearLyricsCache, migrateOldLyrics } from "./spotify/lyrics/api";
import { SpotifyLyrics } from "./spotify/lyrics/components/lyrics";
import { refreshSpotifyLyrics } from "./spotify/lyrics/providers/store";
import { Provider } from "./spotify/lyrics/providers/types";
import { SpotifyPlayer } from "./spotify/PlayerComponent";
import { StrawberryLyrics } from "./strawberry/lyrics/components/lyrics";
import { stopStrawberryLrcStore } from "./strawberry/lyrics/providers/store";
import { StrawberryPlayer } from "./strawberry/StrawberryPlayer";
import { stopStrawberryStore } from "./strawberry/StrawberryStore";
import { TidalLyrics } from "./tidal/lyrics/components/lyrics";
import { stopTidalLrcStore } from "./tidal/lyrics/providers/store";
import { TidalPlayer } from "./tidal/TidalPlayer";
import { stopTidalStore } from "./tidal/TidalStore";

let isToggled = false;
let isCtrlHeld = false;
let lastCtrlPressTime = 0;
let holdTimeout: ReturnType<typeof setTimeout> | null = null;
let isStarted = false;

export function resetCtrlState() {
    if (holdTimeout) {
        clearTimeout(holdTimeout);
        holdTimeout = null;
    }
    isToggled = false;
    isCtrlHeld = false;
    lastCtrlPressTime = 0;
    updatePlayerCtrlState();
}

function updatePlayerCtrlState() {
    const isCtrlActive = isToggled !== isCtrlHeld;
    const players = document.querySelectorAll("#vc-spotify-player, #eq-tdl-player, #eq-strawberry-player, #vc-cider-player, #vc-local-player");
    players.forEach(player => {
        if (isCtrlActive) {
            player.classList.add("vc-ctrl-active");
        } else {
            player.classList.remove("vc-ctrl-active");
        }
    });
}

function handleKeyDown(e: KeyboardEvent) {
    if (!settings.store.hoverControls) return;

    if (e.key === "Control") {
        if (e.repeat) return;
        const now = Date.now();

        if (holdTimeout) {
            clearTimeout(holdTimeout);
            holdTimeout = null;
        }

        if (now - lastCtrlPressTime < 300) {
            isToggled = !isToggled;
            isCtrlHeld = false;
            lastCtrlPressTime = 0;
            updatePlayerCtrlState();
        } else {
            lastCtrlPressTime = now;
            holdTimeout = setTimeout(() => {
                isCtrlHeld = true;
                updatePlayerCtrlState();
                holdTimeout = null;
            }, 180);
        }
    } else {
        lastCtrlPressTime = 0;
        if (holdTimeout) {
            clearTimeout(holdTimeout);
            holdTimeout = null;
        }
    }
}

function handleKeyUp(e: KeyboardEvent) {
    if (!settings.store.hoverControls) return;

    if (e.key === "Control") {
        if (holdTimeout) {
            clearTimeout(holdTimeout);
            holdTimeout = null;
        }
        if (isCtrlHeld) {
            isCtrlHeld = false;
            updatePlayerCtrlState();
        }
    }
}

function handleWindowBlur() {
    if (holdTimeout) {
        clearTimeout(holdTimeout);
        holdTimeout = null;
    }
    if (isCtrlHeld) {
        isCtrlHeld = false;
        updatePlayerCtrlState();
    }
}

export async function startMusicControls() {
    if (isStarted) return;
    isStarted = true;
    try {
        await migrateOldLyrics();
    } catch (e) {
        console.error("[MusicControls] Failed to migrate old lyrics:", e);
    }
    toggleHoverControls(settings.store.hoverControls);
    toggleBetterSpotifyControls(settings.store.betterSpotifyControls);
    if (settings.store.ciderRichPresence) {
        startCiderPresence(settings.store.ciderSharePresenceLyrics);
    }
    syncLocalHeaderBarButton(settings.store.localHeaderBarButton);
    if (settings.store.localRichPresence && (settings.store.showLocalControls || settings.store.localHeaderBarButton)) {
        startLocalPresence();
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
}

export function stopMusicControls() {
    if (!isStarted) return;
    isStarted = false;
    toggleHoverControls(false);
    toggleBetterSpotifyControls(false);
    window.removeEventListener("keydown", handleKeyDown);
    window.removeEventListener("keyup", handleKeyUp);
    window.removeEventListener("blur", handleWindowBlur);
    resetCtrlState();
    stopTidalLrcStore();
    stopTidalStore();
    stopStrawberryLrcStore();
    stopStrawberryStore();
    stopCiderPresence();
    closeCiderModal();
    clearCiderPlaybackConnection();
    syncLocalHeaderBarButton(false);
    stopLocalPresence();
    closeLocalMusicModal();
    stopLocalAudioStore();
}

export const musicControlsPatches = [
    {
        find: ".PLAYER_DEVICES",
        replacement: [{
            match: /get:(\i)\.bind\(null,(\i\.\i)\.get\)/,
            replace: "post:$1.bind(null,$2.post),vcSpotifyMarker:1,$&"
        },
        {
            match: /202===\i\.status/,
            replace: "false",
        }]
    },
    {
        find: 'repeat:"off"!==',
        replacement: [
            {
                match: /repeat:"off"!==(\i),/,
                replace: "shuffle:arguments[2]?.shuffle_state??false,actual_repeat:$1,$&"
            },
            {
                match: /(?<=artists.filter\(\i=>).{0,10}\i\.id\)&&/,
                replace: ""
            }
        ]
    },
];

export function MusicControlsComponent({ isPreview }: { isPreview: boolean; }) {
    const {
        showTidalControls,
        showTidalLyrics,
        showSpotifyLyrics,
        showSpotifyControls,
        showStrawberryControls,
        showStrawberryLyrics,
        showCiderControls,
        showCiderLyrics,
        showLocalControls,
        showLocalLyrics,
        lyricsPosition
    } = settings.use([
        "showTidalControls",
        "showTidalLyrics",
        "showSpotifyLyrics",
        "showSpotifyControls",
        "showStrawberryControls",
        "showStrawberryLyrics",
        "showCiderControls",
        "showCiderLyrics",
        "showLocalControls",
        "showLocalLyrics",
        "lyricsPosition",
    ]);

    return (
        <div className="vc-panel-layout-music-controls">
            <ErrorBoundary
                fallback={() => (
                    <div style={{ padding: "8px", fontSize: "12px", color: "var(--text-danger)" }}>
                        Failed to render music player
                    </div>
                )}
            >
                {showTidalLyrics && lyricsPosition === "above" && <TidalLyrics />}
                {showTidalControls && <TidalPlayer />}
                {showTidalLyrics && lyricsPosition === "below" && <TidalLyrics />}

                {showStrawberryLyrics && lyricsPosition === "above" && <StrawberryLyrics />}
                {showStrawberryControls && <StrawberryPlayer />}
                {showStrawberryLyrics && lyricsPosition === "below" && <StrawberryLyrics />}

                {showCiderLyrics && lyricsPosition === "above" && <CiderLyrics />}
                {showCiderControls && <CiderPlayer />}
                {showCiderLyrics && lyricsPosition === "below" && <CiderLyrics />}

                {showLocalLyrics && lyricsPosition === "above" && <LocalLyrics />}
                {showLocalControls && <LocalPlayer />}
                {showLocalLyrics && lyricsPosition === "below" && <LocalLyrics />}

                {showSpotifyLyrics && lyricsPosition === "above" && <SpotifyLyrics />}
                {showSpotifyControls && <SpotifyPlayer fiveMinuteHide={settings.store.fiveMinuteHide} isPreview={isPreview} />}
                {showSpotifyLyrics && lyricsPosition === "below" && <SpotifyLyrics />}
            </ErrorBoundary>
        </div>
    );
}

export function MusicControlsSettingsModal({ modalProps, onClose }: { modalProps?: RenderModalProps; onClose?: () => void; }) {
    const s = settings.use([
        "showSpotifyControls",
        "betterSpotifyControls",
        "showSpotifyLyrics",
        "useSpotifyUris",
        "previousButtonRestartsTrack",
        "seekFadeCompensation",
        "showTidalControls",
        "showTidalLyrics",
        "showStrawberryControls",
        "showStrawberryLyrics",
        "strawberryConnectionMode",
        "strawberryWebsocketUrl",
        "strawberryHttpUrl",
        "strawberryBinaryPath",
        "showCiderControls",
        "showCiderLyrics",
        "ciderFollowLyrics",
        "ciderRichPresence",
        "ciderSharePresenceLyrics",
        "showLocalControls",
        "localShowWhenIdle",
        "showLocalLyrics",
        "localHeaderBarButton",
        "localRichPresence",
        "localMusicFolder",
        "hoverControls",
        "lyricsPosition",
        "lyricsProvider",
        "fallbackProvider",
        "showFailedToasts",
        "smoothScroll",
        "dynamicBackground",
        "lyricsAnimation",
        "fiveMinuteHide",
    ]);

    const [tab, setTab] = useState<"spotify" | "tidal" | "strawberry" | "cider" | "local" | "lyrics">("spotify");
    const handleClose = () => (modalProps?.onClose ?? onClose)?.();
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [sliderKey, setSliderKey] = useState(0);
    const [inputKey, setInputKey] = useState(0);
    const setDelay = (n: number) => { settings.store.lyricDelay = Math.max(-2500, Math.min(2500, Math.round(n))); };
    const nudgeButton = (n: number) => (
        <Button
            key={n}
            variant="secondary"
            size="small"
            onClick={() => {
                setDelay(settings.store.lyricDelay + n);
                setSliderKey(k => k + 1);
                setInputKey(k => k + 1);
                forceUpdate();
            }}
        >
            {n > 0 ? `+${n}` : n}
        </Button>
    );

    return (
        <Modal title="Music Controls Settings" size="lg" {...modalProps!} actionBarInput={
            <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center", flexDirection: "row-reverse" }}>
                <Button
                    variant="secondary"
                    onClick={handleClose}
                >
                    Done
                </Button>
            </div>
        }>
            <Flex gap={8} style={{ marginBottom: "16px" }}>
                <div
                    onClick={() => setTab("spotify")}
                    className={`vc-pl-subtab ${tab === "spotify" ? "active" : ""}`}
                >
                    Spotify
                </div>
                <div
                    onClick={() => setTab("tidal")}
                    className={`vc-pl-subtab ${tab === "tidal" ? "active" : ""}`}
                >
                    Tidal
                </div>
                <div
                    onClick={() => setTab("strawberry")}
                    className={`vc-pl-subtab ${tab === "strawberry" ? "active" : ""}`}
                >
                    Strawberry
                </div>
                <div
                    onClick={() => setTab("cider")}
                    className={`vc-pl-subtab ${tab === "cider" ? "active" : ""}`}
                >
                    Cider
                </div>
                <div
                    onClick={() => setTab("local")}
                    className={`vc-pl-subtab ${tab === "local" ? "active" : ""}`}
                >
                    Local
                </div>
                <div
                    onClick={() => setTab("lyrics")}
                    className={`vc-pl-subtab ${tab === "lyrics" ? "active" : ""}`}
                >
                    Lyrics & Hover
                </div>
            </Flex>

            <div className="panellayout-scrollbar" style={{ padding: "16px", height: "540px", minHeight: "540px", maxHeight: "80vh", overflowY: "auto", boxSizing: "border-box" }}>
                {tab === "spotify" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Show Spotify Controls"
                                description="Display Spotify player controls (play/pause, skip, progress bar) in the user panel."
                                value={s.showSpotifyControls}
                                onChange={v => { settings.store.showSpotifyControls = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Album Art Background"
                                description="Use the currently playing track's album art as the Spotify controls background."
                                value={s.betterSpotifyControls}
                                onChange={v => {
                                    settings.store.betterSpotifyControls = v;
                                    toggleBetterSpotifyControls(v);
                                    forceUpdate();
                                }}
                            />
                            <FormSwitch
                                title="Show Spotify Synced Lyrics"
                                description="Display synchronized karaoke lyrics above or below the player."
                                value={s.showSpotifyLyrics}
                                onChange={v => { settings.store.showSpotifyLyrics = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Open Spotify Desktop URIs"
                                description="Open Spotify URIs (spotify:track:...) instead of web links."
                                value={s.useSpotifyUris}
                                onChange={v => { settings.store.useSpotifyUris = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Previous Restarts Track"
                                description="Restart playing track when pressing previous if playtime is over 3s."
                                value={s.previousButtonRestartsTrack}
                                onChange={v => { settings.store.previousButtonRestartsTrack = v; forceUpdate(); }}
                            />
                            {s.lyricsProvider === Provider.SpicyLyrics && (
                                <FormSwitch
                                    title="Seek Fade-in Compensation"
                                    description="Clicking a lyric line starts 300 ms before it, so Spotify's fade-in doesn't clip the first word. Best for rap and fast songs."
                                    value={s.seekFadeCompensation}
                                    onChange={v => { settings.store.seekFadeCompensation = v; forceUpdate(); }}
                                />
                            )}
                            <FormSwitch
                                title="Five Minute Hide"
                                description="Hide the Spotify Controls after five minutes"
                                value={s.fiveMinuteHide}
                                onChange={v => { settings.store.fiveMinuteHide = v; forceUpdate(); }}
                                hideBorder
                            />
                        </Card>
                    </div>
                )}

                {tab === "tidal" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Show Tidal Controls"
                                description="Display Tidal player controls when connected to TidaLuna."
                                value={s.showTidalControls}
                                onChange={v => { settings.store.showTidalControls = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Show Tidal Synced Lyrics"
                                description="Display synchronized lyrics for Tidal playback."
                                value={s.showTidalLyrics}
                                onChange={v => { settings.store.showTidalLyrics = v; forceUpdate(); }}
                                hideBorder
                            />
                        </Card>
                    </div>
                )}

                {tab === "strawberry" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Show Strawberry Controls"
                                description="Display Strawberry Music Player controls in the user panel."
                                value={s.showStrawberryControls}
                                onChange={v => { settings.store.showStrawberryControls = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Show Strawberry Synced Lyrics"
                                description="Display synchronized lyrics for Strawberry playback."
                                value={s.showStrawberryLyrics}
                                onChange={v => { settings.store.showStrawberryLyrics = v; forceUpdate(); }}
                            />
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Connection Mode:
                                </Paragraph>
                                <Select
                                    options={[
                                        { label: "Auto-detect (Native MPRIS/CLI & WebSocket)", value: "auto" },
                                        { label: "Native (MPRIS on Linux / CLI on Windows)", value: "native" },
                                        { label: "WebSocket Bridge (e.g. ws://localhost:24124)", value: "websocket" },
                                        { label: "HTTP Polling (e.g. http://localhost:6800)", value: "http" },
                                    ]}
                                    isSelected={v => v === (s.strawberryConnectionMode || "auto")}
                                    select={v => { settings.store.strawberryConnectionMode = v as any; forceUpdate(); }}
                                    serialize={v => String(v)}
                                />
                            </div>
                            {(s.strawberryConnectionMode === "websocket" || s.strawberryConnectionMode === "auto" || !s.strawberryConnectionMode) && (
                                <div style={{ padding: "10px 0" }}>
                                    <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                        Strawberry WebSocket URL:
                                    </Paragraph>
                                    <Input
                                        placeholder="ws://localhost:24124"
                                        initialValue={s.strawberryWebsocketUrl ?? "ws://localhost:24124"}
                                        onChange={v => { settings.store.strawberryWebsocketUrl = v; forceUpdate(); }}
                                    />
                                </div>
                            )}
                            {s.strawberryConnectionMode === "http" && (
                                <div style={{ padding: "10px 0" }}>
                                    <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                        Strawberry HTTP Endpoint URL:
                                    </Paragraph>
                                    <Input
                                        placeholder="http://localhost:6800"
                                        initialValue={s.strawberryHttpUrl ?? "http://localhost:6800"}
                                        onChange={v => { settings.store.strawberryHttpUrl = v; forceUpdate(); }}
                                    />
                                </div>
                            )}
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Custom Strawberry Binary Path (optional):
                                </Paragraph>
                                <Input
                                    placeholder="e.g. C:\Program Files\Strawberry Music Player\strawberry.exe"
                                    initialValue={s.strawberryBinaryPath ?? ""}
                                    onChange={v => { settings.store.strawberryBinaryPath = v; forceUpdate(); }}
                                />
                            </div>
                        </Card>
                        <Card variant="primary">
                            <Paragraph style={{ fontSize: "12px", lineHeight: "1.5em", color: "var(--text-muted)" }}>
                                🍓 <strong>How Strawberry Compatibility Works:</strong>
                                <br />
                                • <strong>Linux:</strong> Automatic zero-config integration via native MPRIS D-Bus interface / <code>playerctl</code>.
                                <br />
                                • <strong>Windows:</strong> Native process integration via <code>strawberry.exe</code> CLI controls and window title tracking.
                                <br />
                                • <strong>Network Remote & WebSocket:</strong> Connects to Strawberry network remote or any MPRIS-WebSocket bridge on port 24124.
                            </Paragraph>
                        </Card>
                    </div>
                )}

                {tab === "cider" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Show Cider Controls"
                                description="Display Cider (Apple Music) playback controls and seek bar in the user panel."
                                value={s.showCiderControls}
                                onChange={v => { settings.store.showCiderControls = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Show Cider Synced Lyrics"
                                description="Display Cider's synchronized karaoke lyrics above or below the player."
                                value={s.showCiderLyrics}
                                onChange={v => { settings.store.showCiderLyrics = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Auto-Follow Lyrics in Modal"
                                description="Automatically scroll the full Cider lyrics modal to keep the active line centered."
                                value={s.ciderFollowLyrics}
                                onChange={v => { settings.store.ciderFollowLyrics = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Discord Rich Presence"
                                description="Publish Cider playback as Discord Rich Presence. Turn off Cider's own Rich Presence first (Cider Settings → Connectivity → Discord Rich Presence) so the two do not compete."
                                value={s.ciderRichPresence}
                                onChange={v => {
                                    settings.store.ciderRichPresence = v;
                                    if (v) startCiderPresence(settings.store.ciderSharePresenceLyrics);
                                    else stopCiderPresence();
                                    forceUpdate();
                                }}
                                hideBorder={!s.ciderRichPresence}
                            />
                            {s.ciderRichPresence && (
                                <FormSwitch
                                    title="Share Current Lyric in Rich Presence"
                                    description="Include the current synced lyric line in your Discord activity. Anyone who can see your activity can see it."
                                    value={s.ciderSharePresenceLyrics}
                                    onChange={v => {
                                        settings.store.ciderSharePresenceLyrics = v;
                                        configureCiderPresence(v);
                                        forceUpdate();
                                    }}
                                    hideBorder
                                />
                            )}
                            <Flex gap={8} style={{ paddingTop: "10px", flexWrap: "wrap" }}>
                                <Button
                                    variant="primary"
                                    size="small"
                                    onClick={() => openCiderModal("Player")}
                                >
                                    Open Cider Player & Connection Setup
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => openCiderModal("Lyrics")}
                                >
                                    Open Cider Lyrics
                                </Button>
                            </Flex>
                        </Card>
                        <Card variant="primary">
                            <Paragraph style={{ fontSize: "12px", lineHeight: "1.5em", color: "var(--text-muted)" }}>
                                <strong>How Cider Integration Works:</strong>
                                <br />
                                • Requires <strong>Cider 2</strong> running with its local API enabled on <code>http://127.0.0.1:10767</code> (TestCord desktop only).
                                <br />
                                • Click <strong>Open Cider Player &amp; Connection Setup</strong> to approve TestCord in Cider or enter an API token (<code>Settings → Connectivity → API Tokens</code>).
                                <br />
                                • Grant <strong>Playback</strong>, <strong>Lyrics</strong>, <strong>Queue</strong>, <strong>Library</strong>, and <strong>Audio</strong> scopes for full controls, synced karaoke lyrics, queue management, Apple Music search, and audio settings.
                            </Paragraph>
                        </Card>
                    </div>
                )}

                {tab === "local" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Show Local Music Controls"
                                description="Play local audio files directly inside Discord from the user panel without an external app."
                                value={s.showLocalControls}
                                onChange={v => {
                                    settings.store.showLocalControls = v;
                                    if (v && settings.store.localRichPresence) startLocalPresence();
                                    forceUpdate();
                                }}
                            />
                            <FormSwitch
                                title="Show Player When Idle"
                                description="Keep a compact Local Music bar in the user panel when stopped so you can start playback or open the folder anytime."
                                value={s.localShowWhenIdle}
                                onChange={v => { settings.store.localShowWhenIdle = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Show Local Synced Lyrics"
                                description={'Fetch synchronized LRCLIB lyrics for local tracks named in the "Artist - Title" format.'}
                                value={s.showLocalLyrics}
                                onChange={v => { settings.store.showLocalLyrics = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Header Bar Quick-Player Button"
                                description="Add a toolbar button in Discord's top header bar with a quick-access player popout and track picker."
                                value={s.localHeaderBarButton}
                                onChange={v => {
                                    settings.store.localHeaderBarButton = v;
                                    syncLocalHeaderBarButton(v);
                                    if (v && settings.store.localRichPresence) startLocalPresence();
                                    forceUpdate();
                                }}
                            />
                            <FormSwitch
                                title="Discord Rich Presence"
                                description="Show the currently playing local song as a Listening Rich Presence activity with live timestamps."
                                value={s.localRichPresence}
                                onChange={v => {
                                    settings.store.localRichPresence = v;
                                    if (v) startLocalPresence();
                                    else stopLocalPresence();
                                    forceUpdate();
                                }}
                            />
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Custom Music Folder Path (optional, defaults to EasyMusic folder):
                                </Paragraph>
                                <Input
                                    placeholder="Leave empty to use default userData/EasyMusic folder"
                                    initialValue={s.localMusicFolder ?? ""}
                                    onChange={v => {
                                        settings.store.localMusicFolder = v;
                                        void LocalAudioStore.refreshSongs();
                                        forceUpdate();
                                    }}
                                />
                            </div>
                            <Flex gap={8} style={{ paddingTop: "8px", flexWrap: "wrap" }}>
                                <Button
                                    variant="primary"
                                    size="small"
                                    onClick={openLocalMusicModal}
                                >
                                    Open Local Player &amp; Library
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        void LocalAudioStore.openFolder().then(err => {
                                            if (err) showToast(err, Toasts.Type.FAILURE);
                                        });
                                    }}
                                >
                                    <Flex alignItems="center" gap={6}>
                                        <FolderIcon width={14} height={14} />
                                        <span>Open Music Folder</span>
                                    </Flex>
                                </Button>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        void LocalAudioStore.refreshSongs().then(() => {
                                            showToast(`Found ${LocalAudioStore.songs.length} local tracks`, Toasts.Type.SUCCESS);
                                        });
                                    }}
                                >
                                    Refresh Songs
                                </Button>
                            </Flex>
                        </Card>
                        <Card variant="primary">
                            <Paragraph style={{ fontSize: "12px", lineHeight: "1.5em", color: "var(--text-muted)" }}>
                                <strong>How Local Music Playback Works:</strong>
                                <br />
                                • Supported formats: <code>.mp3</code>, <code>.wav</code>, <code>.ogg</code>, <code>.flac</code>, <code>.m4a</code>, <code>.aac</code>, <code>.opus</code>, and <code>.webm</code> (TestCord desktop only).
                                <br />
                                • By default, songs are loaded from your existing <code>EasyMusic</code> folder under Discord's <code>userData</code> directory, or any absolute directory set above.
                                <br />
                                • Name files as <code>Artist - Title.mp3</code> to populate artist metadata for Discord Rich Presence and LRCLIB synced lyrics.
                            </Paragraph>
                        </Card>
                    </div>
                )}

                {tab === "lyrics" && (
                    <div style={{ display: "grid", gap: "10px" }}>
                        <Card variant="primary">
                            <FormSwitch
                                title="Hover Controls Only"
                                description="Only show player controls when hovering or holding/double-pressing Ctrl."
                                value={s.hoverControls}
                                onChange={v => {
                                    settings.store.hoverControls = v;
                                    toggleHoverControls(v);
                                    forceUpdate();
                                }}
                            />
                            <FormSwitch
                                title="Fallback Lyrics Provider"
                                description="Try alternative providers when the primary provider has no lyrics."
                                value={s.fallbackProvider}
                                onChange={v => { settings.store.fallbackProvider = v; refreshSpotifyLyrics(); forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Show Toast on Missing Lyrics"
                                description="Show a toast notification when lyrics cannot be found."
                                value={s.showFailedToasts}
                                onChange={v => { settings.store.showFailedToasts = v; forceUpdate(); }}
                            />
                            <FormSwitch
                                title="Smooth Lyrics Scrolling"
                                description="Glide to the active line. Turn off to snap straight to it instead."
                                value={s.smoothScroll}
                                onChange={v => { settings.store.smoothScroll = v; forceUpdate(); }}
                            />
                            {s.lyricsProvider === Provider.SpicyLyrics && (
                                <FormSwitch
                                    title="Dynamic Background"
                                    description="Animated album-art background behind Spicy Lyrics. Turn off to save GPU/CPU."
                                    value={s.dynamicBackground}
                                    onChange={v => { settings.store.dynamicBackground = v; forceUpdate(); }}
                                />
                            )}
                            {s.lyricsProvider === Provider.SpicyLyrics && (
                                <FormSwitch
                                    title="Lyrics Animation"
                                    description="Word scale, lift and glow, held-word letters and the bouncing interlude dots. When off, words only get the colour sweep."
                                    value={s.lyricsAnimation}
                                    onChange={v => { settings.store.lyricsAnimation = v; forceUpdate(); }}
                                />
                            )}
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Lyrics Position Relative to Player:
                                </Paragraph>
                                <Select
                                    options={[
                                        { label: "Above player", value: "above" },
                                        { label: "Below player", value: "below" },
                                    ]}
                                    isSelected={v => v === s.lyricsPosition}
                                    select={v => { settings.store.lyricsPosition = v as "above" | "below"; forceUpdate(); }}
                                    serialize={v => String(v)}
                                />
                            </div>
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Default Lyrics Provider:
                                </Paragraph>
                                <Select
                                    options={[
                                        { label: "LRCLIB (Default)", value: Provider.Lrclib },
                                        { label: "Spotify (Musixmatch)", value: Provider.Spotify },
                                        { label: "Spicy Lyrics (experimental)", value: Provider.SpicyLyrics },
                                    ]}
                                    isSelected={v => v === s.lyricsProvider}
                                    select={v => { settings.store.lyricsProvider = v as Provider; refreshSpotifyLyrics(); forceUpdate(); }}
                                    serialize={v => String(v)}
                                />
                            </div>
                            <div style={{ padding: "10px 0" }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Universal Lyrics Delay:
                                </Paragraph>
                                <Slider
                                    key={sliderKey}
                                    minValue={-2500}
                                    maxValue={2500}
                                    initialValue={settings.store.lyricDelay}
                                    onValueRender={v => `${Math.round(v)}ms`}
                                    onValueChange={v => { settings.store.lyricDelay = Math.round(v); setInputKey(k => k + 1); forceUpdate(); }}
                                />
                                <Flex gap={8} style={{ marginTop: "8px", justifyContent: "center", alignItems: "center" }}>
                                    {[-100, -10, -1].map(nudgeButton)}
                                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                        <div style={{ width: "90px" }}>
                                            <Input
                                                key={inputKey}
                                                placeholder="0"
                                                initialValue={String(settings.store.lyricDelay)}
                                                onChange={v => {
                                                    const n = Number(v);
                                                    if (!v.trim() || Number.isNaN(n)) return;
                                                    setDelay(n);
                                                    setSliderKey(k => k + 1);
                                                    forceUpdate();
                                                }}
                                            />
                                        </div>
                                        <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)" }}>ms</Paragraph>
                                    </div>
                                    {[1, 10, 100].map(nudgeButton)}
                                    <Button
                                        variant="secondary"
                                        size="small"
                                        onClick={() => {
                                            setDelay(0);
                                            setSliderKey(k => k + 1);
                                            setInputKey(k => k + 1);
                                            forceUpdate();
                                        }}
                                    >
                                        Reset
                                    </Button>
                                </Flex>
                            </div>
                            <div style={{ padding: "10px 0", display: `${settings.store.lyricsProvider === Provider.Spotify ? "unset" : "none"}` }}>
                                <Paragraph style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>
                                    Spotify lyrics API base URL:
                                </Paragraph>
                                <Input
                                    placeholder={"https://spotify-lyrics-api-pi.vercel.app"}
                                    initialValue={settings.store.spotifyLyricsApiUrl ?? ""}
                                    onChange={v => { settings.store.spotifyLyricsApiUrl = v; refreshSpotifyLyrics(); forceUpdate(); }}
                                />
                            </div>
                            <div style={{ paddingTop: "8px" }}>
                                <Button
                                    variant="secondary"
                                    size="small"
                                    onClick={() => {
                                        clearLyricsCache();
                                        clearCiderLyricsCache();
                                        clearLocalLyricsCache();
                                        refreshSpotifyLyrics();
                                        showToast("Lyrics cache purged", Toasts.Type.SUCCESS);
                                        forceUpdate();
                                    }}
                                >
                                    Purge Lyrics Cache
                                </Button>
                            </div>
                        </Card>
                    </div>
                )}
            </div>
        </Modal>
    );
}

export function openMusicControlsSettings() {
    openModalLazy(async () => modalProps => <MusicControlsSettingsModal modalProps={modalProps} />);
}

export const musicControlsModule: Omit<UserAreaModule, "order" | "enabled"> = {
    id: "music-controls",
    name: "Music Controls",
    description: "Spotify, Tidal, Strawberry, Cider & local audio playback controls, song progress, and synced lyrics right in your user panel.",
    authors: [Devs.Ven, Devs.afn, Devs.KraXen72, Devs.Av32000, Devs.nin0dev, Devs.thororen, EquicordDevs.vmohammad, Devs.Joona, TestcordDevs.x2b],
    version: "2.3.0",
    tags: ["Media", "Audio", "Spotify", "Tidal", "Strawberry", "Cider", "Apple Music", "Local"],
    position: "above",
    render: () => <MusicControlsComponent isPreview={false} />,
    onEnable: startMusicControls,
    onDisable: stopMusicControls,
    settingsComponent: MusicControlsSettingsModal,
};

export { settings };
export type { Track as CiderTrack } from "./cider/api";
export { openCiderModal } from "./cider/Player";
export type { LocalTrack } from "./local/LocalAudioStore";
export { LocalAudioStore } from "./local/LocalAudioStore";
export { openLocalMusicModal } from "./local/LocalMusicModal";
export type { Track as SpotifyTrack } from "./spotify/SpotifyStore";
export { SpotifyStore } from "./spotify/SpotifyStore";
export type { StrawberryTrack } from "./strawberry/StrawberryStore";
export { StrawberryStore } from "./strawberry/StrawberryStore";
export type { Track as TidalTrack } from "./tidal/TidalStore";
export { TidalStore } from "./tidal/TidalStore";
