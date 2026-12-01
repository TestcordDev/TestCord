/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { FormSwitch } from "@components/FormSwitch";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { FluxDispatcher, Forms, MediaEngineStore, React, Slider, UserStore } from "@webpack/common";

interface EventEmitterLike {
    on?: (event: string, handler: (...args: unknown[]) => void) => void;
    off?: (event: string, handler: (...args: unknown[]) => void) => void;
    removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
}

interface VoiceConnectionLike extends EventEmitterLike {
    context?: string;
    mediaEngineConnectionId?: string;
    emitter?: EventEmitterLike;
    getUserIdBySsrc?: (ssrc: number) => string | null;
    getLocalVolume?: (userId: string) => number;
    setLocalVolume?: (userId: string, volume: number) => void;
    localVolumes?: Record<string, number>;
}

interface MediaEngineLike extends EventEmitterLike {
    connections?: Iterable<VoiceConnectionLike>;
    emitter?: EventEmitterLike;
}

interface InboundStat {
    ssrc?: number;
    audioLevel?: number;
    userId?: string;
}

const logger = new Logger("AudioLimiter");
const SETTINGS_KEYS = [
    "maxVolume",
    "enableVolumeLimiting",
    "maxDecibels",
    "enableDbLimiting",
    "showNotifications",
] as const;

const RESTORE_DELAY_MS = 1500;

const settings = definePluginSettings({
    maxVolume: {
        type: OptionType.SLIDER,
        default: 80,
        description: "Maximum allowed volume (%).",
        markers: [50, 60, 70, 80, 90, 100],
        stickToMarkers: false,
        onChange: () => {
            if (limiterState.isActive) checkAndLimitVolume();
        },
    },
    enableVolumeLimiting: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Enable system volume limiting.",
        onChange: () => {
            if (limiterState.isActive) checkAndLimitVolume();
        },
    },
    maxDecibels: {
        type: OptionType.SLIDER,
        default: -3,
        description: "Maximum allowed decibels (dB).",
        markers: [-20, -15, -10, -6, -3, 0],
        stickToMarkers: false,
    },
    enableDbLimiting: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Enable audio peak limiting (dB).",
    },
    showNotifications: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show limiting notifications.",
    },
    showVisualIndicator: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Show visual indicator.",
        hidden: true,
    },
});

const limiterState = {
    isActive: false,
    currentLevel: -Infinity,
    peakLevel: -Infinity,
    limitingCount: 0,
    lastNotification: 0,
};

let removeConnectionListener: (() => void) | null = null;
let clampVolumeTimer: ReturnType<typeof setTimeout> | null = null;
const statsUnsubscribers = new Map<string, () => void>();
const restoreTimers = new Map<string, ReturnType<typeof setTimeout>>();
const originalVolumes = new Map<string, number>();
const attenuatedTargets = new Map<string, { connection: VoiceConnectionLike; userId: string; }>();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getCurrentVolume(): number {
    try {
        return MediaEngineStore.getOutputVolume();
    } catch (error) {
        logger.error("Error getting output volume:", error);
        return 0;
    }
}

function setOutputVolume(volume: number) {
    try {
        FluxDispatcher.dispatch({
            type: "AUDIO_SET_OUTPUT_VOLUME",
            volume: Math.max(0, Math.min(200, volume)),
        });
    } catch (error) {
        logger.error("Error setting output volume:", error);
    }
}

function notifyLimited(title: string, body: string, throttleMs = 1500) {
    const now = Date.now();
    if (!settings.store.showNotifications || now - limiterState.lastNotification < throttleMs) return;
    showNotification({ title, body });
    limiterState.lastNotification = now;
}

function checkAndLimitVolume(requestedVolume?: number) {
    if (!limiterState.isActive || !settings.store.enableVolumeLimiting) return;

    const currentVolume = requestedVolume ?? getCurrentVolume();
    const { maxVolume } = settings.store;

    if (currentVolume > maxVolume) {
        if (clampVolumeTimer) clearTimeout(clampVolumeTimer);
        clampVolumeTimer = setTimeout(() => {
            clampVolumeTimer = null;
            if (!limiterState.isActive || !settings.store.enableVolumeLimiting) return;
            const latest = getCurrentVolume();
            if (latest > settings.store.maxVolume) {
                setOutputVolume(settings.store.maxVolume);
            }
        }, 0);
        limiterState.limitingCount++;
        notifyLimited(
            "Audio Limiter",
            `Volume limited from ${Math.round(currentVolume)}% to ${Math.round(maxVolume)}%.`,
            1000
        );
    }
}

function normalizeAudioLevel(rawLevel: unknown): number {
    const value = Number(rawLevel);
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (value <= 1) return value;
    if (value <= 100) return value / 100;
    if (value <= 32767) return value / 32767;
    return Math.min(value / 100000, 1);
}

function readInboundCandidate(source: unknown): unknown {
    if (!isRecord(source)) return undefined;
    const { rtp } = source;
    if (isRecord(rtp) && rtp.inbound !== undefined) return rtp.inbound;
    if (source.inbound !== undefined) return source.inbound;
    return undefined;
}

