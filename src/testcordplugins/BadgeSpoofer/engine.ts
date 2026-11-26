/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { findByPropsLazy } from "@webpack";
import {
    ChannelActions, ChannelStore, FluxDispatcher, GuildChannelStore, GuildStore,
    PermissionsBits, PermissionStore, RestAPI, RTCConnectionStore, SelectedChannelStore,
    UserStore, VoiceStateStore
} from "@webpack/common";

import type { BadgeProgress, Game, ServerProgress, SpoofJob, SpoofLog, SpoofOptions, SpoofProgress, SpooferStats } from "./types";

const logger = new Logger("BadgeSpooferEngine", "#ff73fa");

const GAMES_CDN_URL = "https://cdn.discordapp.com/detectables/games-v1.json";
const SCIENCE_FALLBACK_URL = "https://canary.discord.com/api/v9/science?source=badge_spoofer";
const STATS_KEY = "badge_spoofer_stats_v2";
const JOB_KEY = "badge_spoofer_job_v2";
const GAMES_CACHE_KEY = "badge_spoofer_cached_games";

// Discord's desktop client heartbeats every 5 minutes while a game runs, each
// beat crediting the wall-clock time since the previous one. Server badge
// processing discards bursts that claim more playtime than actually elapsed
// between the events, so sessions are replayed at the same real-time cadence
// instead of backfilled.
const BEAT_MS = 5 * 60 * 1000;
const MAX_SESSION_HOURS = 24;

// Playtime credit comes from the ActivityTrackingStore protocol: POST /activities
// every 30 minutes with the wall-clock seconds since the previous report, a
// token chained from each response, and closed=true on exit. A gap longer than
// the report interval plus its grace resets the reported duration to 0, just
// like the real client.
const ACTIVITY_REPORT_MS = 30 * 60 * 1000;
const ACTIVITY_GAP_MS = 35 * 60 * 1000;

// Mass mode: every cached game gets an open report, then a closed one after
// 30 real minutes. The server only credits playtime up to the wall clock
// between the two chained reports (per-report cap is 1800s), so concurrency
// across all games is the only way to credit many hours at once.
const MASS_KEY = "badge_spoofer_mass_v1";
const MASS_PHASE2_DELAY_MS = 31 * 60 * 1000;
const MASS_BATCH_SIZE = 25;
const MASS_BATCH_DELAY_MS = 1000;

interface ScienceEvent {
    type: string;
    properties: Record<string, unknown>;
}

interface AnalyticsModule {
    getSuperPropertiesBase64: () => string | null;
}

interface AuthenticationStore {
    getAnalyticsToken: () => string | null;
    getToken: () => string;
    getSessionId: () => string | null;
}

const AnalyticsModule = findByPropsLazy("getSuperPropertiesBase64") as AnalyticsModule;
const AuthenticationStore = findByPropsLazy("getAnalyticsToken", "getToken") as AuthenticationStore;

interface ActiveSession {
    game: Game;
    gameSessionId: string;
    startedAt: number;
    lastBeatAt: number;
    sessionHours: number;
    activityToken: string | null;
    lastActivityReportAt: number | null;
    reportedSeconds: number;
}

interface MassState {
    version: 1;
    phase: "open" | "close";
    index: number;
    tokens: Record<string, string>;
    openedAt: number | null;
    startedAt: number;
    creditedGames: number;
    creditedSeconds: number;
}

function windowState(): string {
    if (typeof document === "undefined") return "focused";
    if (document.hasFocus()) return "focused";
    return document.visibilityState === "visible" ? "visible" : "hidden";
}

export class BadgeSpooferEngine {
    private static instance: BadgeSpooferEngine;

