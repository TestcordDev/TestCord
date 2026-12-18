/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";

import {
    type Connection,
    errorMessage,
    getConnection,
    isAuthError,
    type Playback,
    probeConnection,
    request,
    type Track
} from "./api";

export interface PlaybackSnapshot {
    connection?: Connection;
    playback?: Playback;
    /** performance.now() when the playback sample was received. */
    sampleTime: number;
    problem: string;
    blocked: boolean;
}

type Listener = (snapshot: PlaybackSnapshot) => void;

const POLL_INTERVAL = 1500;

class PlaybackService {
    private connection?: Connection;
    private snapshot: PlaybackSnapshot = { sampleTime: 0, problem: "", blocked: false };
    private listeners = new Set<Listener>();
    private timer?: ReturnType<typeof setTimeout>;
    private active = false;
    private polling = false;
    private queued = false;
    private generation = 0;

    getSnapshot = () => this.snapshot;

    getConnection = () => this.connection;

    subscribe(listener: Listener) {
        this.listeners.add(listener);
        listener(this.snapshot);

        if (!this.active) {
            this.active = true;
            this.poll();
        }

        return () => {
            this.listeners.delete(listener);
            if (!this.listeners.size) this.stop();
        };
    }

    setConnection(connection?: Connection) {
        const sameToken = this.connection?.token === connection?.token;
        const sameScopes = this.connection?.scopes.join(",") === connection?.scopes.join(",");
        if (sameToken && sameScopes) return;

        this.connection = connection;
        this.generation++;
        this.queued = false;
        clearTimeout(this.timer);
        this.timer = undefined;

        this.emit({
            connection,
            playback: undefined,
            problem: "",
            blocked: false
        });

        if (this.active) this.poll();
    }

    refresh() {
        this.queued = true;
        clearTimeout(this.timer);
        this.timer = undefined;
        if (this.active) this.poll();
    }

    private stop() {
        this.active = false;
        this.generation++;
        this.queued = false;
        clearTimeout(this.timer);
        this.timer = undefined;
    }

    private emit(patch: Partial<PlaybackSnapshot>) {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const listener of this.listeners) listener(this.snapshot);
    }

    private schedule(delay: number) {
        clearTimeout(this.timer);
        if (!this.active) return;
        this.timer = setTimeout(() => this.poll(), delay);
    }

    private async poll() {
        if (!this.active) return;

        if (!this.connection?.scopes.includes("playback")) return;

        if (this.polling) {
            this.queued = true;
            return;
        }

        this.polling = true;
        const { generation } = this;
        const { connection } = this;

        try {
            const { data } = await request<Playback>("playback", connection.token);
            if (!this.active || generation !== this.generation) return;

            this.emit({
                playback: data,
                sampleTime: performance.now(),
                problem: ""
            });
        } catch (error) {
            if (!this.active || generation !== this.generation) return;

            const blocked = isAuthError(error);
            this.emit({
                playback: undefined,
                problem: errorMessage(error),
                blocked
            });
        } finally {
            this.polling = false;

            if (!this.active) return;

            if (this.snapshot.blocked) {
                this.queued = false;
                return;
            }

            const delay = generation === this.generation && !this.queued ? POLL_INTERVAL : 0;
            this.queued = false;
            this.schedule(delay);
        }
    }
}

export const playbackService = new PlaybackService();

let connecting: Promise<Connection | undefined> | undefined;

/**
 * Resolves a usable Cider connection without opening an approval prompt. Saved
 * connections are preferred; otherwise this probes Cider's unauthenticated
 * playback endpoint (some Cider installs allow it).
 */
export function ensurePlaybackConnection(): Promise<Connection | undefined> {
    const existing = playbackService.getConnection();
    if (existing) return Promise.resolve(existing);
    if (connecting) return connecting;

    connecting = (async () => {
        const saved = await getConnection();
        if (saved?.scopes.includes("playback")) {
            playbackService.setConnection(saved);
            return saved;
        }

        try {
            const direct = await probeConnection();
            if (direct) {
                playbackService.setConnection(direct);
                return direct;
            }
        } catch {
            // Cider is offline or still starting; the next retry handles it.
        }

        if (saved) {
            playbackService.setConnection(saved);
            return saved;
        }

        return undefined;
    })().finally(() => {
        connecting = undefined;
    });

    return connecting;
}

export function getPlaybackConnection() {
    return playbackService.getConnection();
}

export function getPlaybackSnapshot() {
    return playbackService.getSnapshot();
}

export function subscribePlayback(listener: Listener) {
    return playbackService.subscribe(listener);
}

export function setPlaybackConnection(connection?: Connection) {
    playbackService.setConnection(connection);
}

export function clearPlaybackConnection() {
    playbackService.setConnection(undefined);
}

export function refreshPlayback() {
    playbackService.refresh();
}

export function usePlayback(): PlaybackSnapshot {
    const [snapshot, setSnapshot] = useState(() => playbackService.getSnapshot());

    useEffect(() => playbackService.subscribe(setSnapshot), []);

    return snapshot;
}

export function positionAt(snapshot: PlaybackSnapshot, now = performance.now()) {
    const { playback } = snapshot;
    if (!playback) return 0;

    const current = playback.time?.currentTime ?? 0;
    const elapsed = playback.state === "playing"
        ? Math.max(0, now - snapshot.sampleTime) * (playback.rate || 1) / 1000
        : 0;
    const position = Math.max(0, current + elapsed);
    const duration = playback.time?.duration ?? 0;

    return duration > 0 ? Math.min(duration, position) : position;
}

export function useLivePlayback() {
    const snapshot = usePlayback();
    const [now, setNow] = useState(() => performance.now());
    const playing = snapshot.playback?.state === "playing";

    useEffect(() => {
        setNow(performance.now());
        if (!playing) return;

        const timer = setInterval(() => setNow(performance.now()), 200);
        return () => clearInterval(timer);
    }, [playing, snapshot.sampleTime]);

    return { ...snapshot, position: positionAt(snapshot, now) };
}

export async function runPlaybackAction(
    path: string,
    method: "POST" | "PATCH" | "PUT" | "DELETE" = "POST",
    body?: Record<string, unknown>
) {
    const connection = playbackService.getConnection();
    if (!connection) throw new Error("Connect to Cider first.");

    await request(path, connection.token, method, body);
    refreshPlayback();
}

export function trackKey(track?: Track | null) {
    if (!track) return "";
    return [
        track.playParams?.catalogId,
        track.playParams?.id,
        track.id,
        track.name,
        track.artistName,
        track.albumName
    ].join("\u001f");
}

export function trackId(track?: Track | null) {
    return track?.playParams?.catalogId ?? track?.playParams?.id ?? track?.id;
}
