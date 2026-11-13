/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { findByPropsLazy } from "@webpack";
import {
    AuthenticationStore, ChannelActions, ChannelStore, FluxDispatcher, GuildChannelStore, GuildStore,
    PermissionsBits, PermissionStore, RestAPI, RTCConnectionStore, SelectedChannelStore,
    UserStore, VoiceStateStore
} from "@webpack/common";

import type { Game, ServerProgress, SpooferStats, SpoofJob, SpoofOptions } from "./types";

const logger = new Logger("BadgeSpooferEngine", "#ff73fa");

const GAMES_CDN_URL = "https://cdn.discordapp.com/detectables/games.json";
const SCIENCE_FALLBACK_URL = "/api/v9/science?source=badge_spoofer";
const ME_ANALYTICS_URL = "/users/@me?with_analytics_token=true";
const JOB_KEY = "badge_spoofer_job";
const MAX_EVENTS_PER_BATCH = 400;

// Discord's desktop client heartbeats every 5 minutes, each beat reporting the
// wall-clock time since the previous one. The server rejects beats claiming
// wildly more than that, so every session is replayed as a chain of beats
// whose duration matches the spacing between them, and the whole session stays
// inside the ~24h window the backend tolerates.
const MAX_BACKFILL_HOURS = 24;
const MAX_BEATS_PER_SESSION = 120;
const BEAT_MS = 5 * 60 * 1000;

interface StreamerMetaStore {
    getStreamerActiveStreamMetadata: () => unknown;
}

interface MediaEngineModule {
    getMediaEngine: () => {
        getDesktopSource: (size: { width: number; height: number }, primary: boolean) => Promise<string | null>;
    };
}

interface SuperPropsModuleType {
    getSuperPropertiesBase64?: () => string;
    getSuperProperties?: () => Record<string, unknown>;
}

interface TokenModuleType {
    getToken?: () => string | null;
}

interface ScienceEvent {
    type: string;
    properties: Record<string, unknown>;
}

const StreamerMeta = findByPropsLazy("getStreamerActiveStreamMetadata") as StreamerMetaStore;
const MediaEngineModule = findByPropsLazy("getMediaEngine") as MediaEngineModule;
const SuperPropsModule = findByPropsLazy("getSuperPropertiesBase64") as SuperPropsModuleType;
const TokenModule = findByPropsLazy("getToken") as TokenModuleType;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function windowState(): string {
    if (typeof document === "undefined") return "focused";
    if (document.hasFocus()) return "focused";
    return document.visibilityState === "visible" ? "visible" : "hidden";
}

export class BadgeSpooferEngine {
    private static instance: BadgeSpooferEngine;

    private cachedGames: Game[] = [];
    private analyticsToken = "";
    private analyticsTokenFetchedAt = 0;
    private activeJob: SpoofJob | null = null;
    private abortController: AbortController | null = null;
    private isRunning = false;
    private cancelRequested = false;
    private resumeTimeout: ReturnType<typeof setTimeout> | null = null;
    private runPromise: Promise<void> | null = null;
    private streamTimer: ReturnType<typeof setInterval> | null = null;
    private autoStreamChannelId: string | null = null;
    private autoStreamTargetHours = 0;
    private autoStreamStartHours = 0;

    private stats: SpooferStats = {
        totalGamesClaimed: 0,
        totalHoursClaimed: 0,
        totalStreamHoursClaimed: 0,
        usedGames: [],
        fingerprint: ""
    };

    public static getInstance(): BadgeSpooferEngine {
        if (!BadgeSpooferEngine.instance) {
            BadgeSpooferEngine.instance = new BadgeSpooferEngine();
        }
        return BadgeSpooferEngine.instance;
    }

    public async init() {
        await this.loadStats();
        await this.loadJob();
        this.startStreamAccounting();
    }

    public async loadStats(): Promise<SpooferStats> {
        try {
            const saved = await DataStore.get("badge_spoofer_stats");
            if (saved && typeof saved === "object") {
                this.stats = {
                    totalGamesClaimed: Number(saved.totalGamesClaimed) || 0,
                    totalHoursClaimed: Number(saved.totalHoursClaimed) || 0,
                    totalStreamHoursClaimed: Number(saved.totalStreamHoursClaimed) || 0,
                    usedGames: Array.isArray(saved.usedGames) ? saved.usedGames : [],
                    fingerprint: typeof saved.fingerprint === "string" ? saved.fingerprint : ""
                };
            }
        } catch (e) {
            logger.error("Failed to load spoofer stats:", e);
        }
        return { ...this.stats };
    }

