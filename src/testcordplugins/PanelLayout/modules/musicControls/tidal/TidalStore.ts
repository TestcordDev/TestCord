/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { SYM_LAZY_CACHED } from "@utils/lazy";
import { Logger } from "@utils/Logger";
import { proxyLazyWebpack } from "@webpack";
import { Flux, FluxDispatcher } from "@webpack/common";

import { isModuleEnabled } from "../../state";
import { settings } from "../settings";

function isTidalWanted(): boolean {
    return isPluginEnabled("PanelLayout")
        && isModuleEnabled("music-controls")
        && Boolean(settings.store.showTidalControls || settings.store.showTidalLyrics);
}

export interface Track {
    id: string;
    name: string;
    artist: string;
    imageSrc?: string | null;
    songDuration: number;
    elapsedSeconds?: number;
    url?: string;
    album?: string | null;
    vibrantColor?: string | null;
}

export interface PlayerState {
    track: Track | null;
    isPlaying: boolean,
    position: number,
    repeat: Repeat,
    shuffle: boolean,
    volume: number,
}

export type Repeat = 0 | 1 | 2;

const logger = new Logger("TidalControls");

function mapApiResponseToTrack(apiData: any): Track | null {
    if (!apiData?.track) return null;

    const { track } = apiData;
    const artist = track.artist?.name || (track.artists?.[0]?.name) || "Unknown Artist";

    return {
        name: track.title || "Unknown Title",
        artist,
        imageSrc: apiData.coverUrl || null,
        songDuration: apiData.duration || track.duration || 0,
        elapsedSeconds: apiData.currentTime || 0,
        url: track.url || null,
        album: track.album?.title || null,
        id: track.id?.toString() || "0",
        vibrantColor: track.album?.vibrantColor || null,
    };
}

type Message = { type: "update"; all: boolean; fields?: any; field?: string; value?: any; } | { type: "subscribed" | "unsubscribed" | "ok" | "error";[key: string]: any; };

class TidalSocket {
    public onChange: (e: Message) => void;
    public ready = false;
    public destroyed = false;

    public socket: WebSocket | undefined;
    private reconnectTimeout: ReturnType<typeof setTimeout> | undefined;
    private reconnectDelay = 5_000;

    constructor(onChange: typeof this.onChange) {
        this.onChange = onChange;
        if (isTidalWanted()) {
            this.reconnect();
        }
    }

    public start() {
        this.destroyed = false;
        this.reconnectDelay = 5_000;
        this.reconnect();
    }

    public reconnect() {
        if (this.ready || this.destroyed || !isTidalWanted()) return;
        if (this.socket && (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN)) return;
        try {
            this.initWs();
        } catch (e) {
            logger.error("Failed to connect to Tidal WebSocket", e);
            this.scheduleReconnect();
        }
    }

    public close() {
        this.destroyed = true;
        this.ready = false;
        this.clearReconnect();
        this.socket?.close();
        this.socket = undefined;
    }

    private clearReconnect() {
        if (this.reconnectTimeout === undefined) return;
        clearTimeout(this.reconnectTimeout);
        this.reconnectTimeout = undefined;
    }

    private scheduleReconnect() {
        if (this.destroyed || !isTidalWanted()) return;
        this.clearReconnect();
        this.reconnectTimeout = setTimeout(() => {
            this.reconnectTimeout = undefined;
            this.reconnect();
        }, this.reconnectDelay);
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 300_000);
    }

    private send(payload: Record<string, unknown>) {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
        try {
            this.socket.send(JSON.stringify(payload));
        } catch (err) {
            logger.error("Failed to send Tidal WebSocket action:", err);
        }
    }

    get routes() {
        return {
            "play": () => this.send({ action: "resume" }),
            "pause": () => this.send({ action: "pause" }),
            "toggle": () => this.send({ action: "toggle" }),
            "previous": () => this.send({ action: "previous" }),
            "next": () => this.send({ action: "next" }),
            "seek": (seconds: number) => this.send({ action: "seek", time: seconds }),
            "shuffle": (shuffle: boolean) => this.send({ action: "setShuffleMode", shuffle }),
            "repeat": (mode: Repeat) => this.send({ action: "setRepeatMode", mode }),
            "volume": (volume: number) => this.send({ action: "volume", volume }),
        };
    }

    private initWs() {
        const url = settings.store.websocketURL || "ws://localhost:24123";
        if (!url) {
            return;
        }
        const previous = this.socket;
        this.socket = undefined;
        previous?.close();

        let socket: WebSocket;
        try {
            socket = new WebSocket(url);
        } catch {
            this.scheduleReconnect();
            return;
        }
        this.socket = socket;

        socket.addEventListener("open", () => {
            if (this.socket !== socket) return;
            this.ready = true;
            this.reconnectDelay = 5_000;
            this.send({ action: "subscribe", all: true, fields: ["currentTime"] });
        });

        socket.addEventListener("close", () => {
            if (this.socket !== socket) return;
            this.socket = undefined;
            this.ready = false;
            this.scheduleReconnect();
            this.onChange({ type: "update", all: true, fields: { playing: false, track: null, currentTime: 0, repeatMode: 0, shuffle: false, volume: 100 } });
        });

        socket.addEventListener("message", e => {
            let message: Message;
            try {
                message = JSON.parse(e.data) as Message;

                switch (message.type) {
                    case "update":
                        this.onChange(message);
                        break;
                    case "subscribed":
                        logger.info("Successfully subscribed to Tidal API updates");
                        break;
                    case "error":
                        logger.error("Tidal API error:", message);
                        break;
                }
            } catch (err) {
                logger.error("Invalid JSON:", err, `\n${e.data}`);
                return;
            }
        });
    }
}

