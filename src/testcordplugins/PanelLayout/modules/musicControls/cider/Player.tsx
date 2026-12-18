/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { RenderModalProps } from "@vencord/discord-types";
import { Button, closeModal, Modal, openModal, TextInput, useEffect, useRef, useState } from "@webpack/common";

import { settings } from "../settings";
import { usePlayerStyle } from "../usePlayerStyle";
import { type Connection, connectWithToken, errorMessage, forgetConnection, getConnection, request, requestConnection, saveConnection } from "./api";
import ciderStyles from "./ciderStyles.css?managed";
import { Lyrics } from "./Lyrics";
import { clearPlaybackConnection, getPlaybackConnection, refreshPlayback, setPlaybackConnection, useLivePlayback } from "./playback";
import { Audio, Music, Queue, type SectionProps } from "./Sections";

const tabs = ["Player", "Lyrics", "Queue", "Music", "Audio"] as const;
export type CiderModalTab = typeof tabs[number];

const playbackActions = [
    ["Previous", "previous"], ["Next", "next"], ["Stop", "stop"]
] as const;

export function timeLabel(seconds: number) {
    const time = Math.max(0, Math.floor(seconds));
    return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`;
}

let activeModalKey: string | undefined;

export function openCiderModal(initialTab: CiderModalTab = "Player") {
    if (activeModalKey) return;
    activeModalKey = openModal(
        props => <CiderModal {...props} initialTab={initialTab} followLyrics={settings.store.ciderFollowLyrics} />,
        { onCloseCallback: () => { activeModalKey = undefined; } }
    );
}

export function closeCiderModal() {
    if (activeModalKey) {
        closeModal(activeModalKey);
        activeModalKey = undefined;
    }
}

export function CiderModal({ followLyrics, initialTab, ...props }: RenderModalProps & { followLyrics: boolean; initialTab: CiderModalTab; }) {
    usePlayerStyle(ciderStyles);

    const [connection, setConnection] = useState<Connection>();
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const [authorizing, setAuthorizing] = useState(false);
    const [manualSetup, setManualSetup] = useState(false);
    const [manualToken, setManualToken] = useState("");
    const [problem, setProblem] = useState("");
    const [tab, setTab] = useState<CiderModalTab>(initialTab);
    const [version, setVersion] = useState(0);
    const [playUrl, setPlayUrl] = useState("");
    const pending = useRef(false);
    const authAttempt = useRef(0);
    const { playback, position, problem: connectionProblem } = useLivePlayback();
    const session = connection && {
        token: connection.token,
        allows: (scope: Connection["scopes"][number]) => connection.scopes.includes(scope)
    };

    useEffect(() => {
        let active = true;
        getConnection().then(
            value => { if (active) setConnection(value ?? getPlaybackConnection()); },
            error => { if (active) setProblem(errorMessage(error)); }
        ).finally(() => { if (active) setReady(true); });
        return () => {
            active = false;
            authAttempt.current++;
        };
    }, []);

    useEffect(() => {
        if (ready) setPlaybackConnection(connection);
    }, [connection, ready]);

    async function run(operation: () => Promise<unknown>) {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setProblem("");
        try {
            await operation();
            setVersion(value => value + 1);
            refreshPlayback();
        } catch (error) {
            setProblem(errorMessage(error));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    async function authorize() {
        const attempt = ++authAttempt.current;
        setProblem("");
        setAuthorizing(true);
        try {
            const approved = await requestConnection();
            if (authAttempt.current !== attempt) return;
            await saveConnection(approved);
            if (authAttempt.current === attempt) setConnection(approved);
        } catch (error) {
            if (authAttempt.current !== attempt) return;
            setProblem(errorMessage(error));
            setManualSetup(true);
        } finally {
            if (authAttempt.current === attempt) setAuthorizing(false);
        }
    }

    const mutate: SectionProps["mutate"] = (path, method = "POST", body) => {
        if (session) void run(() => request(path, session.token, method, body));
    };

    const track = playback?.nowPlaying;
    const duration = playback?.time?.duration ?? 0;
    const artwork = track?.artwork?.url?.replaceAll("{w}", "144").replaceAll("{h}", "144");
    const section = session && { session, busy, version, mutate };
    const available = !!playback && !busy;
    const seek = (pos: number) => mutate("playback/seek", "POST", { position: pos });

    return (
        <Modal {...props} size="lg" title="Cider Controls">
            <div className="vc-cider">
                {problem && <p role="alert" className="vc-cider-error">{problem}</p>}
                {connectionProblem && <p role="status" className="vc-cider-error">{connectionProblem}</p>}
                {!ready && <p>Loading connection…</p>}
                {ready && !session && <>
                    <p>Start Cider with its local API enabled, then approve TestCord’s request in Cider.</p>
                    <div className="vc-cider-row">
                        <Button type="button" disabled={busy || authorizing} onClick={() => void authorize()}>
                            {authorizing ? "Waiting for Cider…" : "Connect to Cider"}
                        </Button>
                        {!manualSetup && <Button type="button" variant="secondary" onClick={() => {
                            authAttempt.current++;
                            setAuthorizing(false);
                            setManualSetup(true);
                        }}>Use an API token</Button>}
                    </div>
                    {authorizing && <p role="status">Switch to the Cider window and look for an approval prompt. If it doesn’t appear, use an API token instead.</p>}
                    {manualSetup && <form className="vc-cider-section" onSubmit={e => {
                        e.preventDefault();
                        if (!manualToken.trim()) return;
                        authAttempt.current++;
                        setAuthorizing(false);
                        void run(async () => {
                            const approved = await connectWithToken(manualToken.trim());
                            await saveConnection(approved);
                            setManualToken("");
                            setConnection(approved);
                        });
                    }}>
                        <p>In Cider, open Settings → Connectivity → API Tokens → Create New. Select Playback, Queue, Library, Audio, and Lyrics, then paste the token here.</p>
                        <TextInput type="password" autoComplete="off" aria-label="Cider API token" placeholder="Cider API token"
                            value={manualToken} onChange={setManualToken} disabled={busy} />
                        <div className="vc-cider-row">
                            <Button type="submit" disabled={busy || !manualToken.trim()}>{busy ? "Checking token…" : "Connect with token"}</Button>
                        </div>
                    </form>}
                </>}
                {section && <>
                    <nav className="vc-cider-row" aria-label="Cider views">
                        {tabs.map(name => <Button key={name} variant={tab === name ? "primary" : "secondary"} onClick={() => setTab(name)}>{name}</Button>)}
                    </nav>
                    {tab === "Player" && <>
                        {!session.allows("playback") && <p>Grant Playback access in Cider to use the player.</p>}
                        <div className="vc-cider-track">
                            {artwork?.startsWith("https://") && <img src={artwork} width={72} height={72} alt="" />}
                            <div>
                                <h3>{track?.name ?? (playback ? "Nothing is playing" : "Cider player")}</h3>
                                <p>{[track?.artistName, track?.albumName].filter(Boolean).join(" · ")}</p>
                            </div>
                        </div>
                        <label className="vc-cider-slider">
                            Playback position {timeLabel(position)} / {timeLabel(duration)}
                            <Seek position={position} duration={duration} disabled={!available || !duration} seek={seek} />
                        </label>
                        <div className="vc-cider-row">
                            <Button disabled={!available} onClick={() => mutate("playback/previous")}>{playbackActions[0][0]}</Button>
                            <Button disabled={!available} onClick={() => mutate("playback/toggle")}>{playback?.state === "playing" ? "Pause" : "Play"}</Button>
                            {playbackActions.slice(1).map(([label, path]) => <Button key={path} disabled={!available} variant="secondary" onClick={() => mutate(`playback/${path}`)}>{label}</Button>)}
                        </div>
                        <div className="vc-cider-row">
                            <Button disabled={!available} variant="secondary" onClick={() => mutate("playback/repeat/toggle")}>Repeat {playback?.repeatMode ?? "none"}</Button>
                            <Button disabled={!available} variant="secondary" onClick={() => mutate("playback/shuffle/toggle")}>Shuffle {playback?.shuffleMode ? "on" : "off"}</Button>
                            <Button disabled={!available} variant="secondary" onClick={() => mutate("playback/autoplay/toggle")}>Autoplay {playback?.autoplay ? "on" : "off"}</Button>
                            <label>Speed <select value={playback?.rate ?? 1} disabled={!available} onChange={e => mutate("playback/rate", "PATCH", { rate: Number(e.currentTarget.value) })}>
                                {[...new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, playback?.rate ?? 1])].sort((a, b) => a - b).map(rate => <option key={rate} value={rate}>{rate}×</option>)}
                            </select></label>
                        </div>
                        <form className="vc-cider-row" onSubmit={e => {
                            e.preventDefault();
                            const url = URL.parse(playUrl.trim());
                            if (url?.origin !== "https://music.apple.com" || url.username || url.password) {
                                setProblem("Enter an Apple Music share link.");
                                return;
                            }
                            mutate("playback/play-url", "POST", { url: url.href });
                        }}>
                            <TextInput aria-label="Apple Music link" placeholder="Apple Music link" value={playUrl} onChange={setPlayUrl} />
                            <Button type="submit" disabled={!available || !playUrl.trim()}>Play link</Button>
                        </form>
                    </>}
                    {tab === "Lyrics" && <Lyrics
                        key={JSON.stringify([track?.id, track?.playParams, track?.name, track?.artistName, track?.albumName])}
                        {...section} track={track ?? undefined} position={position} playing={playback?.state === "playing"} follow={followLyrics} seek={seek}
                    />}
                    {tab === "Queue" && <Queue {...section} />}
                    {tab === "Music" && <Music {...section} />}
                    {tab === "Audio" && <Audio {...section} />}
                    <footer className="vc-cider-row">
                        <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
                            await forgetConnection();
                            setConnection(undefined);
                            clearPlaybackConnection();
                        })}>Forget connection</Button>
                    </footer>
                </>}
            </div>
        </Modal>
    );
}

function Seek({ position, duration, disabled, seek }: { position: number; duration: number; disabled: boolean; seek(position: number): void; }) {
    const [preview, setPreview] = useState<number>();
    return <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={preview ?? position}
        disabled={disabled}
        onChange={event => setPreview(Number(event.currentTarget.value))}
        onPointerUp={event => {
            seek(Number(event.currentTarget.value));
            setPreview(undefined);
        }}
        onPointerCancel={() => setPreview(undefined)}
        onBlur={() => {
            if (preview != null) seek(preview);
            setPreview(undefined);
        }}
        onKeyUp={() => {
            if (preview != null) seek(preview);
            setPreview(undefined);
        }}
    />;
}