    public async saveStats(): Promise<void> {
        try {
            await DataStore.set("badge_spoofer_stats", this.stats);
        } catch (e) {
            logger.error("Failed to save spoofer stats:", e);
        }
    }

    public getStats(): SpooferStats {
        return { ...this.stats };
    }

    private async loadJob() {
        try {
            const saved = await DataStore.get(JOB_KEY);
            if (!saved || typeof saved !== "object") {
                this.activeJob = null;
                return;
            }

            const job = saved as SpoofJob;
            if (
                !Array.isArray(job.games) ||
                job.games.length === 0 ||
                typeof job.nextIndex !== "number" ||
                job.nextIndex < 0 ||
                job.nextIndex > job.games.length ||
                !job.options
            ) {
                await DataStore.del(JOB_KEY);
                this.activeJob = null;
                return;
            }

            this.activeJob = job;
        } catch (e) {
            logger.error("Failed to load saved spoofer job:", e);
            this.activeJob = null;
        }
    }

    private async saveJob(job: SpoofJob) {
        this.activeJob = job;
        try {
            await DataStore.set(JOB_KEY, job);
        } catch (e) {
            logger.error("Failed to save spoofer job:", e);
        }
    }

    private async clearJob() {
        this.activeJob = null;
        try {
            await DataStore.del(JOB_KEY);
        } catch (e) {
            logger.error("Failed to clear spoofer job:", e);
        }
    }

    public hasPendingJob(): boolean {
        return this.activeJob !== null;
    }

    public getPendingJob(): SpoofJob | null {
        if (!this.activeJob) return null;
        return {
            ...this.activeJob,
            games: [...this.activeJob.games],
            options: { ...this.activeJob.options }
        };
    }

    public setFingerprint(fp: string) {
        this.stats.fingerprint = fp.trim();
        this.saveStats();
    }

    public clearHistory() {
        this.stats.totalGamesClaimed = 0;
        this.stats.totalHoursClaimed = 0;
        this.stats.totalStreamHoursClaimed = 0;
        this.stats.usedGames = [];
        this.saveStats();
    }

    public getIsRunning(): boolean {
        return this.isRunning;
    }

    public async loadGames(forceReload = false): Promise<Game[]> {
        if (this.cachedGames.length > 0 && !forceReload) {
            return this.cachedGames;
        }

        try {
            if (!forceReload) {
                const storedGames = await DataStore.get("badge_spoofer_cached_games");
                if (Array.isArray(storedGames) && storedGames.length > 0) {
                    this.cachedGames = storedGames;
                    return this.cachedGames;
                }
            }

            const response = await fetch(GAMES_CDN_URL);
            if (!response.ok) throw new Error(`HTTP ${response.status} loading games CDN`);

            const data = await response.json();
            const games: Game[] = [];
            const seen = new Set<string>();

            for (const entry of data) {
                const gid = String(entry.id || "");
                if (!/^\d+$/.test(gid) || seen.has(gid)) continue;

                const winExe = entry.executables?.find((e: any) => e.os === "win32" && e.name)?.name || "game.exe";
                seen.add(gid);
                games.push({
                    id: gid,
                    name: entry.name || `Game ${gid}`,
                    exe: winExe
                });
            }

            this.cachedGames = games;
            await DataStore.set("badge_spoofer_cached_games", games);
            return games;
        } catch (e) {
            logger.error("Failed to load games database:", e);
            return this.cachedGames;
        }
    }

    public async fetchServerProgress(): Promise<ServerProgress> {
        const res = await RestAPI.get({ url: "/users/@me/badges" });
        const badges = Array.isArray(res?.body?.badges) ? res.body.badges as Array<Record<string, any>> : [];
        const byId = new Map(badges.map(b => [b.badge_id, b]));

        const gameTime = byId.get(20);
        const gameVariety = byId.get(21);
        const streaming = byId.get(19);

        return {
            games: gameVariety?.progress?.[0]?.current ?? 0,
            hours: gameTime?.progress?.[0]?.current ?? 0,
            streamHours: streaming?.progress?.[0]?.current ?? 0,
            gameVarietyLabel: gameVariety?.info_label ?? null,
            gameTimeLabel: gameTime?.info_label ?? null,
            streamingLabel: streaming?.info_label ?? null,
            fetchedAt: Date.now()
        };
    }