export const TidalStore = proxyLazyWebpack(() => {
    const { Store } = Flux;

    class TidalStore extends Store {
        public mPosition = 0;
        public start = 0;

        public track: Track | null = null;
        public isPlaying = false;
        public repeat: Repeat = 0;
        public shuffle = false;
        public volume = 100;
        public playerElement: HTMLElement | null = null;
        public socket = new TidalSocket((message: Message) => {
            if (message.type === "update" && message.all && message.fields) {
                const apiData = message.fields;

                const track = mapApiResponseToTrack(apiData);

                if (track) {
                    store.track = { ...track };
                    store.position = (apiData.currentTime || 0);
                    if (track.vibrantColor) {
                        if (this.playerElement && this.playerElement.isConnected) {
                            this.playerElement.style.setProperty("--eq-tdl-slider-gradient", `linear-gradient(to right, ${track.vibrantColor} 80%, #E5E5E5 100%)`);
                            this.playerElement.style.setProperty("--eq-tdl-slider-grabber", track.vibrantColor);
                        } else {
                            this.playerElement = document.querySelector("#eq-tdl-player");
                            if (this.playerElement) {
                                this.playerElement.style.setProperty("--eq-tdl-slider-gradient", `linear-gradient(to right, ${track.vibrantColor} 80%, #E5E5E5 100%)`);
                                this.playerElement.style.setProperty("--eq-tdl-slider-grabber", track.vibrantColor);
                            }
                        }
                    }
                } else if ("track" in apiData && !apiData.track) {
                    store.track = null;
                    store.mPosition = 0;
                }

                if (apiData.playing !== undefined) store.isPlaying = apiData.playing;
                if (apiData.repeatMode !== undefined) store.repeat = apiData.repeatMode;
                if (apiData.shuffle !== undefined) store.shuffle = apiData.shuffle;
                if (apiData.volume !== undefined) store.volume = apiData.volume;

                store.emitChange();
            }
        });

        public connect() {
            if (!isTidalWanted()) return;
            this.socket.start();
        }

        public openExternal(path: string) {
            if (!path) return;
            const normalized = path.replace(/^https?:\/\/(www\.)?tidal\.com/i, "tidal://");
            try {
                const parsed = new URL(normalized);
                if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "tidal:") {
                    VencordNative.native.openExternal(normalized);
                }
            } catch { }
        }

        set position(p: number) {
            this.mPosition = p * 1000;
            this.start = Date.now();
        }

        get position(): number {
            let pos = this.mPosition;
            if (this.isPlaying) {
                pos += Date.now() - this.start;
            }
            return pos;
        }

        previous() {
            if (!this.ensureSocketReady()) return;
            this.socket.routes.previous();
        }
        next() {
            if (!this.ensureSocketReady()) return;
            this.socket.routes.next();
        }
        setVolume(percent: number) {
            if (!this.ensureSocketReady()) return;
            const volume = Math.max(1, Math.min(100, Math.round(percent)));
            this.socket.routes.volume(volume);
            this.volume = volume;
            this.emitChange();
        }
        setPlaying(playing: boolean) {
            if (!this.ensureSocketReady()) return;
            this.socket.routes[playing ? "play" : "pause"]();
            this.isPlaying = playing;
        }
        setRepeat(state: Repeat) {
            if (!this.ensureSocketReady()) return;
            this.socket.routes.repeat(state);
            this.repeat = state;
            this.emitChange();
        }
        setShuffle(state: boolean) {
            if (!this.ensureSocketReady()) return;
            this.socket.routes.shuffle(state);
            this.shuffle = state;
            this.emitChange();
        }
        seek(ms: number) {
            if (!this.ensureSocketReady()) return;
            this.socket.routes.seek(Math.round(ms / 1000));
        }

        public ensureSocketReady(): boolean {
            if (!this.socket || !this.socket.ready) {
                return false;
            }
            return true;
        }

        public destroy() {
            this.socket.close();
            if (this.track !== null || this.isPlaying) {
                this.track = null;
                this.isPlaying = false;
                this.mPosition = 0;
                this.emitChange();
            }
        }
    }

    const store = new TidalStore(FluxDispatcher);

    return store;
});

export function stopTidalStore() {
    TidalStore[SYM_LAZY_CACHED]?.destroy();
}
