/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { findByPropsLazy } from "@webpack";
import {
    ChannelActions, ChannelStore, FluxDispatcher, GuildChannelStore, GuildStore,
    PermissionsBits, PermissionStore, RestAPI, RTCConnectionStore, SelectedChannelStore,
    UserStore, VoiceStateStore
} from "@webpack/common";

import type { Game, ServerProgress, SpooferStats, SpoofJob, SpoofOptions } from "./types";

const logger = new Logger("BadgeSpooferEngine", "#ff73fa");

const GAMES_CDN_URL = "https://cdn.discordapp.com/detectables/games.json";
const JOB_KEY = "badge_spoofer_job";

// Discord's desktop client heartbeats every 5 minutes, each beat reporting the
// wall-clock time since the previous one. The server rejects beats claiming
// wildly more than that, so every session is replayed as a chain of beats
// whose duration matches the spacing between them, and the whole session stays
// inside the ~24h window the backend tolerates.
const MAX_BACKFILL_HOURS = 24;
const BEAT_MS = 5 * 60 * 1000;
const MAX_BEATS_PER_SESSION = Math.ceil((MAX_BACKFILL_HOURS * 60 * 60 * 1000) / BEAT_MS); // 288 beats = 5 min cadence across 24h
const SCIENCE_CHUNK_SIZE = 50;
const ANALYTICS_TOKEN_TTL_MS = 15 * 60 * 1000;

interface AnalyticsTrackingStoreModule {
    submitEventsImmediately?: (events: ScienceEvent[], trackingUrl?: string) => Promise<unknown>;
    requestDrain?: () => void;
}

interface StreamerMetaStore {
    getStreamerActiveStreamMetadata: () => unknown;
}

interface MediaEngineModule {
    getMediaEngine: () => {
        getDesktopSource?: (size: { width: number; height: number }, primary: boolean) => Promise<string | null>;
        getDesktopSources?: (types: string[], size?: { width: number; height: number }) => Promise<Array<{ id: string }>>;
    };
}

interface AuthStoreModule {
    getToken?: () => string | null;
}

interface SuperPropsModule {
    getSuperPropertiesBase64?: () => string | null;
}

interface ScienceEvent {
    type: string;
    properties: Record<string, unknown>;
}

const AnalyticsTrackingStore = findByPropsLazy("submitEventsImmediately", "requestDrain") as AnalyticsTrackingStoreModule;
const StreamerMeta = findByPropsLazy("getStreamerActiveStreamMetadata") as StreamerMetaStore;
const MediaEngineModule = findByPropsLazy("getMediaEngine") as MediaEngineModule;
const AuthStore = findByPropsLazy("getToken") as AuthStoreModule;
const SuperProps = findByPropsLazy("getSuperPropertiesBase64") as SuperPropsModule;

function isNoTrackBlockingAnalytics(): boolean {
    try {
        const submit = AnalyticsTrackingStore?.submitEventsImmediately;
        if (typeof submit !== "function") return false;
        const src = String(submit);
        // NoTrack's badge-allow mode injects `isBadgeEvent` into Discord's real
        // submit function so game/stream badge telemetry still passes through.
        if (src.includes("isBadgeEvent")) return false;
        return src.includes("Analytics tracking is disabled by NoTrack") || src.includes("NoTrack");
    } catch {
        return false;
    }
}