    private selectGames(allGames: Game[], count: number): Game[] {
        const pool = allGames.map(g => g.id);
        const usedSet = new Set(this.stats.usedGames);
        const unseen = pool.filter(id => !usedSet.has(id));
        const seen = pool.filter(id => usedSet.has(id));

        // Rotate through the pool so runs keep hitting different games, but
        // randomize the start so repeated small runs spread across the list.
        const ordered = [...unseen, ...seen];
        const offset = Math.floor(Math.random() * Math.max(1, ordered.length));
        const rotated = [...ordered.slice(offset), ...ordered.slice(0, offset)];

        const selectedIds = rotated.slice(0, count);
        const idMap = new Map(allGames.map(g => [g.id, g]));
        return selectedIds.map(id => idMap.get(id)!).filter(Boolean);
    }

    private getAuthToken(): string | undefined {
        try {
            const storeToken = (AuthenticationStore as { getToken?: () => string | null })?.getToken?.();
            if (typeof storeToken === "string" && storeToken.length > 0) return storeToken;
        } catch { /* ignore */ }
        try {
            const modToken = TokenModule?.getToken?.();
            if (typeof modToken === "string" && modToken.length > 0) return modToken;
        } catch { /* ignore */ }
        return undefined;
    }

    private getSuperPropertiesHeader(): string | undefined {
        try {
            const encoded = SuperPropsModule?.getSuperPropertiesBase64?.();
            if (typeof encoded === "string" && encoded.length > 0) return encoded;
        } catch { /* ignore */ }
        return undefined;
    }

    private async getAnalyticsToken(force = false): Promise<string> {
        try {
            const storeToken = (AuthenticationStore as { getAnalyticsToken?: () => string | null })?.getAnalyticsToken?.();
            if (!force && typeof storeToken === "string" && storeToken.length > 0) {
                this.analyticsToken = storeToken;
                this.analyticsTokenFetchedAt = Date.now();
                return storeToken;
            }
        } catch { /* ignore */ }

        const MAX_AGE = 12 * 3600_000;
        if (!force && this.analyticsToken && Date.now() - this.analyticsTokenFetchedAt < MAX_AGE) {
            return this.analyticsToken;
        }

        try {
            const res = await Promise.race([
                RestAPI.get({ url: ME_ANALYTICS_URL }),
                sleep(5000, this.abortController?.signal).then(() => null)
            ]);
            const token = res?.body?.analytics_token;
            if (typeof token === "string" && token.length > 0) {
                this.analyticsToken = token;
                this.analyticsTokenFetchedAt = Date.now();
                return token;
            }
        } catch (e) {
            logger.warn("Failed to fetch analytics_token:", e);
        }

        return this.analyticsToken;
    }