    private cachedGames: Game[] = [];
    private run: SpoofJob | null = null;
    private sessions = new Map<string, ActiveSession>();
    private beatTimer: ReturnType<typeof setInterval> | null = null;
    private isRunning = false;
    private cancelRequested = false;
    private seq = 0;
    private heartbeatSessionId = crypto.randomUUID();
    private analyticsToken: string | null = null;
    private streamTimer: ReturnType<typeof setInterval> | null = null;
    private streamController: AbortController | null = null;
    private autoStreamChannelId: string | null = null;
    private autoStreamTargetHours = 0;
    private autoStreamStartHours = 0;
    private autoStreamContext: {
        channelId: string;
        guildId: string | null;
        rtcConnectionId: string | null;
        mediaSessionId: string | null;
        startedAt: number;
    } | null = null;
    private streamEventsSent = false;
    private massState: MassState | null = null;
    private starting = false;
    private massRunning = false;
    private massCancelRequested = false;
    private massOnProgress: ((p: { done: number; total: number; phase: string; creditedGames: number; creditedHours: number }) => void) | null = null;
    private massOnLog: ((log: SpoofLog) => void) | null = null;
    private onProgress: SpoofOptions["onProgress"] | null = null;
    private onLog: SpoofOptions["onLog"] | null = null;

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
        void this.loadGames();
        return true;
    }

    public async loadStats(): Promise<SpooferStats> {
        try {
            const saved = await DataStore.get(STATS_KEY);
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

    private async saveStats(): Promise<void> {
        try {
            await DataStore.set(STATS_KEY, this.stats);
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
                this.run = null;
                return;
            }

            const job = saved as SpoofJob;
            if (
                job.version !== 2 ||
                !Array.isArray(job.games) ||
                job.games.length === 0 ||
                typeof job.launched !== "number" ||
                typeof job.completed !== "number" ||
                typeof job.sessionHours !== "number" ||
                typeof job.concurrency !== "number" ||
                job.launched > job.games.length
            ) {
                await DataStore.del(JOB_KEY);
                this.run = null;
                return;
            }

            this.run = job;
        } catch (e) {
            logger.error("Failed to load saved spoofer job:", e);
            this.run = null;
        }
    }

    private async saveJob() {
        if (!this.run) return;
        this.run.updatedAt = Date.now();
        try {
            await DataStore.set(JOB_KEY, this.run);
        } catch (e) {
            logger.error("Failed to save spoofer job:", e);
        }
    }

    private async clearJob() {
        this.run = null;
        try {
            await DataStore.del(JOB_KEY);
        } catch (e) {
            logger.error("Failed to clear spoofer job:", e);
        }
    }

    public hasPendingJob(): boolean {
        return this.run !== null && !this.isRunning;
    }

    public getPendingJob(): SpoofJob | null {
        return this.run ? { ...this.run, games: [...this.run.games] } : null;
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

    public getActiveSessions(): number {
        return this.sessions.size;
    }

    public async loadGames(forceReload = false): Promise<Game[]> {
        if (this.cachedGames.length > 0 && !forceReload) {
            return this.cachedGames;
        }

        if (!forceReload) {
            try {
                const storedGames = await DataStore.get(GAMES_CACHE_KEY);
                if (Array.isArray(storedGames) && storedGames.length > 0) {
                    this.cachedGames = storedGames;
                    return this.cachedGames;
                }
            } catch (e) {
                logger.error("Failed to load games cache:", e);
            }
        }

        // The renderer CSP blocks plain fetch() to the CDN, but the client's
        // REST layer passes absolute URLs through fine.
        try {
            const res = await RestAPI.get({ url: GAMES_CDN_URL });
            const data = Array.isArray(res?.body) ? res.body : [];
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

            if (games.length > 0) {
                this.cachedGames = games;
                await DataStore.set(GAMES_CACHE_KEY, games);
            }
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

        const read = (id: number): BadgeProgress => {
            const badge = byId.get(id);
            const prog = badge?.progress?.[0];
            return {
                owned: badge?.owned === true,
                current: prog?.current ?? 0,
                threshold: typeof prog?.threshold === "number" ? prog.threshold : null,
                unit: typeof prog?.unit === "string" ? prog.unit : null,
                tier: typeof badge?.current_tier === "string" ? badge.current_tier : null,
                label: typeof badge?.info === "string" ? badge.info : null
            };
        };

        return {
            variety: read(21),
            time: read(20),
            streaming: read(19),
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

        const idMap = new Map(allGames.map(g => [g.id, g]));
        return rotated.slice(0, count).map(id => idMap.get(id)!).filter(Boolean);
    }

    private nextSeq(): number {
        return ++this.seq;
    }

    private getAnalyticsToken(): string | null {
        if (this.analyticsToken) return this.analyticsToken;
        try {
            this.analyticsToken = AuthenticationStore.getAnalyticsToken();
        } catch { /* store not ready */ }
        return this.analyticsToken;
    }

    private async refreshAnalyticsToken(): Promise<string | null> {
        this.analyticsToken = null;
        try {
            const res = await RestAPI.get({
                url: "/users/@me",
                query: { with_analytics_token: true }
            });
            const token = res?.body?.analytics_token;
            if (typeof token === "string" && token.length > 0) {
                this.analyticsToken = token;
                return token;
            }
        } catch (e) {
            logger.warn("Analytics token refresh failed:", e);
        }
        return this.getAnalyticsToken();
    }

    private superProps(): string | undefined {
        try {
            return AnalyticsModule.getSuperPropertiesBase64() ?? undefined;
        } catch {
            return undefined;
        }
    }

    private async sendScience(events: ScienceEvent[]): Promise<number> {
        // Events without the analytics token still get a 204 but the backend
        // cannot attribute them to the account, so never send without one.
        if (this.cancelRequested) return 0;
        const analyticsToken = this.getAnalyticsToken() || await this.refreshAnalyticsToken();
        if (!analyticsToken || this.cancelRequested) return 0;
        const authToken = AuthenticationStore.getToken();
        const payload = { token: analyticsToken, events };

        if (typeof VencordNative !== "undefined" && VencordNative?.privacy?.postScienceEvents) {
            try {
                const res = await VencordNative.privacy.postScienceEvents(payload, authToken, undefined, this.superProps());
                if (res && typeof res.status === "number" && res.status > 0) return res.status;
                logger.warn("Native science passthrough returned no status:", res);
            } catch (e) {
                logger.warn("Native science passthrough failed; not replaying the batch:", e);
            }
            return 0;
        }

        // The client's own analytics XHR never leaves the renderer here (it is
        // silently dropped), so the fallback posts directly with the marker
        // both the renderer privacy filter and the traffic guard allowlist.
        try {
            const res = await fetch(SCIENCE_FALLBACK_URL, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    authorization: authToken,
                    "x-super-properties": this.superProps() ?? "",
                    "x-badge-spoofer": "1"
                },
                body: JSON.stringify(payload)
            });
            return res.status;
        } catch (e) {
            logger.error("Science batch failed:", e);
            return 0;
        }
    }

    // Playtime credit protocol from the client's ActivityTrackingStore: the
    // first report carries duration 0 and a null token, every following one
    // reports the seconds since the previous report and chains the token the
    // server returned. closed=true marks the session's last report.
    private async reportActivity(session: ActiveSession, closed: boolean): Promise<boolean> {
        if (this.cancelRequested) return false;
        const now = Date.now();
        let durationSec = 0;
        if (session.lastActivityReportAt != null) {
            const gapMs = now - session.lastActivityReportAt;
            durationSec = Math.floor(gapMs / 1000);
            if (gapMs > ACTIVITY_GAP_MS) durationSec = 0;
        }

        try {
            const res = await RestAPI.post({
                url: "/activities",
                retries: 0,
                rejectWithError: true,
                body: {
                    application_id: session.game.id,
                    token: session.activityToken,
                    duration: durationSec,
                    share_activity: true,
                    distributor: null,
                    closed,
                    exePath: session.game.exe,
                    voice_channel_id: SelectedChannelStore.getVoiceChannelId(),
                    session_id: AuthenticationStore.getSessionId(),
                    media_session_id: RTCConnectionStore.getMediaSessionId() ?? null
                }
            });
            if (!(res?.status >= 200 && res.status < 300)) throw Object.assign(new Error(`Activity report rejected [${res?.status ?? 0}]`), { status: res?.status });
            const token = (res?.body as { token?: unknown } | undefined)?.token;
            if (!closed && (typeof token !== "string" || !token)) throw new Error("Activity report returned no session token.");
            if (typeof token === "string" && token.length > 0) {
                session.activityToken = token;
            }
            session.lastActivityReportAt = now;
            session.reportedSeconds += durationSec;
            logger.info(`Activity report for ${session.game.name}: ${durationSec}s${closed ? " (closed)" : ""} [${res.status}]`);
            return true;
        } catch (e) {
            // Mirror the real store: a failed report breaks the token chain and
            // the next report restarts the duration from zero.
            session.activityToken = null;
            session.lastActivityReportAt = null;
            logger.warn(`Activity report failed for ${session.game.name}:`, e);
            return false;
        }
    }

    private launchProps(game: Game, timestamp: number, fingerprint?: string): Record<string, unknown> {        const props: Record<string, unknown> = {
            client_track_timestamp: timestamp,
            client_heartbeat_session_id: this.heartbeatSessionId,
            event_sequence_number: this.nextSeq(),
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
            game_metadata: null,
            client_performance_cpu: null,
            client_performance_memory: null,
            cpu_core_count: null,
            accessibility_features: 0,
            rendered_locale: navigator.language || "en-US",
            client_rtc_state: null,
            client_app_state: "focused",
            client_send_timestamp: timestamp
        };

        if (fingerprint) {
            props.executable_fingerprint = fingerprint;
        }

        return props;
    }

    private heartbeatProps(
        game: Game,
        gameSessionId: string,
        durationMs: number,
        initial: boolean,
        final: boolean,
        timestamp: number
    ): Record<string, unknown> {        return {
            client_track_timestamp: timestamp,
            client_heartbeat_session_id: this.heartbeatSessionId,
            event_sequence_number: this.nextSeq(),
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
            discord_window_state: windowState(),
            client_app_state: "focused",
            client_send_timestamp: timestamp
        };
    }

    // Same property template the real client puts on every stream analytics
    // event (RTCConnection.getStreamAnalyticsProperties). The badge pipeline
    // only credits streams whose media session ids match a real RTC session,
    // so these are captured from the live Go Live connection.
    private streamProps(timestamp: number): Record<string, unknown> {
        const ctx = this.autoStreamContext;
        return {
            client_track_timestamp: timestamp,
            client_heartbeat_session_id: this.heartbeatSessionId,
            event_sequence_number: this.nextSeq(),
            channel_id: ctx?.channelId ?? null,
            rtc_connection_id: ctx?.rtcConnectionId ?? null,
            media_session_id: ctx?.mediaSessionId ?? null,
            parent_media_session_id: null,
            sender_user_id: UserStore.getCurrentUser()?.id ?? null,
            context: "stream",
            guild_id: ctx?.guildId ?? null,
            stream_region: null,
            stream_source_type: null,
            guild_region: this.rtcRegion(),
            participant_type: "streamer",
            share_application_name: null,
            share_application_id: null,
            share_application_executable: null,
            share_application_distributor: null,
            share_application_distributor_game_id: null,
            share_application_game_metadata: null,
            video_layout: null,
            client_event_source: null,
            voice_backend_version: null,
            rtc_worker_backend_version: null,
            client_send_timestamp: timestamp
        };
    }

    private rtcRegion(): string | null {
        try {
            const store = RTCConnectionStore as { getHostname?: () => string | null } | null;
            const hostname = store?.getHostname?.();
            return /^([a-z]+-[a-z]+)/.exec(hostname ?? "")?.[1] ?? null;
        } catch {
            return null;
        }
    }

    private sendStreamJoined(): Promise<number> {
        const ctx = this.autoStreamContext;
        if (!ctx) return Promise.resolve(0);
        const now = Date.now();
        return this.sendScience([{
            type: "media_session_joined",
            properties: {
                ...this.streamProps(now),
                channel_type: null,
                raw_thermal_state: null
            }
        }]);
    }

    private sendStreamStarted(): Promise<number> {
        const now = Date.now();
        return this.sendScience([{
            type: "video_stream_started",
            properties: {
                ...this.streamProps(now),
                connection_type: null,
                effective_connection_speed: null,
                service_provider: null
            }
        }]);
    }

    private sendStreamEnded(): Promise<number> {
        const ctx = this.autoStreamContext;
        if (!ctx) return Promise.resolve(0);
        const now = Date.now();
        const durationSec = Math.max(1, Math.round((now - ctx.startedAt) / 1000));
        return this.sendScience([{
            type: "video_stream_ended",
            properties: {
                ...this.streamProps(now),
                reason: "STREAM_STOPPED",
                duration: durationSec,
                avg_resolution: 1080,
                avg_fps: 30,
                num_frames: durationSec * 30,
                num_packets_lost: 0,
                num_keyframes: Math.max(1, Math.floor(durationSec / 5))
            }
        }]);
    }

    private async launchSession(game: Game, sessionHours: number, fingerprint?: string): Promise<void> {
        const now = Date.now();
        const gameSessionId = crypto.randomUUID();
        // Register synchronously so a concurrent tick sees the session exists
        // and does not complete the run while launches are still in flight.
        const session: ActiveSession = { game, gameSessionId, startedAt: now, lastBeatAt: now, sessionHours, activityToken: null, lastActivityReportAt: null, reportedSeconds: 0 };
        this.sessions.set(game.id, session);

        const status = await this.sendScience([
            { type: "launch_game", properties: this.launchProps(game, now, fingerprint) },
            { type: "running_game_heartbeat", properties: this.heartbeatProps(game, gameSessionId, 0, true, false, now) }
        ]);

        if (status >= 200 && status < 300) {
            await this.reportActivity(session, false);
            logger.info(`Launched ${game.name} (${sessionHours}h session) [${status}]`);
            this.log("success", `Now playing ${game.name} (session runs ${sessionHours}h) [${status}]`);
        } else {
            this.sessions.delete(game.id);
            logger.warn(`Launch for ${game.name} rejected [${status}]`);
            this.log("error", `Launch for ${game.name} rejected [${status || "no response"}]`);
        }
    }

    private async endSession(session: ActiveSession, credit: boolean): Promise<void> {
        this.sessions.delete(session.game.id);
        const now = Date.now();
        const duration = Math.max(0, now - session.lastBeatAt);
        const status = await this.sendScience([
            { type: "running_game_heartbeat", properties: this.heartbeatProps(session.game, session.gameSessionId, duration, false, true, now) }
        ]);
        if (status < 200 || status >= 300) {
            this.log("warn", `Final heartbeat for ${session.game.name} failed [${status || "no response"}]`);
        }
        const reported = await this.reportActivity(session, true);

        if (!credit || !reported || status < 200 || status >= 300 || this.cancelRequested) return;

        this.stats.totalGamesClaimed++;
        this.stats.totalHoursClaimed += session.reportedSeconds / 3600;
        this.stats.usedGames = [...this.stats.usedGames, session.game.id].slice(-Math.max(1, this.cachedGames.length));
        await this.saveStats();
        if (this.run) {
            this.run.completed++;
            await this.saveJob();
        }
        logger.info(`Finished ${session.game.name} (${this.run?.completed ?? "?"}/${this.run?.games.length ?? "?"} this run)`);
        this.log("success", `Finished ${session.game.name} (${this.run?.completed ?? "?"}/${this.run?.games.length ?? "?"} games this run)`);
    }

    private fillSlots(): void {
        if (!this.run) return;
        while (this.run.launched < this.run.games.length && this.sessions.size < this.run.concurrency) {
            const game = this.run.games[this.run.launched];
            this.run.launched++;
            void this.launchSession(game, this.run.sessionHours, this.run.fingerprint)
                .then(() => this.saveJob());
        }
    }

    private emitProgress(isRunning: boolean, status: string): void {
        this.onProgress?.({
            total: this.run?.games.length ?? 0,
            sent: this.run?.completed ?? 0,
            hours: this.run?.sessionHours ?? 0,
            streamHours: this.run?.streamHours,
            activeSessions: this.sessions.size,
            isRunning,
            status
        });
    }

    private tickBusy = false;

    private tick = async (): Promise<void> => {
        if (this.tickBusy || !this.run || this.cancelRequested) return;
        this.tickBusy = true;
        try {
            await this.runTick();
        } finally {
            this.tickBusy = false;
        }
    };

    private async runTick(): Promise<void> {
        const run = this.run;
        if (!run) return;

        const now = Date.now();
        for (const session of [...this.sessions.values()]) {
            if (now - session.startedAt >= session.sessionHours * 3600_000) {
                await this.endSession(session, true);
            } else {
                const duration = Math.max(0, now - session.lastBeatAt);
                session.lastBeatAt = now;
                const status = await this.sendScience([
                    { type: "running_game_heartbeat", properties: this.heartbeatProps(session.game, session.gameSessionId, duration, false, false, now) }
                ]);
                if (status === 401 || status === 403) {
                    this.log("warn", "Auth rejected, refreshing analytics token.");
                    await this.refreshAnalyticsToken();
                } else if (status >= 400) {
                    this.log("warn", `Heartbeat for ${session.game.name} failed [${status}]`);
                }

                if (session.lastActivityReportAt == null || now - session.lastActivityReportAt >= ACTIVITY_REPORT_MS) {
                    await this.reportActivity(session, false);
                }
            }
        }

        this.fillSlots();

        // The run may have been stopped or replaced while the awaits above ran.
        if (this.cancelRequested || this.run !== run) return;

        if (run.launched >= run.games.length && this.sessions.size === 0) {
            this.completeRun(`Completed: ${run.completed} games played. Badge progress updates on Discord's backend within a few hours.`);
        } else {
            this.emitProgress(true, `${run.completed}/${run.games.length} games done, ${this.sessions.size} sessions live.`);
        }
    }

    private completeRun(status: string): void {
        this.stopBeatTimer();
        this.isRunning = false;
        this.sessions.clear();
        const finished = this.run?.completed ?? 0;
        void this.clearJob();
        this.emitProgress(false, status);
        this.onLog?.({
            id: Math.random().toString(36).substring(2, 9),
            timestamp: Date.now(),
            type: "success",
            message: status
        });
        logger.info(`Run finished: ${finished} games`);
    }

    private stopBeatTimer() {
        if (this.beatTimer !== null) {
            clearInterval(this.beatTimer);
            this.beatTimer = null;
        }
    }

    private log(type: "info" | "success" | "warn" | "error", message: string) {
        this.onLog?.({
            id: Math.random().toString(36).substring(2, 9),
            timestamp: Date.now(),
            type,
            message
        });
    }

    public async startSpoofing(options: SpoofOptions): Promise<void> {
        if (this.starting || this.isRunning || this.massRunning) {
            this.log("warn", "Spoofer is already running.");
            return;
        }

        this.starting = true;
        try {
            await this.beginSpoofing(options);
        } finally {
            this.starting = false;
        }
    }

    private async beginSpoofing(options: SpoofOptions): Promise<void> {
        this.onProgress = options.onProgress ?? null;
        this.onLog = options.onLog ?? null;

        this.log("info", "Initializing Badge Spoofer...");

        const allGames = await this.loadGames();
        if (allGames.length === 0) {
            this.log("error", "Could not load the games database. Check your connection and reload the database.");
            return;
        }

        this.log("info", `Loaded ${allGames.length} detectable games.`);

        const total = Math.min(Math.max(1, options.count || 25), allGames.length);
        const sessionHours = Math.min(Math.max(0.25, options.hours || 1), MAX_SESSION_HOURS);
        const concurrency = Math.max(1, Math.min(options.concurrency || 5, 10));
        const streamHours = Math.max(0, options.streamHours || 0);
        const fingerprint = options.fingerprint || this.stats.fingerprint || undefined;
        const selectedGames = this.selectGames(allGames, total);

        const analyticsToken = this.getAnalyticsToken() ?? await this.refreshAnalyticsToken();
        if (!analyticsToken) {
            this.log("error", "No analytics token available. The saved run will resume on next start.");
            return;
        }

        if (streamHours > 0) {
            // Fire and forget: the run keeps farming playtime while the stream
            // stays up. Real Go Live is the only thing Discord credits for the
            // Streaming badge, so we run one for real.
            void this.startAutoStream(Math.min(streamHours, MAX_SESSION_HOURS));
        }

        this.run = {
            version: 2,
            id: crypto.randomUUID(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
            games: selectedGames,
            launched: 0,
            completed: 0,
            sessionHours,
            streamHours,
            concurrency,
            fingerprint
        };
        this.sessions.clear();
        this.seq = 0;
        this.heartbeatSessionId = crypto.randomUUID();
        this.cancelRequested = false;
        this.isRunning = true;
        await this.saveJob();

        this.log("info", `Farming ${total} games: ${sessionHours}h real play per game, ${concurrency} sessions in parallel. Progress checks in every 5 minutes like a real client.`);

        this.beatTimer = setInterval(() => {
            void this.tick().catch(e => logger.error("Beat tick failed:", e));
        }, BEAT_MS);
        void this.tick().catch(e => logger.error("First beat tick failed:", e));
    }

    public async resumePendingJob(onLog?: SpoofOptions["onLog"], onProgress?: SpoofOptions["onProgress"]): Promise<boolean> {
        if (this.starting || this.massRunning) return false;
        this.starting = true;
        try {
            return await this.beginResume(onLog, onProgress);
        } finally {
            this.starting = false;
        }
    }

    private async beginResume(onLog?: SpoofOptions["onLog"], onProgress?: SpoofOptions["onProgress"]): Promise<boolean> {
        if (this.isRunning || !this.run) return false;
        if (this.run.completed >= this.run.games.length && this.sessions.size === 0) {
            await this.clearJob();
            return false;
        }

        if (onLog) this.onLog = onLog;
        if (onProgress) this.onProgress = onProgress;

        const analyticsToken = this.getAnalyticsToken() ?? await this.refreshAnalyticsToken();
        if (!analyticsToken) {
            this.log("warn", "No analytics token yet, the run resumes once the client fetches one.");
            return false;
        }

        this.cancelRequested = false;
        this.isRunning = true;
        // Sessions abandoned by a restart never got a final heartbeat, so the
        // server saw them quit. Re-run everything that did not complete.
        this.run.launched = this.run.completed;
        this.heartbeatSessionId = crypto.randomUUID();
        this.log("info", `Resuming saved run (${this.run.completed}/${this.run.games.length} games done)...`);
        this.beatTimer = setInterval(() => {
            void this.tick().catch(e => logger.error("Beat tick failed:", e));
        }, BEAT_MS);
        if (this.run.streamHours > 0) {
            void this.startAutoStream(Math.min(Math.max(0.1, this.run.streamHours), MAX_SESSION_HOURS));
        }
        // Launches send their own initial heartbeat; the first beat tick comes
        // around in 5 minutes, so no immediate tick here.
        this.fillSlots();
        return true;
    }

    public async cancelSpoofing() {
        this.cancelRequested = true;
        this.stopBeatTimer();

        // Close live sessions politely so the server sees them end.
        for (const session of [...this.sessions.values()]) {
            await this.endSession(session, false);
        }

        this.isRunning = false;
        await this.clearJob();
        this.emitProgress(false, "Cancelled.");
        this.stopAutoStream("Spoofing stopped.");
    }

    public stopSpoofing() {
        this.cancelRequested = true;
        this.massCancelRequested = true;
        this.stopBeatTimer();
        if (this.streamTimer !== null) {
            clearInterval(this.streamTimer);
            this.streamTimer = null;
        }
        this.stopAutoStream("Plugin disabled.");
        // Keep the job so disabling the plugin mid-run resumes later.
        this.isRunning = false;
        this.sessions.clear();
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

    private async startAutoStream(targetHours: number) {
        if (this.streamController || this.autoStreamChannelId) return;

        const channelId = this.pickStreamChannel();
        if (!channelId) {
            this.log("error", "Auto Stream found no usable voice channel. Join one yourself or create a server you own with a voice channel, then run it again.");
            return;
        }

        const channel = ChannelStore.getChannel(channelId);
        const controller = new AbortController();
        this.streamController = controller;
        this.autoStreamChannelId = channelId;
        ChannelActions.selectVoiceChannel(channelId);
        for (let i = 0; i < 40 && !RTCConnectionStore.getMediaSessionId(); i++) {
            await sleep(250);
            if (controller.signal.aborted) return;
        }
        if (!RTCConnectionStore.getMediaSessionId()) {
            this.log("error", `Could not connect to voice channel ${channelId}. Auto Stream cancelled.`);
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

        const MediaEngineModule = findByPropsLazy("getMediaEngine") as {
            getMediaEngine: () => {
                getDesktopSource: (size: { width: number; height: number }, primary: boolean) => Promise<string | null>;
            };
        };
        let sourceId: string | null = null;
        try {
            sourceId = await MediaEngineModule.getMediaEngine().getDesktopSource({ width: 1920, height: 1080 }, true);
        } catch (e) {
            logger.error("getDesktopSource failed:", e);
        }
        if (controller.signal.aborted) return;
        if (!sourceId) {
            this.log("error", "Could not capture a desktop source for Go Live. Auto Stream cancelled.");
            this.stopAutoStream("Could not capture a source.");
            return;
        }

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

        const StreamerMeta = findByPropsLazy("getStreamerActiveStreamMetadata") as {
            getStreamerActiveStreamMetadata: () => unknown;
        };
        for (let i = 0; i < 40 && !StreamerMeta.getStreamerActiveStreamMetadata(); i++) {
            await sleep(250);
            if (controller.signal.aborted) return;
        }

        if (!StreamerMeta.getStreamerActiveStreamMetadata()) {
            this.log("error", "Go Live did not start. Auto Stream cancelled.");
            this.stopAutoStream("Go Live did not start.");
            return;
        }

        this.autoStreamTargetHours = targetHours;
        this.autoStreamStartHours = this.stats.totalStreamHoursClaimed;
        this.autoStreamContext = {
            channelId,
            guildId: channel?.guild_id ?? null,
            rtcConnectionId: RTCConnectionStore.getRTCConnectionId() ?? null,
            mediaSessionId: RTCConnectionStore.getMediaSessionId() ?? null,
            startedAt: Date.now()
        };

        // The real client emits these stream analytics events for every Go
        // Live, but through the analytics pipeline that never leaves the
        // renderer here. Re-emit them over the working path so the backend
        // can actually credit the streaming hours.
        // Only claim the stream events landed when the backend accepted them.
        const joined = await this.sendStreamJoined();
        const started = await this.sendStreamStarted();
        const accepted = (joined >= 200 && joined < 300) || (started >= 200 && started < 300);
        this.streamEventsSent = accepted;
        logger.info(`Stream credit events ${accepted ? "accepted" : `not accepted [${joined}/${started}]`} (rtc ${this.autoStreamContext.rtcConnectionId}, media ${this.autoStreamContext.mediaSessionId})`);

        this.log("success", `Auto Stream is live in ${channel?.name ?? channelId}. Streaming badge hours accrue in real time; it stops automatically after ${targetHours}h.`);
    }

    public stopAutoStream(reason: string) {
        this.streamController?.abort();
        this.streamController = null;
        if (!this.autoStreamChannelId) return;

        void this.sendStreamEnded();
        this.streamEventsSent = false;

        if (SelectedChannelStore.getVoiceChannelId() === this.autoStreamChannelId) {
            ChannelActions.selectVoiceChannel(null);
        }
        this.autoStreamChannelId = null;
        this.autoStreamTargetHours = 0;
        this.autoStreamContext = null;
        logger.info(`Auto Stream stopped: ${reason}`);
    }

    private startStreamAccounting() {
        if (this.streamTimer) return;
        const StreamerMeta = findByPropsLazy("getStreamerActiveStreamMetadata") as {
            getStreamerActiveStreamMetadata: () => unknown;
        };
        this.streamTimer = setInterval(() => {
            try {
                const live = StreamerMeta.getStreamerActiveStreamMetadata() != null;
                if (live) {
                    this.stats.totalStreamHoursClaimed += 1 / 60;
                    if (Math.round(this.stats.totalStreamHoursClaimed * 60) % 5 === 0) {
                        this.saveStats();
                    }

                    // The credit events the real client emits for a Go Live go
                    // through the analytics pipeline that never leaves the
                    // renderer, so watch for any live stream (manual or auto)
                    // and emit them over the working path with the real RTC
                    // session ids.
                    if (!this.streamEventsSent) {
                        const channelId = SelectedChannelStore.getVoiceChannelId();
                        const channel = channelId != null ? ChannelStore.getChannel(channelId) : null;
                        this.autoStreamContext = {
                            channelId: channelId ?? "unknown",
                            guildId: channel?.guild_id ?? null,
                            rtcConnectionId: RTCConnectionStore.getRTCConnectionId() ?? null,
                            mediaSessionId: RTCConnectionStore.getMediaSessionId() ?? null,
                            startedAt: Date.now()
                        };
                        void this.sendStreamJoined()
                            .then(joined => this.sendStreamStarted().then(started => (joined >= 200 && joined < 300) || (started >= 200 && started < 300)))
                            .then(accepted => {
                                this.streamEventsSent = accepted;
                                logger.info(`Live stream detected, stream credit events ${accepted ? "accepted" : "not accepted"}`);
                            });
                    }
                } else if (this.streamEventsSent) {
                    void this.sendStreamEnded();
                    this.streamEventsSent = false;
                    this.autoStreamContext = null;
                    logger.info("Stream ended, stream end credit event sent");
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

    private async loadMassState(): Promise<MassState | null> {
        try {
            const saved = await DataStore.get(MASS_KEY);
            if (saved && typeof saved === "object" && (saved as MassState).version === 1) {
                this.massState = saved as MassState;
            }
        } catch (e) {
            logger.error("Failed to load mass state:", e);
        }
        return this.massState;
    }

    private async saveMassState(): Promise<void> {
        if (!this.massState) return;
        try {
            await DataStore.set(MASS_KEY, this.massState);
        } catch (e) {
            logger.error("Failed to save mass state:", e);
        }
    }

    private async clearMassState(): Promise<void> {
        this.massState = null;
        try {
            await DataStore.del(MASS_KEY);
        } catch (e) {
            logger.error("Failed to clear mass state:", e);
        }
    }

    private massRetryAfterMs = 10_000;

    private async rawActivityReport(game: Game, token: string | null, durationSec: number, closed: boolean): Promise<string | null> {
        try {
            const res = await RestAPI.post({
                url: "/activities",
                retries: 0,
                rejectWithError: true,
                body: {
                    application_id: game.id,
                    token,
                    duration: durationSec,
                    share_activity: true,
                    distributor: null,
                    closed,
                    exePath: game.exe,
                    voice_channel_id: null,
                    session_id: AuthenticationStore.getSessionId(),
                    media_session_id: null
                }
            });
            const nextToken = (res?.body as { token?: unknown } | undefined)?.token;
            return typeof nextToken === "string" && nextToken.length > 0 ? nextToken : null;
        } catch (e: any) {
            if (e?.status === 429) {
                const retryAfter = Number(e?.body?.retry_after);
                if (Number.isFinite(retryAfter) && retryAfter > 0) this.massRetryAfterMs = Math.ceil(retryAfter * 1000) + 1000;
                throw e;
            }
            logger.warn(`Mass activity report failed for ${game.name}:`, e?.status ?? e?.message ?? e);
            return null;
        }
    }

    private massEmit(done: number, total: number): void {
        this.massOnProgress?.({
            done,
            total,
            phase: this.massState?.phase ?? "done",
            creditedGames: this.massState?.creditedGames ?? 0,
            creditedHours: Math.round((this.massState?.creditedSeconds ?? 0) / 3600)
        });
    }

    private massLog(type: "info" | "success" | "warn" | "error", message: string): void {
        this.massOnLog?.({
            id: Math.random().toString(36).substring(2, 9),
            timestamp: Date.now(),
            type,
            message
        });
    }

    public getMassRunning(): boolean {
        return this.massRunning;
    }

    public getMassState(): MassState | null {
        return this.massState ? { ...this.massState, tokens: { ...this.massState.tokens } } : null;
    }

    public async startMassSpoof(onProgress?: (p: { done: number; total: number; phase: string; creditedGames: number; creditedHours: number }) => void, onLog?: (log: SpoofLog) => void, resumeOnly = false): Promise<void> {
        if (this.massRunning || this.starting || this.isRunning) {
            this.massLog("warn", "Another Badge Spoofer task is already running.");
            return;
        }

        this.starting = true;
        this.massOnProgress = onProgress ?? null;
        this.massOnLog = onLog ?? null;

        const saved = await this.loadMassState();
        if (!saved && resumeOnly) {
            this.starting = false;
            return;
        }

        const games = await this.loadGames();
        if (games.length === 0) {
            this.massLog("error", "Games database is empty. Reload it from the dashboard first.");
            this.starting = false;
            return;
        }

        if (!saved) {
            this.massState = {
                version: 1,
                phase: "open",
                index: 0,
                tokens: {},
                openedAt: null,
                startedAt: Date.now(),
                creditedGames: 0,
                creditedSeconds: 0
            };
        }

        const state = this.massState!;
        this.starting = false;
        this.massRunning = true;
        this.massCancelRequested = false;
        this.massLog("info", saved
            ? `Resuming mass spoof: phase ${state.phase}, ${state.index}/${games.length} games, ${state.creditedGames} credited.`
            : `Mass spoof started for ${games.length} games: open phase now, close phase fires 31 minutes later. Expect roughly ${(games.length * 2 / (1000 / MASS_BATCH_DELAY_MS) / 60).toFixed(0)} minutes per phase.`);

        try {
            await this.massLoop(games);
        } catch (e) {
            logger.error("Mass spoof failed:", e);
            this.massLog("error", `Mass spoof paused: ${e instanceof Error ? e.message : String(e)}. It resumes on next start.`);
        } finally {
            this.massRunning = false;
        }
    }

    private async massLoop(games: Game[]): Promise<void> {
        const state = this.massState!;

        if (state.phase === "open") {
            await this.massPhase("open", games, state.index, async (game, i) => {
                const token = await this.rawActivityReport(game, null, 0, false);
                if (token) state.tokens[game.id] = token;
                state.index = i + 1;
            });
            if (this.massCancelRequested) return;

            state.phase = "close";
            state.openedAt = Date.now();
            state.index = 0;
            await this.saveMassState();
            this.massLog("success", `Open phase done for ${Object.keys(state.tokens).length} games. Close phase fires in 31 minutes with ${(1800 / 3600).toFixed(1)}h credited per game.`);
            this.massEmit(state.index, games.length);

            const waitStart = Date.now();
            while (Date.now() - waitStart < MASS_PHASE2_DELAY_MS) {
                if (this.massCancelRequested) return;
                await sleep(5000);
            }
        }

        if (this.massCancelRequested) return;

        // Close phase: duration is capped by the server at 1800s and validated
        // against the wall clock since the open report, so report the real
        // elapsed minutes.
        const elapsedSec = state.openedAt != null ? Math.floor((Date.now() - state.openedAt) / 1000) : 1800;
        const durationSec = Math.max(1, Math.min(1800, elapsedSec));
        const tokenGames = Object.keys(state.tokens)
            .map(id => games.find(g => g.id === id))
            .filter((g): g is Game => g != null);

        this.massLog("info", `Close phase: closing ${tokenGames.length} games with ${durationSec}s each.`);
        await this.massPhase("close", tokenGames, state.index, async (game, i) => {
            await this.rawActivityReport(game, state.tokens[game.id], durationSec, true);
            if (state.tokens[game.id]) {
                state.creditedGames++;
                state.creditedSeconds += durationSec;
            }
            delete state.tokens[game.id];
            state.index = i + 1;
        });

        if (this.massCancelRequested) return;

        const hours = Math.round(state.creditedSeconds / 3600);
        this.massLog("success", `Mass spoof complete: ${state.creditedGames} games credited, ~${hours} hours of playtime. Badge progress recomputes on Discord's backend.`);
        await this.clearMassState();
        this.massEmit(state.index, games.length);
    }

    private async massPhase(phase: "open" | "close", games: Game[], startIndex: number, processGame: (game: Game, index: number) => Promise<void>): Promise<void> {
        const state = this.massState!;
        let lastSave = Date.now();

        for (let i = startIndex; i < games.length; i += MASS_BATCH_SIZE) {
            if (this.massCancelRequested) return;
            const batch = games.slice(i, i + MASS_BATCH_SIZE);
            const results = await Promise.allSettled(batch.map((game, b) => processGame(game, i + b)));

            let rateLimited = false;
            for (const r of results) {
                if (r.status === "rejected" && (r.reason as { status?: number })?.status === 429) rateLimited = true;
            }
            if (rateLimited) {
                // Honor the server's own backoff instead of a guessed delay, and
                // retry the same batch rather than advancing past it.
                this.massLog("warn", `Rate limited, backing off ${Math.round(this.massRetryAfterMs / 1000)}s and retrying this batch.`);
                await sleep(this.massRetryAfterMs);
                i -= MASS_BATCH_SIZE;
                continue;
            }
            await sleep(MASS_BATCH_DELAY_MS);

            this.massEmit(state.index, games.length);
            if (Date.now() - lastSave > 30_000) {
                await this.saveMassState();
                lastSave = Date.now();
            }
        }
        await this.saveMassState();
    }

    public cancelMassSpoof(): void {
        this.massCancelRequested = true;
        this.massLog("info", "Mass spoof cancelled. Progress is saved and resumes on next start.");
    }
}

export const badgeSpooferEngine = BadgeSpooferEngine.getInstance();