function canSubmitViaAnalytics(): boolean {
    try {
        if (isNoTrackBlockingAnalytics()) return false;
        const submit = AnalyticsTrackingStore?.submitEventsImmediately;
        return typeof submit === "function" && submit.length >= 1;
    } catch {
        return false;
    }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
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

function setGuardBypassState(active: boolean) {
    try {
        (globalThis as any).__TESTCORD_BADGE_SPOOFER_ACTIVE__ = active;
    } catch { /* ignore */ }
    try {
        void (globalThis as any).VencordNative?.privacy?.setBadgeSpooferBypass?.(active);
    } catch { /* ignore */ }
}

export class BadgeSpooferEngine {
    private static instance: BadgeSpooferEngine;

    private cachedGames: Game[] = [];
    private activeJob: SpoofJob | null = null;
    private abortController: AbortController | null = null;
    private isRunning = false;
    private cancelRequested = false;
    private resumeTimeout: ReturnType<typeof setTimeout> | null = null;
    private runPromise: Promise<void> | null = null;
    private streamTimer: ReturnType<typeof setInterval> | null = null;
    private generation = 0;
    private enabled = false;
    private streamController: AbortController | null = null;
    private autoStreamChannelId: string | null = null;
    private autoStreamTargetHours = 0;
    private autoStreamStartHours = 0;
    private analyticsToken = "";
    private analyticsTokenFetchedAt = 0;
    private heartbeatSessionId = "";
    private eventSequenceNumber = 0;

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

    private syncGuardBypass() {
        setGuardBypassState(this.isRunning || Boolean(this.autoStreamChannelId));
    }

    public async init() {
        const generation = ++this.generation;
        await this.loadStats();
        await this.loadJob();
        if (generation !== this.generation) return false;
        this.enabled = true;
        this.startStreamAccounting();
        return true;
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

    private async getAnalyticsToken(forceRefresh = false): Promise<string> {
        if (!forceRefresh && this.analyticsToken && Date.now() - this.analyticsTokenFetchedAt < ANALYTICS_TOKEN_TTL_MS) {
            return this.analyticsToken;
        }
        try {
            const res = await RestAPI.get({ url: "/users/@me?with_analytics_token=true" });
            const token = typeof res?.body?.analytics_token === "string" ? res.body.analytics_token : "";
            if (token) {
                this.analyticsToken = token;
                this.analyticsTokenFetchedAt = Date.now();
            }
            return token;
        } catch (e) {
            logger.error("Failed to fetch analytics token:", e);
            return this.analyticsToken;
        }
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
        this.stats.usedGames = [...this.stats.usedGames, ...selectedIds].slice(-pool.length);

        const idMap = new Map(allGames.map(g => [g.id, g]));
        return selectedIds.map(id => idMap.get(id)!).filter(Boolean);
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
        timestamp?: number,
        fingerprint?: string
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
        if (fingerprint) {
            props.executable_fingerprint = fingerprint;
        }
        if (timestamp != null) {
            props.client_track_timestamp = Math.round(timestamp);
        }
        return props;
    }

    private buildSessionEvents(game: Game, claimMs: number, fingerprint: string | undefined, endTime: number): ScienceEvent[] {
        const events: ScienceEvent[] = [];
        const start = endTime - claimMs;
        const gameSessionId = crypto.randomUUID();

        const launchProps = this.buildLaunchProperties(game, fingerprint);
        launchProps.client_track_timestamp = Math.round(start);
        events.push({ type: "launch_game", properties: launchProps });

        events.push({
            type: "running_game_heartbeat",
            properties: this.buildHeartbeatProperties(game, gameSessionId, 0, true, false, start, fingerprint)
        });

        if (claimMs <= 0) {
            events.push({
                type: "running_game_heartbeat",
                properties: this.buildHeartbeatProperties(game, gameSessionId, 0, false, true, endTime, fingerprint)
            });
            return events;
        }

        const beatCount = Math.min(MAX_BEATS_PER_SESSION, Math.max(1, Math.ceil(claimMs / BEAT_MS)));
        const beatLength = claimMs / beatCount;

        for (let i = 1; i <= beatCount; i++) {
            events.push({
                type: "running_game_heartbeat",
                properties: this.buildHeartbeatProperties(
                    game,
                    gameSessionId,
                    beatLength,
                    false,
                    i === beatCount,
                    start + i * beatLength,
                    fingerprint
                )
            });
        }

        return events;
    }

    private async sendEventsViaAnalytics(events: ScienceEvent[]): Promise<{ ok: boolean; sentCount: number }> {
        if (!canSubmitViaAnalytics()) return { ok: false, sentCount: 0 };

        if (!this.heartbeatSessionId) {
            this.heartbeatSessionId = crypto.randomUUID();
        }

        const submit = AnalyticsTrackingStore.submitEventsImmediately!;
        let sentCount = 0;

        for (let offset = 0; offset < events.length; offset += SCIENCE_CHUNK_SIZE) {
            if (this.abortController?.signal.aborted || this.cancelRequested) {
                return { ok: false, sentCount };
            }

            const slice = events.slice(offset, offset + SCIENCE_CHUNK_SIZE);
            const decorated = slice.map(ev => ({
                type: ev.type,
                properties: {
                    ...ev.properties,
                    client_heartbeat_session_id: this.heartbeatSessionId,
                    event_sequence_number: ++this.eventSequenceNumber
                }
            }));

            try {
                const res = await submit(decorated) as { ok?: boolean; status?: number } | undefined;
                if (res && typeof res === "object") {
                    if (res.ok === false || (typeof res.status === "number" && (res.status < 200 || res.status >= 300))) {
                        logger.error(`AnalyticsTrackingStore.submitEventsImmediately returned HTTP ${res.status ?? "error"}`);
                        return { ok: false, sentCount };
                    }
                }
                sentCount += slice.length;
            } catch (e) {
                logger.error("AnalyticsTrackingStore.submitEventsImmediately failed:", e);
                return { ok: false, sentCount };
            }
        }

        return { ok: true, sentCount };
    }

    private async sendEventsDirect(
        events: ScienceEvent[],
        log: (type: "info" | "success" | "warn" | "error", message: string) => void
    ): Promise<boolean> {
        if (!this.heartbeatSessionId) {
            this.heartbeatSessionId = crypto.randomUUID();
        }

        let analyticsToken = await this.getAnalyticsToken();
        const authToken = AuthStore?.getToken?.() ?? undefined;
        const superProps = SuperProps?.getSuperPropertiesBase64?.() ?? undefined;
        const nativePost = (globalThis as any).VencordNative?.privacy?.postScienceEvents as
            | ((payload: any, token?: string, cookie?: string, superProps?: string) => Promise<{ status: number; body?: any; error?: string }>)
            | undefined;

        for (let offset = 0; offset < events.length; offset += SCIENCE_CHUNK_SIZE) {
            if (this.abortController?.signal.aborted || this.cancelRequested) return false;

            const slice = events.slice(offset, offset + SCIENCE_CHUNK_SIZE);
            const sendTimestamp = Date.now();
            const decorated = slice.map(ev => ({
                type: ev.type,
                properties: {
                    ...ev.properties,
                    client_heartbeat_session_id: this.heartbeatSessionId,
                    event_sequence_number: ++this.eventSequenceNumber,
                    client_send_timestamp: sendTimestamp
                }
            }));

            let authRetried = false;
            let delivered = false;

            for (let attempt = 0; attempt < 4; attempt++) {
                if (this.abortController?.signal.aborted || this.cancelRequested) return false;

                const payload: Record<string, unknown> = { events: decorated };
                if (analyticsToken) payload.token = analyticsToken;

                let status = 0;
                if (typeof nativePost === "function") {
                    const res = await nativePost(payload, authToken, undefined, superProps);
                    status = res?.status ?? 0;
                    if (status === 0 && res?.error) {
                        logger.error("Direct science POST error:", res.error);
                    }
                } else {
                    try {
                        const res = await RestAPI.post({ url: "/science", body: payload });
                        status = res?.status ?? 204;
                    } catch (err: any) {
                        status = err?.status ?? 0;
                    }
                }

                if (status >= 200 && status < 300) {
                    delivered = true;
                    break;
                }

                if ((status === 401 || status === 403) && !authRetried) {
                    authRetried = true;
                    analyticsToken = await this.getAnalyticsToken(true);
                    continue;
                }

                if (status === 429 || (status >= 500 && status < 600)) {
                    log("warn", `Discord /science returned HTTP ${status}; retrying (${attempt + 1}/3)...`);
                    await sleepAbortable(2500 * (attempt + 1), this.abortController?.signal);
                    continue;
                }

                log("error", `Discord /science rejected batch with HTTP ${status || "network error"}.`);
                return false;
            }

            if (!delivered) return false;
        }

        return true;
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

        if (!this.enabled) {
            const initialized = await this.init();
            if (!initialized) return;
        }
        const { generation } = this;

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
        if (!this.enabled || generation !== this.generation || this.isRunning) return;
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

        if (streamHours > 0) {
            // Fire and forget: the run keeps farming games while the stream
            // stays up. Real Go Live is the only thing Discord credits for the
            // Streaming badge, so we run one for real.
            void this.startAutoStream(Math.min(streamHours, MAX_BACKFILL_HOURS), log).catch(error => {
                logger.error("Auto Stream failed:", error);
                this.stopAutoStream("Could not start streaming.");
            });
        }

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
        this.syncGuardBypass();
        await this.saveJob(job);

        log("info", `Targeting ${targetCount} games: up to ${hours}h claimed play per game, ${batchSize} games per wave.`);

        this.runPromise = this.runJob(job, log, options.onProgress);
        try {
            await this.runPromise;
        } finally {
            this.runPromise = null;
        }
    }

    public scheduleResume(delayMs = 5000) {
        if (!this.enabled || !this.activeJob || this.isRunning || this.resumeTimeout) return;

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
        if (!this.enabled || this.isRunning || !this.activeJob) return false;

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
        this.syncGuardBypass();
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

        this.syncGuardBypass();
        log("info", `Starting spoofing run: ${targetCount} games in ${totalBatches} waves (privacy/security shields temporarily bypassed for badge telemetry).`);

        let useDirectDelivery = !canSubmitViaAnalytics();
        if (useDirectDelivery) {
            log("info", "Using direct privacy-bypassed /api/v9/science delivery (Discord Analytics pipeline is stubbed or unavailable).");
        }

        let index = job.nextIndex;

        try {
            while (index < targetCount) {
                if (this.abortController?.signal.aborted || this.cancelRequested) {
                    log("warn", "Spoofing cancelled by user.");
                    break;
                }

                const batchIndex = Math.floor(index / batchSize) + 1;
                const chunk = selectedGames.slice(index, index + batchSize);
                const now = Date.now();
                const waveEvents: ScienceEvent[] = [];

                for (let i = 0; i < chunk.length; i++) {
                    waveEvents.push(...this.buildSessionEvents(chunk[i], claimMs, fingerprint, now - i * 1500));
                }

                let ok = false;
                let remainingEvents = waveEvents;
                if (!useDirectDelivery) {
                    const analyticsResult = await this.sendEventsViaAnalytics(waveEvents);
                    ok = analyticsResult.ok;
                    if (!ok && !this.abortController?.signal.aborted && !this.cancelRequested) {
                        remainingEvents = waveEvents.slice(analyticsResult.sentCount);
                        log("warn", "Discord Analytics pipeline flush failed; switching to direct privacy-bypassed /api/v9/science delivery.");
                        useDirectDelivery = true;
                    }
                }

                if (useDirectDelivery && !ok && !this.abortController?.signal.aborted && !this.cancelRequested) {
                    ok = await this.sendEventsDirect(remainingEvents, log);
                }

                if (!ok) {
                    if (this.abortController?.signal.aborted || this.cancelRequested) {
                        log("warn", "Spoofing cancelled by user.");
                    } else {
                        log("error", `Wave ${batchIndex}/${totalBatches} failed: Discord did not accept the telemetry batch.`);
                    }
                    break;
                }

                this.stats.totalGamesClaimed += chunk.length;
                this.stats.totalHoursClaimed += (chunk.length * claimMs) / 3600_000;
                index += chunk.length;
                job.nextIndex = index;
                job.updatedAt = Date.now();
                await Promise.all([this.saveStats(), this.saveJob(job)]);

                log("success", `Wave ${batchIndex}/${totalBatches} accepted (${index}/${targetCount} games, ${waveEvents.length} events).`);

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
                    await sleepAbortable(batchDelay * jitter, this.abortController?.signal);
                }
            }
        } catch (e) {
            logger.error("Badge spoofer run failed:", e);
            log("error", `Run paused: ${e instanceof Error ? e.message : String(e)}. It will resume on next start.`);
        } finally {
            this.isRunning = false;
            this.syncGuardBypass();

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
                log("success", `Finished: ${job.nextIndex} games claimed. Discord updates badge progress on its backend within 24–48 hours.`);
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
        this.stopAutoStream("Spoofing stopped.");
        if (this.runPromise) await this.runPromise;
        await this.clearJob();
        this.isRunning = false;
        this.stopAutoStream("Spoofing stopped.");
        this.syncGuardBypass();
    }

    public stopSpoofing() {
        this.enabled = false;
        this.generation++;
        if (this.streamTimer) {
            clearInterval(this.streamTimer);
            this.streamTimer = null;
        }
        this.stopAutoStream("Plugin disabled.");
        if (this.resumeTimeout) {
            clearTimeout(this.resumeTimeout);
            this.resumeTimeout = null;
        }
        this.abortController?.abort();
        this.isRunning = false;
        this.syncGuardBypass();
    }

    private countOtherVoiceUsers(channelId: string, currentUserId?: string): number {
        const states = VoiceStateStore?.getVoiceStatesForChannel?.(channelId) ?? {};
        const userIds = Object.keys(states);
        if (!currentUserId) return userIds.length;
        return userIds.filter(id => id !== currentUserId).length;
    }

    private pickStreamChannel(): { channelId: string; hasOtherParticipants: boolean } | null {
        const userId = UserStore?.getCurrentUser?.()?.id;
        const inVoice = SelectedChannelStore?.getVoiceChannelId?.();
        if (inVoice) {
            return {
                channelId: inVoice,
                hasOtherParticipants: this.countOtherVoiceUsers(inVoice, userId) > 0
            };
        }

        const guilds = Object.values(GuildStore?.getGuilds?.() ?? {})
            .filter(g => g.ownerId === userId);

        let emptyFallback: string | null = null;

        for (const guild of guilds) {
            for (const channelId of GuildChannelStore?.getVocalChannelIds?.(guild.id) ?? []) {
                const channel = ChannelStore?.getChannel?.(channelId);
                if (!channel || channel.isGuildStageVoice?.()) continue;
                if (guild.afkChannelId === channelId) continue;
                if (!PermissionStore?.can?.(PermissionsBits.CONNECT, channel)) continue;
                if (!PermissionStore?.can?.(PermissionsBits.STREAM, channel)) continue;

                // Discord only credits Streaming badge hours when at least one
                // other participant is in the voice channel, so prefer an
                // occupied channel in a server you own (e.g. with an alt/friend)
                // and fall back to an empty one only if none is available.
                if (this.countOtherVoiceUsers(channelId, userId) > 0) {
                    return { channelId, hasOtherParticipants: true };
                }
                if (!emptyFallback) emptyFallback = channelId;
            }
        }

        return emptyFallback ? { channelId: emptyFallback, hasOtherParticipants: false } : null;
    }

    private async startAutoStream(targetHours: number, log: (type: "info" | "success" | "warn" | "error", message: string) => void) {
        if (!this.enabled || this.streamController || StreamerMeta.getStreamerActiveStreamMetadata()) return;

        const picked = this.pickStreamChannel();
        if (!picked) {
            log("error", "Auto Stream found no usable voice channel. Join one yourself (with at least one other user for Discord to credit Streaming hours) or create a server you own with a voice channel, then run it again.");
            return;
        }

        const { channelId, hasOtherParticipants } = picked;
        if (!hasOtherParticipants) {
            log("warn", "No other user is currently in the selected voice channel. Discord only credits Streaming badge hours when at least one other person (e.g. a friend or alt) is in the call.");
        }

        const channel = ChannelStore.getChannel(channelId);
        const controller = new AbortController();
        this.streamController = controller;
        this.autoStreamChannelId = channelId;
        this.syncGuardBypass();
        ChannelActions.selectVoiceChannel(channelId);
        for (let i = 0; i < 40 && !RTCConnectionStore.getMediaSessionId(); i++) {
            await sleepAbortable(250, controller.signal);
            if (controller.signal.aborted) return;
        }
        if (!RTCConnectionStore.getMediaSessionId()) {
            log("error", `Could not connect to voice channel ${channelId}. Auto Stream cancelled.`);
            this.stopAutoStream("Could not connect.");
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
            const mediaEngine = MediaEngineModule.getMediaEngine();
            if (typeof mediaEngine.getDesktopSource === "function") {
                sourceId = await mediaEngine.getDesktopSource({ width: 1920, height: 1080 }, true);
            } else if (typeof mediaEngine.getDesktopSources === "function") {
                const sources = await mediaEngine.getDesktopSources(["screen"], { width: 1920, height: 1080 });
                sourceId = sources?.[0]?.id ?? null;
            }
        } catch (e) {
            logger.error("getDesktopSource failed:", e);
        }
        if (controller.signal.aborted) return;
        if (!sourceId) {
            log("error", "Could not capture a desktop source for Go Live. Auto Stream cancelled.");
            this.stopAutoStream("Could not capture a source.");
            return;
        }

        const guildId = channel?.guild_id ?? null;
        FluxDispatcher.dispatch({
            type: "STREAM_START",
            streamType: guildId ? "guild" : "call",
            guildId,
            channelId,
            appContext: "APP",
            pid: null,
            sourceId,
            sourceName: null,
            analyticsLocations: []
        });

        for (let i = 0; i < 40 && !StreamerMeta.getStreamerActiveStreamMetadata(); i++) {
            await sleepAbortable(250, controller.signal);
            if (controller.signal.aborted) return;
        }

        if (!StreamerMeta.getStreamerActiveStreamMetadata()) {
            log("error", "Go Live did not start. Auto Stream cancelled.");
            this.stopAutoStream("Go Live did not start.");
            return;
        }

        this.autoStreamChannelId = channelId;
        this.autoStreamTargetHours = targetHours;
        this.autoStreamStartHours = this.stats.totalStreamHoursClaimed;
        this.syncGuardBypass();
        log("success", `Auto Stream is live in ${channel?.name ?? channelId}. Streaming badge hours accrue in real time; it stops automatically after ${targetHours}h.`);
    }

    public stopAutoStream(reason: string) {
        this.streamController?.abort();
        this.streamController = null;
        if (!this.autoStreamChannelId) {
            this.syncGuardBypass();
            return;
        }

        if (SelectedChannelStore.getVoiceChannelId() === this.autoStreamChannelId) {
            ChannelActions.selectVoiceChannel(null);
        }
        this.autoStreamChannelId = null;
        this.autoStreamTargetHours = 0;
        this.syncGuardBypass();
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