    private async postScienceBatch(
        events: ScienceEvent[],
        analyticsToken: string,
        onAccepted?: (events: ScienceEvent[]) => Promise<void>
    ): Promise<number> {
        if (events.length === 0) return 204;

        const authToken = this.getAuthToken();
        const superProps = this.getSuperPropertiesHeader();
        const postScience = typeof VencordNative !== "undefined" ? VencordNative?.privacy?.postScienceEvents : undefined;
        let lastStatus = 204;

        for (let offset = 0; offset < events.length;) {
            if (this.abortController?.signal.aborted || this.cancelRequested) return 0;

            let end = Math.min(offset + MAX_EVENTS_PER_BATCH, events.length);
            if (end < events.length) {
                for (let i = end - 1; i >= offset; i--) {
                    if (events[i].properties.final_heartbeat === true) {
                        end = i + 1;
                        break;
                    }
                }
            }
            const acceptedEvents = events.slice(offset, end);
            const flushTime = Date.now();
            const slice = acceptedEvents.map(ev => ({
                type: ev.type,
                properties: {
                    ...ev.properties,
                    client_send_timestamp: flushTime
                }
            }));
            const payload = analyticsToken ? { token: analyticsToken, events: slice } : { events: slice };

            if (typeof postScience === "function") {
                try {
                    const res = await postScience(payload, authToken, undefined, superProps);
                    let status = typeof res?.status === "number" ? res.status : 0;
                    if (status <= 0 && typeof res?.body === "string" && res.body) {
                        try {
                            const inner = JSON.parse(res.body);
                            if (typeof inner?.status === "number") status = inner.status;
                        } catch { /* non-JSON body */ }
                    }
                    if (status <= 0 && res?.error) {
                        logger.warn("Native science post failed:", res.error);
                    }
                    if (status > 0 && (status < 200 || status >= 300)) return status;
                    if (status >= 200 && status < 300) {
                        await onAccepted?.(acceptedEvents);
                        lastStatus = status;
                        offset = end;
                        continue;
                    }
                    logger.warn("Native science post unavailable, using web fallback.");
                } catch (err) {
                    logger.warn("Native postScienceEvents threw, using web fallback:", err);
                }
            }

            try {
                const headers: Record<string, string> = {
                    "content-type": "application/json",
                    "x-badge-spoofer": "1"
                };
                if (authToken) headers.authorization = authToken;
                if (superProps) headers["x-super-properties"] = superProps;

                const res = await fetch(SCIENCE_FALLBACK_URL, {
                    method: "POST",
                    headers,
                    body: JSON.stringify(payload),
                    signal: this.abortController?.signal
                });
                if (res.status < 200 || res.status >= 300) return res.status;
                await onAccepted?.(acceptedEvents);
                lastStatus = res.status;
                offset = end;
            } catch (err) {
                if (!this.abortController?.signal.aborted) {
                    logger.error("Science fallback request failed:", err);
                }
                return 0;
            }
        }

        return lastStatus;
    }

    private buildLaunchProperties(game: Game, fingerprint?: string): Record<string, unknown> {
        const props: Record<string, unknown> = {
            game: game.name,
            game_id: game.id,
            verified: true,
            elevated: false,
            is_launcher: false,
            game_platform: "desktop",
            detection_method: "verified_game",
            distributor: null,
            distributor_game_id: null,
            is_overlay_enabled: false,
            is_overlay_game_enabled: true,
            is_overlay_game_source: "OOP_DEFAULT_DATABASE",
            fullscreen_type: "UNKNOWN",
            hardware_display_count: 1,
            overlay_method: "Disabled",
            activity_status_enabled: true,
            activity_status_shared_guilds: [],
            current_user_status: "online",
            game_detection_enabled: true,
            executable_path: game.exe,
            voice_channel_id: null,
            voice_channel_type: null,
            voice_channel_bitrate: null,
            voice_channel_guild_id: null,
            hidden_by_distributor: false,
            game_metadata: null
        };

        if (fingerprint) {
            props.executable_fingerprint = fingerprint;
        }

        return props;
    }

    private buildHeartbeatProperties(
        game: Game,
        gameSessionId: string,
        durationMs: number,
        initial: boolean,
        final: boolean,
        timestamp?: number
    ): Record<string, unknown> {
        const props: Record<string, unknown> = {
            game_id: game.id,
            game_name: game.name,
            game_metadata: null,
            game_executable: game.exe,
            game_detection_enabled: true,
            game_distributor: null,
            game_distributor_game_id: null,
            initial_heartbeat: initial,
            final_heartbeat: final,
            game_session_id: gameSessionId,
            duration_tracked_ms: Math.max(0, Math.round(durationMs)),
            rtc_connection_id: null,
            media_session_id: null,
            discord_window_state: windowState()
        };
        if (timestamp != null) {
            props.client_track_timestamp = timestamp;
        }
        return props;
    }