function extractInboundStats(payload: unknown): InboundStat[] {
    if (!payload) return [];

    const first = Array.isArray(payload) ? payload[0] : undefined;
    const statsProp = isRecord(payload) ? payload.stats : undefined;
    const candidates: unknown[] = [
        readInboundCandidate(payload),
        readInboundCandidate(statsProp),
        readInboundCandidate(first),
    ];

    for (const candidate of candidates) {
        if (Array.isArray(candidate)) {
            const entries = candidate.filter(isRecord) as InboundStat[];
            if (entries.length) return entries;
            continue;
        }
        if (isRecord(candidate)) {
            const flattened: InboundStat[] = [];
            for (const [userId, value] of Object.entries(candidate)) {
                if (Array.isArray(value)) {
                    for (const entry of value) {
                        if (!isRecord(entry)) continue;
                        const stat = entry as InboundStat;
                        flattened.push({ ...stat, userId: stat.userId ?? userId });
                    }
                } else if (isRecord(value)) {
                    const stat = value as InboundStat;
                    flattened.push({ ...stat, userId: stat.userId ?? userId });
                }
            }
            if (flattened.length) return flattened;
        }
    }

    return [];
}

function getConnectionId(connection: VoiceConnectionLike): string {
    return connection.mediaEngineConnectionId ?? "default-connection";
}

function getCurrentLocalVolume(connection: VoiceConnectionLike, userId: string): number {
    const direct = Number(connection.getLocalVolume?.(userId));
    if (Number.isFinite(direct)) return direct;
    const mapped = Number(connection.localVolumes?.[userId]);
    if (Number.isFinite(mapped)) return mapped;
    return 100;
}

function scheduleVolumeRestore(connection: VoiceConnectionLike, userId: string, key: string) {
    const existing = restoreTimers.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
        restoreTimers.delete(key);
        const saved = originalVolumes.get(key);
        if (saved == null) return;
        try {
            connection.setLocalVolume?.(userId, saved);
        } catch (error) {
            logger.error("Error restoring local volume:", error);
        } finally {
            originalVolumes.delete(key);
            attenuatedTargets.delete(key);
        }
    }, RESTORE_DELAY_MS);

    restoreTimers.set(key, timer);
}

function handleInboundStats(connection: VoiceConnectionLike, payload: unknown) {
    if (!limiterState.isActive || !settings.store.enableDbLimiting) return;

    const inboundStats = extractInboundStats(payload);
    if (!inboundStats.length) return;

    const currentUserId = UserStore.getCurrentUser()?.id;
    const { maxDecibels } = settings.store;
    let loudestDb = -Infinity;

    for (const stat of inboundStats) {
        const level = normalizeAudioLevel(stat.audioLevel);
        if (level <= 0) continue;

        const db = 20 * Math.log10(level);
        if (db > loudestDb) loudestDb = db;
        if (db > limiterState.peakLevel) limiterState.peakLevel = db;

        if (db <= maxDecibels) continue;

        const ssrc = Number(stat.ssrc);
        const userId = stat.userId ?? (Number.isFinite(ssrc) ? connection.getUserIdBySsrc?.(ssrc) : null);
        if (!userId || userId === currentUserId || !connection.setLocalVolume) continue;

        const key = `${getConnectionId(connection)}:${userId}`;
        if (!originalVolumes.has(key)) {
            originalVolumes.set(key, getCurrentLocalVolume(connection, userId));
        }
        attenuatedTargets.set(key, { connection, userId });

        const baseVolume = originalVolumes.get(key) ?? 100;
        const gain = Math.pow(10, (maxDecibels - db) / 20);
        const targetVolume = Math.max(0, Math.min(baseVolume, Math.round(baseVolume * gain)));

        try {
            connection.setLocalVolume(userId, targetVolume);
            limiterState.limitingCount++;
            notifyLimited(
                "Audio Limiter",
                `Audio peak ${db.toFixed(1)} dB limited to ${maxDecibels} dB.`,
                2000
            );
            scheduleVolumeRestore(connection, userId, key);
        } catch (error) {
            logger.error("Error attenuating loud user:", error);
        }
    }

    if (loudestDb > -Infinity) {
        limiterState.currentLevel = loudestDb;
    }
}

function detachConnectionStats(connectionId: string) {
    const off = statsUnsubscribers.get(connectionId);
    if (off) {
        off();
        statsUnsubscribers.delete(connectionId);
    }
}

function attachConnectionStats(connection: VoiceConnectionLike) {
    if (connection.context !== "default") return;

    const target = connection.emitter ?? connection;
    if (!target.on) return;

    const connectionId = getConnectionId(connection);
    detachConnectionStats(connectionId);

    const onStats = (...args: unknown[]) => {
        for (const arg of args) {
            handleInboundStats(connection, arg);
        }
    };

    target.on("stats", onStats);
    statsUnsubscribers.set(connectionId, () => {
        if (target.off) target.off("stats", onStats);
        else if (target.removeListener) target.removeListener("stats", onStats);
    });
}

