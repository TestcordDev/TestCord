/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SYM_LAZY_CACHED } from "@utils/lazy";
import { Logger } from "@utils/Logger";
import type { PluginNative } from "@utils/types";
import { proxyLazyWebpack } from "@webpack";
import { Flux, FluxDispatcher } from "@webpack/common";

import { settings } from "../settings";
import { type LocalRepeatMode, parseLocalTrackFilename, pickNextTrackIndex } from "./utils";

export interface LocalTrack {
    file: string;
    id: string;
    name: string;
    artist: string;
    duration: number;
}

const logger = new Logger("LocalMusicControls");

function getNative() {
    return VencordNative?.pluginHelpers?.PanelLayout as PluginNative<typeof import("../../../native")> | undefined;
}

function getConfiguredFolder(): string | undefined {
    const folder = settings.store.localMusicFolder?.trim();
    return folder || undefined;
}

export const LocalAudioStore = proxyLazyWebpack(() => {
    const { Store } = Flux;

    class LocalAudioStoreClass extends Store {
        public songs: string[] = [];
        public index = 0;
        public track: LocalTrack | null = null;
        public isPlaying = false;
        public isStopped = true;
        public mPosition = 0;
        public start = 0;
        public repeat: LocalRepeatMode = "playlist";
        public shuffle = false;
        public volume = Math.max(0, Math.min(100, Math.round(settings.store.localVolume ?? 100)));
        public folderPath = "";
        public loading = false;
        public error = "";
        public initialized = false;
        public seekRevision = 0;

        private audio: HTMLAudioElement | null = null;
        private blobUrl: string | undefined;
        private loadedFile: string | null = null;
        private loadGeneration = 0;
        private refreshPromise: Promise<void> | null = null;

        private readonly handleMetadata = () => {
            if (!this.audio || !this.track) return;
            const durationMs = Number.isFinite(this.audio.duration) && this.audio.duration > 0
                ? Math.round(this.audio.duration * 1000)
                : 0;
            if (durationMs !== this.track.duration) {
                this.track = { ...this.track, duration: durationMs };
                this.seekRevision++;
                this.emitChange();
            }
        };

        private readonly handlePlay = () => {
            if (!this.audio) return;
            this.mPosition = Math.round(this.audio.currentTime * 1000);
            this.start = Date.now();
            this.isPlaying = true;
            this.isStopped = false;
            this.seekRevision++;
            this.emitChange();
        };

        private readonly handlePause = () => {
            if (!this.audio) return;
            this.mPosition = Math.round(this.audio.currentTime * 1000);
            this.start = Date.now();
            if (this.isPlaying) {
                this.isPlaying = false;
                this.seekRevision++;
                this.emitChange();
            }
        };

        private readonly handleSeeked = () => {
            if (!this.audio) return;
            this.mPosition = Math.round(this.audio.currentTime * 1000);
            this.start = Date.now();
            this.seekRevision++;
            this.emitChange();
        };

        private readonly handleEnded = () => {
            if (!this.songs.length) {
                this.stop();
                return;
            }
            const nextIdx = pickNextTrackIndex(this.index, this.songs.length, 1, this.shuffle, this.repeat, true);
            if (nextIdx === null) {
                this.stop();
                return;
            }
            if (nextIdx === this.index && this.audio && this.loadedFile === this.songs[this.index]) {
                this.audio.currentTime = 0;
                this.mPosition = 0;
                this.start = Date.now();
                this.seekRevision++;
                void this.audio.play().catch(err => {
                    logger.warn("Failed to replay local track:", err);
                    this.isPlaying = false;
                    this.emitChange();
                });
                this.emitChange();
                return;
            }
            void this.loadTrack(nextIdx, true);
        };

        private readonly handleAudioError = () => {
            this.isPlaying = false;
            this.loading = false;
            this.error = "Unable to decode or play this audio file.";
            this.emitChange();
        };

        private ensureAudio(): HTMLAudioElement {
            if (!this.audio) {
                const audio = new Audio();
                audio.volume = this.volume / 100;
                audio.addEventListener("loadedmetadata", this.handleMetadata);
                audio.addEventListener("durationchange", this.handleMetadata);
                audio.addEventListener("play", this.handlePlay);
                audio.addEventListener("pause", this.handlePause);
                audio.addEventListener("seeked", this.handleSeeked);
                audio.addEventListener("ended", this.handleEnded);
                audio.addEventListener("error", this.handleAudioError);
                this.audio = audio;
            }
            return this.audio;
        }

        private revokeBlobUrl() {
            if (this.blobUrl) {
                URL.revokeObjectURL(this.blobUrl);
                this.blobUrl = undefined;
            }
        }

        public get position(): number {
            let pos = this.mPosition;
            if (this.isPlaying) {
                pos += Date.now() - this.start;
            }
            const duration = this.track?.duration ?? 0;
            if (duration > 0) return Math.min(duration, Math.max(0, pos));
            return Math.max(0, pos);
        }

        public ensureInitialized(): Promise<void> {
            if (this.initialized) return Promise.resolve();
            return this.refreshSongs();
        }

        public refreshSongs(): Promise<void> {
            if (this.refreshPromise) return this.refreshPromise;

            const native = getNative();
            if (!native?.getLocalMusicSongs) {
                this.initialized = true;
                this.error = "Local music playback is only available on TestCord desktop.";
                this.emitChange();
                return Promise.resolve();
            }

            const run = (async () => {
                const res = await native.getLocalMusicSongs(getConfiguredFolder());
                this.initialized = true;
                if (!res.success) {
                    this.songs = [];
                    this.folderPath = res.path ?? "";
                    this.error = res.error ?? "Failed to read local music folder.";
                    if (this.isStopped) this.track = null;
                    this.emitChange();
                    return;
                }

                const prevFile = this.loadedFile ?? this.songs[this.index] ?? null;
                this.songs = res.songs;
                this.folderPath = res.path ?? "";
                this.error = "";

                if (prevFile) {
                    const existingIndex = this.songs.indexOf(prevFile);
                    this.index = existingIndex >= 0 ? existingIndex : 0;
                } else {
                    this.index = 0;
                }

                if (!this.songs.length && this.isStopped) {
                    this.track = null;
                }

                this.emitChange();
            })().catch(err => {
                logger.error("Failed to refresh local songs:", err);
                this.initialized = true;
                this.error = "Failed to scan the local music folder.";
                this.emitChange();
            }).finally(() => {
                this.refreshPromise = null;
            });

            this.refreshPromise = run;
            return run;
        }

        public async loadTrack(nextIndex: number, autoplay = false): Promise<void> {
            const native = getNative();
            if (!native?.readLocalMusicSong) {
                this.error = "Local music playback is only available on TestCord desktop.";
                this.emitChange();
                return;
            }

            if (!this.songs.length) {
                await this.refreshSongs();
                if (!this.songs.length) return;
            }

            const targetIndex = ((nextIndex % this.songs.length) + this.songs.length) % this.songs.length;
            const file = this.songs[targetIndex];
            const meta = parseLocalTrackFilename(file);
            const gen = ++this.loadGeneration;

            this.index = targetIndex;
            this.track = {
                file,
                id: file,
                name: meta.title,
                artist: meta.artist,
                duration: 0,
            };
            this.mPosition = 0;
            this.start = Date.now();
            this.isStopped = false;
            this.loading = true;
            this.error = "";
            this.emitChange();

            try {
                const res = await native.readLocalMusicSong(file, getConfiguredFolder());
                if (gen !== this.loadGeneration) return;

                if (!res.success || !res.data) {
                    this.isPlaying = false;
                    this.loading = false;
                    this.error = res.error ?? "Failed to read audio file.";
                    this.emitChange();
                    return;
                }

                const player = this.ensureAudio();
                player.pause();
                this.revokeBlobUrl();

                const blob = new Blob([res.data], { type: res.mimeType ?? "application/octet-stream" });
                this.blobUrl = URL.createObjectURL(blob);
                this.loadedFile = file;
                player.src = this.blobUrl;
                player.currentTime = 0;
                player.volume = this.volume / 100;
                this.loading = false;

                if (autoplay) {
                    await player.play();
                    if (gen !== this.loadGeneration) return;
                    if (!this.isPlaying) {
                        this.isPlaying = true;
                        this.isStopped = false;
                        this.start = Date.now();
                        this.seekRevision++;
                        this.emitChange();
                    }
                    return;
                }
                this.isPlaying = false;
                this.emitChange();
            } catch (err) {
                if (gen !== this.loadGeneration) return;
                logger.warn("Failed to play local track:", err);
                this.isPlaying = false;
                this.loading = false;
                this.error = "Could not start playback for this file.";
                this.emitChange();
            }
        }

        public playTrack(targetIndex: number): Promise<void> {
            return this.loadTrack(targetIndex, true);
        }

        public async setPlaying(playing: boolean): Promise<void> {
            if (!playing) {
                if (this.audio && !this.audio.paused) {
                    this.audio.pause();
                } else if (this.isPlaying) {
                    this.isPlaying = false;
                    this.seekRevision++;
                    this.emitChange();
                }
                return;
            }

            if (!this.songs.length) {
                await this.refreshSongs();
                if (!this.songs.length) {
                    this.error = "No audio files found in the music folder.";
                    this.emitChange();
                    return;
                }
            }

            const currentFile = this.songs[this.index];
            if (!this.audio || !this.audio.src || this.loadedFile !== currentFile || this.isStopped) {
                await this.loadTrack(this.index, true);
                return;
            }

            try {
                this.error = "";
                await this.audio.play();
                if (!this.isPlaying) {
                    this.isPlaying = true;
                    this.isStopped = false;
                    this.mPosition = Math.round(this.audio.currentTime * 1000);
                    this.start = Date.now();
                    this.seekRevision++;
                    this.emitChange();
                }
            } catch (err) {
                logger.warn("Failed to resume local playback:", err);
                this.isPlaying = false;
                this.error = "Could not resume playback.";
                this.emitChange();
            }
        }

        public togglePlay(): Promise<void> {
            return this.setPlaying(!this.isPlaying);
        }

        public stop() {
            this.loadGeneration++;
            if (this.audio) {
                this.audio.pause();
                this.audio.currentTime = 0;
            }
            this.isPlaying = false;
            this.isStopped = true;
            this.loading = false;
            this.mPosition = 0;
            this.start = Date.now();
            this.seekRevision++;
            this.emitChange();
        }

        public previous() {
            if (!this.songs.length) return;
            if (settings.store.previousButtonRestartsTrack && this.position > 3000) {
                this.seek(0);
                return;
            }
            const nextIdx = pickNextTrackIndex(this.index, this.songs.length, -1, this.shuffle, this.repeat, false);
            if (nextIdx !== null) {
                void this.loadTrack(nextIdx, this.isPlaying);
            }
        }

        public next() {
            if (!this.songs.length) return;
            const nextIdx = pickNextTrackIndex(this.index, this.songs.length, 1, this.shuffle, this.repeat, false);
            if (nextIdx !== null) {
                void this.loadTrack(nextIdx, this.isPlaying);
            }
        }

        public seek(ms: number) {
            if (!this.audio || !this.audio.src) return;
            const duration = this.track?.duration ?? 0;
            const clamped = duration > 0 ? Math.max(0, Math.min(duration, ms)) : Math.max(0, ms);
            this.audio.currentTime = clamped / 1000;
            this.mPosition = clamped;
            this.start = Date.now();
            this.seekRevision++;
            this.emitChange();
        }

        public setVolume(percent: number) {
            const clamped = Math.max(0, Math.min(100, Math.round(percent)));
            this.volume = clamped;
            settings.store.localVolume = clamped;
            if (this.audio) {
                this.audio.volume = clamped / 100;
            }
            this.emitChange();
        }

        public setShuffle(shuffle: boolean) {
            this.shuffle = shuffle;
            this.emitChange();
        }

        public setRepeat(mode: LocalRepeatMode) {
            this.repeat = mode;
            this.emitChange();
        }

        public cycleRepeat() {
            const next: LocalRepeatMode = this.repeat === "playlist"
                ? "track"
                : this.repeat === "track"
                    ? "off"
                    : "playlist";
            this.setRepeat(next);
        }

        public async openFolder(): Promise<string | null> {
            const native = getNative();
            if (!native?.openLocalMusicFolder) {
                return "Local music folder is only available on TestCord desktop.";
            }
            const res = await native.openLocalMusicFolder(getConfiguredFolder());
            if (!res.success) {
                const msg = res.error ?? "Failed to open music folder.";
                this.error = msg;
                this.emitChange();
                return msg;
            }
            return null;
        }

        public destroy() {
            this.loadGeneration++;
            if (this.audio) {
                this.audio.pause();
                this.audio.removeEventListener("loadedmetadata", this.handleMetadata);
                this.audio.removeEventListener("durationchange", this.handleMetadata);
                this.audio.removeEventListener("play", this.handlePlay);
                this.audio.removeEventListener("pause", this.handlePause);
                this.audio.removeEventListener("seeked", this.handleSeeked);
                this.audio.removeEventListener("ended", this.handleEnded);
                this.audio.removeEventListener("error", this.handleAudioError);
                this.audio.removeAttribute("src");
                this.audio.load();
                this.audio = null;
            }
            this.revokeBlobUrl();
            this.loadedFile = null;
            this.isPlaying = false;
            this.isStopped = true;
            this.loading = false;
            this.mPosition = 0;
            this.track = null;
            this.songs = [];
            this.initialized = false;
        }
    }

    return new LocalAudioStoreClass(FluxDispatcher);
});

export function stopLocalAudioStore() {
    LocalAudioStore[SYM_LAZY_CACHED]?.destroy();
}