    private buildGameSessionEvents(
        game: Game,
        claimMs: number,
        heartbeatSessionId: string,
        launchSignature: string,
        nextSeq: () => number,
        fingerprint?: string
    ): ScienceEvent[] {
        const beatCount = Math.min(MAX_BEATS_PER_SESSION, Math.max(1, Math.ceil(claimMs / BEAT_MS)));
        const beatLength = claimMs / beatCount;
        const start = Math.round(Date.now() - claimMs);
        const appState = windowState();
        const events: ScienceEvent[] = [];

        const envelope = (ts: number) => ({
            client_track_timestamp: ts,
            client_heartbeat_session_id: heartbeatSessionId,
            event_sequence_number: nextSeq(),
            launch_signature: launchSignature,
            client_app_state: appState
        });

        events.push({
            type: "launch_game",
            properties: {
                ...this.buildLaunchProperties(game, fingerprint),
                ...envelope(start)
            }
        });

        const gameSessionId = crypto.randomUUID();
        events.push({
            type: "running_game_heartbeat",
            properties: {
                ...this.buildHeartbeatProperties(game, gameSessionId, 0, true, false, start),
                ...envelope(start)
            }
        });

        for (let i = 1; i <= beatCount; i++) {
            const ts = Math.round(start + i * beatLength);
            events.push({
                type: "running_game_heartbeat",
                properties: {
                    ...this.buildHeartbeatProperties(game, gameSessionId, beatLength, false, i === beatCount, ts),
                    ...envelope(ts)
                }
            });
        }

        return events;
    }