function getMediaEngineFromStore(): MediaEngineLike | null {
    const store: unknown = MediaEngineStore;
    if (isRecord(store) && typeof store.getMediaEngine === "function") {
        const result: unknown = (store.getMediaEngine as () => unknown)();
        if (isRecord(result)) return result as MediaEngineLike;
    }
    return null;
}

function attachMediaEngine() {
    const engine = getMediaEngineFromStore();
    if (!engine) return;

    for (const connection of Array.from(engine.connections ?? [])) {
        attachConnectionStats(connection);
    }

    const target = engine.emitter ?? engine;
    if (!target.on) return;

    const onConnection = (...args: unknown[]) => {
        const connection = args[0] as VoiceConnectionLike | undefined;
        if (connection) attachConnectionStats(connection);
    };

    target.on("connection", onConnection);
    removeConnectionListener = () => {
        if (target.off) target.off("connection", onConnection);
        else if (target.removeListener) target.removeListener("connection", onConnection);
    };
}

function startLimiter() {
    if (limiterState.isActive) return;
    limiterState.isActive = true;
    checkAndLimitVolume();
    attachMediaEngine();
}

function stopLimiter() {
    if (!limiterState.isActive) return;
    limiterState.isActive = false;

    if (clampVolumeTimer) {
        clearTimeout(clampVolumeTimer);
        clampVolumeTimer = null;
    }

    if (removeConnectionListener) {
        removeConnectionListener();
        removeConnectionListener = null;
    }

    for (const off of statsUnsubscribers.values()) {
        try { off(); } catch { }
    }
    statsUnsubscribers.clear();

    for (const timer of restoreTimers.values()) {
        clearTimeout(timer);
    }
    restoreTimers.clear();

    for (const [key, saved] of originalVolumes) {
        const target = attenuatedTargets.get(key);
        if (!target) continue;
        try {
            target.connection.setLocalVolume?.(target.userId, saved);
        } catch (error) {
            logger.error("Error restoring local volume on stop:", error);
        }
    }
    originalVolumes.clear();
    attenuatedTargets.clear();

    limiterState.currentLevel = -Infinity;
    limiterState.peakLevel = -Infinity;
    limiterState.limitingCount = 0;
}

function SettingsPanel() {
    const s = settings.use(SETTINGS_KEYS);

    return (
        <Forms.FormSection>
            <Forms.FormTitle>Limiting Settings</Forms.FormTitle>

            <Forms.FormDivider />

            <Forms.FormText>
                This plugin automatically limits output volume and attenuates loud voice peaks.
            </Forms.FormText>

            <Forms.FormDivider />

            <Forms.FormTitle>Maximum Volume (%)</Forms.FormTitle>
            <Slider
                initialValue={s.maxVolume}
                onValueChange={value => {
                    settings.store.maxVolume = value;
                    if (limiterState.isActive) checkAndLimitVolume();
                }}
                minValue={10}
                maxValue={100}
                markers={[50, 60, 70, 80, 90, 100]}
                stickToMarkers={false}
            />
            <Forms.FormText>
                Maximum allowed volume: {Math.round(s.maxVolume)}%
            </Forms.FormText>

            <Forms.FormDivider />

            <Forms.FormTitle>Maximum Decibels (dB)</Forms.FormTitle>
            <Slider
                initialValue={s.maxDecibels}
                onValueChange={value => { settings.store.maxDecibels = value; }}
                minValue={-20}
                maxValue={0}
                markers={[-20, -15, -10, -6, -3, 0]}
                stickToMarkers={false}
            />
            <Forms.FormText>
                Maximum audio level: {s.maxDecibels.toFixed(1)} dB
            </Forms.FormText>

            <Forms.FormDivider />

            <FormSwitch
                title="Enable volume limiting"
                value={s.enableVolumeLimiting}
                onChange={value => {
                    settings.store.enableVolumeLimiting = value;
                    if (value && limiterState.isActive) checkAndLimitVolume();
                }}
            />
            <FormSwitch
                title="Enable decibel limiting"
                value={s.enableDbLimiting}
                onChange={value => { settings.store.enableDbLimiting = value; }}
            />
            <FormSwitch
                title="Show notifications"
                value={s.showNotifications}
                onChange={value => { settings.store.showNotifications = value; }}
            />

            <Forms.FormText>
                <strong>Status:</strong> {limiterState.isActive ? "Active" : "Inactive"}
            </Forms.FormText>
            <Forms.FormText>
                <strong>Limitations applied:</strong> {limiterState.limitingCount}
            </Forms.FormText>
        </Forms.FormSection>
    );
}

export default definePlugin({
    id: "AudioLimiter",
    name: "AudioLimiter",
    description: "Automatically limits output volume to avoid sounds that are too loud.",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],
    settings,
    settingsAboutComponent: SettingsPanel,

    flux: {
        AUDIO_SET_OUTPUT_VOLUME(payload: { volume?: number; }) {
            if (typeof payload.volume === "number") {
                checkAndLimitVolume(payload.volume);
            }
        },
    },

    start() {
        logger.info("Plugin started");
        startLimiter();
    },

    stop() {
        logger.info("Plugin stopped");
        stopLimiter();
    },
});