    public async startSpoofing(options: SpoofOptions): Promise<void> {
        if (this.isRunning) {
            options.onLog?.({
                id: Math.random().toString(36).substring(2, 9),
                timestamp: Date.now(),
                type: "warn",
                message: "Spoofer is already running."
            });
            return;
        }

        if (this.resumeTimeout) {
            clearTimeout(this.resumeTimeout);
            this.resumeTimeout = null;
        }

        const log = (type: "info" | "success" | "warn" | "error", message: string) => {
            options.onLog?.({
                id: Math.random().toString(36).substring(2, 9),
                timestamp: Date.now(),
                type,
                message
            });
        };

        log("info", "Initializing Badge Spoofer...");

        const allGames = await this.loadGames();
        if (allGames.length === 0) {
            log("error", "Could not load games database from Discord CDN. Check network connection.");
            return;
        }

        log("info", `Loaded ${allGames.length} detectable games from Discord database.`);

        const targetCount = Math.min(Math.max(1, options.count || 25), allGames.length);
        const hours = Math.min(Math.max(0, options.hours || 0), MAX_BACKFILL_HOURS);
        const streamHours = Math.max(0, options.streamHours || 0);
        const batchSize = Math.max(1, Math.min(options.batchSize || 3, 10));
        const batchDelay = Math.max(15_000, options.batchDelay || 90_000);
        const fingerprint = options.fingerprint || this.stats.fingerprint || undefined;
        const selectedGames = this.selectGames(allGames, targetCount);

        const job: SpoofJob = {
            version: 1,
            id: crypto.randomUUID(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
            games: selectedGames,
            nextIndex: 0,
            options: { hours, streamHours, batchSize, batchDelay, fingerprint }
        };

        this.abortController = new AbortController();
        this.isRunning = true;
        this.cancelRequested = false;
        this.activeJob = job;
        await this.saveJob(job);

        if (streamHours > 0) {
            // Fire and forget: the run keeps farming playtime while the stream
            // stays up. Real Go Live is the only thing Discord credits for the
            // Streaming badge, so we run one for real.
            void this.startAutoStream(Math.min(streamHours, MAX_BACKFILL_HOURS), log);
        }

        log("info", `Targeting ${targetCount} games: up to ${hours}h claimed play per game, ${batchSize} games per wave.`);

        this.runPromise = this.runJob(job, log, options.onProgress);
        try {
            await this.runPromise;
        } finally {
            this.runPromise = null;
        }
    }

    public scheduleResume(delayMs = 5000) {
        if (!this.activeJob || this.isRunning || this.resumeTimeout) return;

        this.resumeTimeout = setTimeout(() => {
            this.resumeTimeout = null;
            void this.resumePendingJob();
        }, delayMs);
    }

    public async resumePendingJob(
        onLog?: SpoofOptions["onLog"],
        onProgress?: SpoofOptions["onProgress"]
    ): Promise<boolean> {
        if (this.resumeTimeout) {
            clearTimeout(this.resumeTimeout);
            this.resumeTimeout = null;
        }
        if (this.isRunning || !this.activeJob) return false;

        const job = this.activeJob;
        if (job.nextIndex >= job.games.length) {
            await this.clearJob();
            return false;
        }

        const log = (type: "info" | "success" | "warn" | "error", message: string) => {
            onLog?.({
                id: Math.random().toString(36).substring(2, 9),
                timestamp: Date.now(),
                type,
                message
            });
        };

        this.abortController = new AbortController();
        this.isRunning = true;
        this.cancelRequested = false;
        this.runPromise = this.runJob(job, log, onProgress);
        try {
            await this.runPromise;
        } finally {
            this.runPromise = null;
        }
        return true;
    }

    private async runJob(
        job: SpoofJob,
        log: (type: "info" | "success" | "warn" | "error", message: string) => void,
        onProgress?: SpoofOptions["onProgress"]
    ) {
        const { hours, batchSize, batchDelay, fingerprint } = job.options;
        const selectedGames = job.games;
        const targetCount = selectedGames.length;
        const totalBatches = Math.ceil(targetCount / batchSize);
        // Clamp here too: jobs saved by older versions can carry huge claims.
        const claimMs = Math.floor(Math.min(Math.max(0, hours), MAX_BACKFILL_HOURS) * 3600 * 1000);
        const signal = this.abortController?.signal;

        log("info", `Starting spoofing run: ${targetCount} games in ${totalBatches} waves.`);

        let analyticsToken = await this.getAnalyticsToken();
        let superObj: Record<string, unknown> | undefined;
        try {
            superObj = SuperPropsModule?.getSuperProperties?.();
        } catch { /* ignore */ }
        const heartbeatSessionId = typeof superObj?.client_heartbeat_session_id === "string"
            ? superObj.client_heartbeat_session_id
            : crypto.randomUUID();
        const launchSignature = typeof superObj?.launch_signature === "string"
            ? superObj.launch_signature
            : crypto.randomUUID();
        let seq = 0;
        const nextSeq = () => ++seq;

        let index = job.nextIndex;
        let rateLimitRetries = 0;
        let authRetried = false;

        try {
            while (index < targetCount) {
                if (signal?.aborted || this.cancelRequested) {
                    log("warn", "Spoofing cancelled by user.");
                    break;
                }

                const batchIndex = Math.floor(index / batchSize) + 1;
                const chunk = selectedGames.slice(index, index + batchSize);
                const events: ScienceEvent[] = [];

                for (const game of chunk) {
                    events.push(...this.buildGameSessionEvents(
                        game,
                        claimMs,
                        heartbeatSessionId,
                        launchSignature,
                        nextSeq,
                        fingerprint
                    ));
                }

                let acceptedInChunk = 0;
                const creditAccepted = async (accepted: ScienceEvent[]) => {
                    let count = 0;
                    for (const event of accepted) {
                        if (event.type !== "running_game_heartbeat" || event.properties.final_heartbeat !== true) continue;
                        const game = chunk[acceptedInChunk + count];
                        if (!game || event.properties.game_id !== game.id) break;
                        count++;
                    }
                    if (count === 0) return;

                    const acceptedGames = chunk.slice(acceptedInChunk, acceptedInChunk + count);
                    acceptedInChunk += count;
                    this.stats.totalGamesClaimed += count;
                    this.stats.totalHoursClaimed += count * (claimMs / 3600_000);
                    this.stats.usedGames = [...this.stats.usedGames, ...acceptedGames.map(g => g.id)].slice(-this.cachedGames.length);
                    index += count;
                    job.nextIndex = index;
                    job.updatedAt = Date.now();
                    await Promise.all([this.saveStats(), this.saveJob(job)]);
                };

                const status = await this.postScienceBatch(events, analyticsToken, creditAccepted);
                if (signal?.aborted || this.cancelRequested) {
                    log("warn", "Spoofing cancelled by user.");
                    break;
                }

                if (status >= 200 && status < 300) {
                    rateLimitRetries = 0;
                    authRetried = false;

                    log("success", `Wave ${batchIndex}/${totalBatches} accepted [${status}] (${index}/${targetCount} games, up to ${hours}h claimed each).`);

                    onProgress?.({
                        total: targetCount,
                        sent: index,
                        hours,
                        streamHours: job.options.streamHours,
                        currentBatch: batchIndex,
                        totalBatches,
                        isRunning: true,
                        status: `Sent ${index}/${targetCount} games`
                    });

                    if (index < targetCount) {
                        const jitter = 0.8 + Math.random() * 0.4;
                        await sleep(batchDelay * jitter, signal);
                    }
                    continue;
                }

                if ((status === 401 || status === 403) && !authRetried) {
                    authRetried = true;
                    analyticsToken = await this.getAnalyticsToken(true);
                    continue;
                }

                if (status === 429 || status === 502 || status === 503 || status === 504) {
                    rateLimitRetries++;
                    if (rateLimitRetries <= 5) {
                        log("warn", `Wave ${batchIndex} returned [${status}]. Retrying (${rateLimitRetries}/5)...`);
                        await sleep(2500 * rateLimitRetries, signal);
                        continue;
                    }
                }

                log("error", `Wave ${batchIndex}/${totalBatches} failed with status [${status}]. Pausing run without crediting failed games.`);
                break;
            }
        } catch (e) {
            logger.error("Badge spoofer run failed:", e);
            log("error", `Run paused: ${e instanceof Error ? e.message : String(e)}. It will resume on next start.`);
        } finally {
            this.isRunning = false;

            const completed = job.nextIndex >= targetCount;
            if (completed || this.cancelRequested) {
                await this.clearJob();
            } else {
                job.updatedAt = Date.now();
                await this.saveJob(job);
            }

            onProgress?.({
                total: targetCount,
                sent: job.nextIndex,
                hours,
                streamHours: job.options.streamHours,
                currentBatch: Math.ceil(job.nextIndex / batchSize),
                totalBatches,
                isRunning: false,
                status: completed
                    ? `Completed: ${job.nextIndex} games claimed.`
                    : this.cancelRequested
                        ? `Cancelled at ${job.nextIndex}/${targetCount}.`
                        : `Paused at ${job.nextIndex}/${targetCount}. Resumes on next start.`
            });

            if (completed) {
                log("success", `Finished: ${job.nextIndex} games claimed. Discord updates badge progress on its backend within a few hours.`);
            } else if (!this.cancelRequested) {
                log("warn", `Paused at ${job.nextIndex}/${targetCount} games. It will resume automatically on the next Discord start.`);
            }
        }
    }

    public async cancelSpoofing() {
        this.cancelRequested = true;
        if (this.resumeTimeout) {
            clearTimeout(this.resumeTimeout);
            this.resumeTimeout = null;
        }
        this.abortController?.abort();
        if (this.runPromise) await this.runPromise;
        this.isRunning = false;
        this.stopAutoStream("Spoofing stopped.");
    }

    public stopSpoofing() {
        if (this.resumeTimeout) {
            clearTimeout(this.resumeTimeout);
            this.resumeTimeout = null;
        }
        if (this.streamTimer) {
            clearInterval(this.streamTimer);
            this.streamTimer = null;
        }
        this.abortController?.abort();
        this.stopAutoStream("Plugin stopped.");
    }

    private pickStreamChannel(): string | null {
        const inVoice = SelectedChannelStore.getVoiceChannelId();
        if (inVoice) return inVoice;

        const userId = UserStore.getCurrentUser()?.id;
        const guilds = Object.values(GuildStore.getGuilds())
            .filter(g => g.ownerId === userId);

        for (const guild of guilds) {
            for (const channelId of GuildChannelStore.getVocalChannelIds(guild.id) ?? []) {
                const channel = ChannelStore.getChannel(channelId);
                if (!channel || channel.isGuildStageVoice?.()) continue;
                if (guild.afkChannelId === channelId) continue;
                if (!PermissionStore.can(PermissionsBits.CONNECT, channel)) continue;
                if (!PermissionStore.can(PermissionsBits.STREAM, channel)) continue;
                // Prefer empty channels: the screen capture is a real stream,
                // so nobody should be watching it.
                if (Object.keys(VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {}).length > 0) continue;
                return channelId;
            }
        }

        return null;
    }

    private async startAutoStream(targetHours: number, log: (type: "info" | "success" | "warn" | "error", message: string) => void) {
        if (this.autoStreamChannelId) return;

        const channelId = this.pickStreamChannel();
        if (!channelId) {
            log("error", "Auto Stream found no usable voice channel. Join one yourself or create a server you own with a voice channel, then run it again.");
            return;
        }

        const signal = this.abortController?.signal;
        const wasInVoice = SelectedChannelStore.getVoiceChannelId() === channelId;
        const channel = ChannelStore.getChannel(channelId);
        ChannelActions.selectVoiceChannel(channelId);
        for (let i = 0; i < 40 && !RTCConnectionStore.getMediaSessionId(); i++) {
            if (signal?.aborted || this.cancelRequested) {
                if (!wasInVoice) ChannelActions.selectVoiceChannel(null);
                return;
            }
            await sleep(250, signal);
        }
        if (signal?.aborted || this.cancelRequested) {
            if (!wasInVoice) ChannelActions.selectVoiceChannel(null);
            return;
        }
        if (!RTCConnectionStore.getMediaSessionId()) {
            log("error", `Could not connect to voice channel ${channelId}. Auto Stream cancelled.`);
            if (!wasInVoice) ChannelActions.selectVoiceChannel(null);
            return;
        }

        FluxDispatcher.dispatch({
            type: "STREAM_UPDATE_SETTINGS",
            preset: 3,
            resolution: 1080,
            frameRate: 30,
            soundshareEnabled: true
        });

        let sourceId: string | null = null;
        try {
            sourceId = await MediaEngineModule.getMediaEngine().getDesktopSource({ width: 1920, height: 1080 }, true);
        } catch (e) {
            logger.error("getDesktopSource failed:", e);
        }
        if (signal?.aborted || this.cancelRequested) {
            if (!wasInVoice) ChannelActions.selectVoiceChannel(null);
            return;
        }
        if (!sourceId) {
            log("error", "Could not capture a desktop source for Go Live. Auto Stream cancelled.");
            if (!wasInVoice) ChannelActions.selectVoiceChannel(null);
            return;
        }

        this.autoStreamChannelId = channelId;
        FluxDispatcher.dispatch({
            type: "STREAM_START",
            streamType: "guild",
            guildId: channel?.guild_id ?? null,
            channelId,
            appContext: "APP",
            pid: null,
            sourceId,
            sourceName: null,
            analyticsLocations: []
        });

        for (let i = 0; i < 40 && !StreamerMeta.getStreamerActiveStreamMetadata(); i++) {
            if (signal?.aborted || this.cancelRequested) {
                this.stopAutoStream("Auto Stream cancelled.");
                return;
            }
            await sleep(250, signal);
        }

        if (signal?.aborted || this.cancelRequested) {
            this.stopAutoStream("Auto Stream cancelled.");
            return;
        }

        if (!StreamerMeta.getStreamerActiveStreamMetadata()) {
            log("error", "Go Live did not start. Auto Stream cancelled.");
            this.stopAutoStream("Auto Stream cancelled.");
            return;
        }

        this.autoStreamChannelId = channelId;
        this.autoStreamTargetHours = targetHours;
        this.autoStreamStartHours = this.stats.totalStreamHoursClaimed;
        log("success", `Auto Stream is live in ${channel?.name ?? channelId}. Streaming badge hours accrue in real time; it stops automatically after ${targetHours}h.`);
    }

    public stopAutoStream(reason: string) {
        if (!this.autoStreamChannelId) return;

        if (SelectedChannelStore.getVoiceChannelId() === this.autoStreamChannelId) {
            ChannelActions.selectVoiceChannel(null);
        }
        this.autoStreamChannelId = null;
        this.autoStreamTargetHours = 0;
        logger.info(`Auto Stream stopped: ${reason}`);
    }

    private startStreamAccounting() {
        if (this.streamTimer) return;
        this.streamTimer = setInterval(() => {
            try {
                if (StreamerMeta.getStreamerActiveStreamMetadata()) {
                    this.stats.totalStreamHoursClaimed += 1 / 60;
                    if (Math.round(this.stats.totalStreamHoursClaimed * 60) % 5 === 0) {
                        this.saveStats();
                    }
                }
                if (
                    this.autoStreamChannelId &&
                    this.autoStreamTargetHours > 0 &&
                    this.stats.totalStreamHoursClaimed - this.autoStreamStartHours >= this.autoStreamTargetHours
                ) {
                    this.stopAutoStream(`Reached ${this.autoStreamTargetHours}h target.`);
                }
            } catch { /* store not ready yet */ }
        }, 60_000);
    }
}

export const badgeSpooferEngine = BadgeSpooferEngine.getInstance();
