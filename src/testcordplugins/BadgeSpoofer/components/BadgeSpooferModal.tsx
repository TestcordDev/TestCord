/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalContent, ModalFooter, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { Button, Forms, Modal, React, Text, TextInput, Toasts, useEffect, useRef, useState } from "@webpack/common";

import { badgeSpooferEngine } from "../engine";
import { HypeSquadPicker } from "../hypesquad";
import { settings } from "../settings";
import type { ServerProgress, SpoofJob, SpoofLog, SpoofProgress } from "../types";

export function BadgeSpooferModal({ modalProps }: { modalProps: RenderModalProps }) {
    const [hours, setHours] = useState(() => String(settings.store.defaultHours ?? 24));
    const [streamHours, setStreamHours] = useState(() => String(settings.store.defaultStreamHours ?? 2));
    const [gameCount, setGameCount] = useState("");
    const [fingerprint, setFingerprint] = useState(() => settings.store.customFingerprint || "");
    const [stats, setStats] = useState(() => badgeSpooferEngine.getStats());
    const [totalAvailableGames, setTotalAvailableGames] = useState(0);
    const [isRunning, setIsRunning] = useState(badgeSpooferEngine.getIsRunning());
    const [pendingJob, setPendingJob] = useState<SpoofJob | null>(null);
    const [progress, setProgress] = useState<SpoofProgress | null>(null);
    const [logs, setLogs] = useState<SpoofLog[]>([
        {
            id: "init",
            timestamp: Date.now(),
            type: "info",
            message: "Badge Spoofer ready. Automatically bypasses TestCord privacy/security guards while active."
        }
    ]);

    const logsEndRef = useRef<HTMLDivElement>(null);
    const [serverProgress, setServerProgress] = useState<ServerProgress | null>(null);

    const refreshServerProgress = async () => {
        try {
            const server = await badgeSpooferEngine.fetchServerProgress();
            setServerProgress(server);
        } catch {
            setServerProgress(null);
        }
    };

    useEffect(() => {
        (async () => {
            const currentStats = await badgeSpooferEngine.loadStats();
            setStats(currentStats);
            setFingerprint(currentStats.fingerprint || settings.store.customFingerprint || "");

            const games = await badgeSpooferEngine.loadGames();
            setTotalAvailableGames(games.length);

            void refreshServerProgress();

            const saved = badgeSpooferEngine.getPendingJob();
            setPendingJob(saved);
            if (saved) {
                const running = badgeSpooferEngine.getIsRunning();
                setIsRunning(running);
                setProgress({
                    total: saved.games.length,
                    sent: saved.nextIndex,
                    hours: saved.options.hours,
                    streamHours: saved.options.streamHours,
                    currentBatch: Math.ceil(saved.nextIndex / saved.options.batchSize),
                    totalBatches: Math.ceil(saved.games.length / saved.options.batchSize),
                    isRunning: running,
                    status: running
                        ? `Resuming ${saved.nextIndex}/${saved.games.length}...`
                        : `Paused at ${saved.nextIndex}/${saved.games.length}.`
                });
            }
        })();
    }, []);

    useEffect(() => {
        logsEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [logs]);

    const handleStart = async () => {
        if (badgeSpooferEngine.hasPendingJob()) {
            setPendingJob(badgeSpooferEngine.getPendingJob());
            Toasts.show({
                id: Toasts.genId(),
                message: "A saved run is pending. Resume or discard it first.",
                type: Toasts.Type.MESSAGE
            });
            return;
        }

        const parsedCount = !gameCount.trim() || gameCount.toLowerCase() === "all"
            ? 25
            : Math.min(Number(gameCount) || 25, totalAvailableGames);
        const parsedHours = Math.min(Math.max(0, Number(hours) || 0), 24);
        const parsedStreamHours = Math.max(0, Number(streamHours) || 0);

        setIsRunning(true);
        setPendingJob(null);
        badgeSpooferEngine.setFingerprint(fingerprint);

        await badgeSpooferEngine.startSpoofing({
            count: parsedCount,
            hours: parsedHours,
            streamHours: parsedStreamHours,
            batchSize: settings.store.batchSize || 3,
            batchDelay: settings.store.batchDelay || 90_000,
            fingerprint: fingerprint.trim() || undefined,
            onProgress: p => {
                setProgress(p);
                setIsRunning(p.isRunning);
                setStats(badgeSpooferEngine.getStats());
            },
            onLog: log => {
                setLogs(prev => [...prev.slice(-150), log]);
            }
        });

        setIsRunning(false);
        setPendingJob(badgeSpooferEngine.getPendingJob());
        setStats(badgeSpooferEngine.getStats());
    };

    const handleStop = async () => {
        await badgeSpooferEngine.cancelSpoofing();
        setIsRunning(false);
        setPendingJob(null);
        setProgress(null);
        Toasts.show({
            id: Toasts.genId(),
            message: "Spoofing stopped.",
            type: Toasts.Type.MESSAGE
        });
    };

    const handleResume = async () => {
        setIsRunning(true);
        const resumed = await badgeSpooferEngine.resumePendingJob(
            log => setLogs(prev => [...prev.slice(-150), log]),
            p => {
                setProgress(p);
                setIsRunning(p.isRunning);
                setStats(badgeSpooferEngine.getStats());
            }
        );

        setIsRunning(false);
        setPendingJob(badgeSpooferEngine.getPendingJob());
        setStats(badgeSpooferEngine.getStats());

        if (!resumed) {
            Toasts.show({
                id: Toasts.genId(),
                message: "No saved run to resume.",
                type: Toasts.Type.MESSAGE
            });
        }
    };

    const handleDiscard = async () => {
        await badgeSpooferEngine.cancelSpoofing();
        setIsRunning(false);
        setPendingJob(null);
        setProgress(null);
        Toasts.show({
            id: Toasts.genId(),
            message: "Saved run discarded.",
            type: Toasts.Type.MESSAGE
        });
    };

    const handleRefreshGames = async () => {
        const games = await badgeSpooferEngine.loadGames(true);
        setTotalAvailableGames(games.length);
        Toasts.show({
            id: Toasts.genId(),
            message: `Reloaded ${games.length} games from Discord CDN`,
            type: Toasts.Type.SUCCESS
        });
    };

    const handleClearStats = () => {
        badgeSpooferEngine.clearHistory();
        setStats(badgeSpooferEngine.getStats());
        Toasts.show({
            id: Toasts.genId(),
            message: "Claimed stats reset.",
            type: Toasts.Type.SUCCESS
        });
    };

    const percent = progress && progress.total > 0
        ? Math.min(100, Math.round((progress.sent / progress.total) * 100))
        : 0;

    return (
            <Modal
            {...modalProps}
            size="md"
            title="Discord Badge Spoofer"
            subtitle="Farm Game Variety (Games Played) & Game Time (Playtime), track real Streaming hours"
        >
            <ModalContent scrollbarType="none" style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: "14px" }}>
                <div style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(4, 1fr)",
                    gap: "10px",
                    background: "var(--background-secondary)",
                    padding: "12px 14px",
                    borderRadius: "8px",
                    border: "1px solid var(--background-modifier-accent)"
                }}>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>GAMES SENT</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{stats.totalGamesClaimed.toLocaleString()}</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>HOURS CLAIMED</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{Math.round(stats.totalHoursClaimed).toLocaleString()}h</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>STREAMED (REAL)</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{(stats.totalStreamHoursClaimed || 0).toFixed(1)}h</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>DB GAMES</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{totalAvailableGames.toLocaleString()}</Text>
                    </div>
                </div>

                {pendingJob && !isRunning && (
                    <div style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        background: "var(--background-secondary)",
                        padding: "12px 14px",
                        borderRadius: "8px",
                        border: "1px solid var(--background-modifier-accent)"
                    }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <Text variant="text-sm/semibold" color="header-primary">Saved run paused</Text>
                            <Text variant="text-xs/normal" color="text-muted">
                                {pendingJob.nextIndex}/{pendingJob.games.length} games already sent. It resumes automatically after a restart.
                            </Text>
                        </div>
                        <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.BRAND} onClick={handleResume}>
                                Resume
                            </Button>
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.RED} onClick={handleDiscard}>
                                Discard
                            </Button>
                        </div>
                    </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "12px" }}>
                        <div>
                            <Forms.FormTitle tag="h5">PLAY HOURS</Forms.FormTitle>
                            <TextInput
                                type="number"
                                disabled={isRunning}
                                value={hours}
                                onChange={setHours}
                                placeholder="1"
                            />
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Playtime per game
                            </Forms.FormText>
                        </div>

                        <div>
                            <Forms.FormTitle tag="h5">STREAM HOURS</Forms.FormTitle>
                            <TextInput
                                type="number"
                                disabled={isRunning}
                                value={streamHours}
                                onChange={setStreamHours}
                                placeholder="2"
                            />
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Auto streams your screen in voice (Discord requires at least one other user in the call to credit hours)
                            </Forms.FormText>
                        </div>

                        <div>
                            <Forms.FormTitle tag="h5">GAME COUNT</Forms.FormTitle>
                            <TextInput
                                disabled={isRunning}
                                value={gameCount}
                                onChange={setGameCount}
                                placeholder="25"
                            />
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Games to farm per run
                            </Forms.FormText>
                        </div>
                    </div>

                    <div>
                        <Forms.FormTitle tag="h5">EXECUTABLE FINGERPRINT (OPTIONAL)</Forms.FormTitle>
                        <TextInput
                            disabled={isRunning}
                            value={fingerprint}
                            onChange={setFingerprint}
                            placeholder="Optional base64 executable_fingerprint for games-played count"
                        />
                        <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                            Used by Discord to verify the executable. Leave blank to use defaults.
                        </Forms.FormText>
                    </div>
                </div>

                <div style={{
                    background: "var(--background-secondary)",
                    padding: "12px 14px",
                    borderRadius: "8px",
                    border: "1px solid var(--background-modifier-accent)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px"
                }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <Forms.FormTitle tag="h5" style={{ margin: 0 }}>SERVER-CREDITED PROGRESS</Forms.FormTitle>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.PRIMARY}
                            look={Button.Looks.FILLED}
                            onClick={refreshServerProgress}
                        >
                            Refresh
                        </Button>
                    </div>
                    {serverProgress ? (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px" }}>
                            <div>
                                <Text variant="text-xs/medium" color="text-muted">Game Variety</Text>
                                <Text variant="text-sm/semibold" color="header-primary">{serverProgress.gameVarietyLabel ?? `${serverProgress.games} games`}</Text>
                            </div>
                            <div>
                                <Text variant="text-xs/medium" color="text-muted">Game Time</Text>
                                <Text variant="text-sm/semibold" color="header-primary">{serverProgress.gameTimeLabel ?? `${serverProgress.hours} hours`}</Text>
                            </div>
                            <div>
                                <Text variant="text-xs/medium" color="text-muted">Streaming</Text>
                                <Text variant="text-sm/semibold" color="header-primary">{serverProgress.streamingLabel ?? `${serverProgress.streamHours} hours`}</Text>
                            </div>
                        </div>
                    ) : (
                        <Text variant="text-xs/normal" color="text-muted">
                            Could not read badge progress from Discord.
                        </Text>
                    )}
                </div>

                <div style={{
                    background: "var(--background-secondary)",
                    padding: "12px 14px",
                    borderRadius: "8px",
                    border: "1px solid var(--background-modifier-accent)"
                }}>
                    <HypeSquadPicker />
                </div>

                {(isRunning || progress) && (
                    <div style={{
                        background: "var(--background-secondary)",
                        padding: "10px 14px",
                        borderRadius: "8px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px"
                    }}>
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <Text variant="text-xs/medium" color="text-normal">
                                {progress?.status || (isRunning ? "Spoofing in progress..." : "Ready")}
                            </Text>
                            <Text variant="text-xs/bold" color="header-primary">{percent}%</Text>
                        </div>
                        <div style={{
                            width: "100%",
                            height: "6px",
                            background: "var(--background-secondary-alt)",
                            borderRadius: "3px",
                            overflow: "hidden"
                        }}>
                            <div style={{
                                width: `${percent}%`,
                                height: "100%",
                                background: "var(--brand-500)",
                                transition: "width 0.2s ease"
                            }} />
                        </div>
                    </div>
                )}

                <div>
                    <Forms.FormTitle tag="h5">LIVE OUTPUT LOGS</Forms.FormTitle>
                    <div className="tc-badge-spoofer-logs">
                        {logs.map(log => (
                            <div key={log.id} className="tc-badge-spoofer-log-line">
                                <span className="tc-badge-spoofer-log-time">
                                    [{new Date(log.timestamp).toLocaleTimeString()}]
                                </span>
                                <span className={`tc-badge-spoofer-log-msg ${log.type}`}>
                                    {log.message}
                                </span>
                            </div>
                        ))}
                        <div ref={logsEndRef} />
                    </div>
                </div>

                <div style={{
                    padding: "10px 14px",
                    background: "var(--background-secondary)",
                    borderRadius: "6px",
                    borderLeft: "4px solid var(--brand-500)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px"
                }}>
                    <Text variant="text-xs/medium" color="header-primary" style={{ fontWeight: 600 }}>
                        Note
                    </Text>
                    <Text variant="text-xs/normal" color="text-muted" style={{ lineHeight: 1.4 }}>
                        While BadgeSpoofer is running, TestCord's privacy and telemetry guards (TrafficGuard, NoTrack, GoofcordSecurity, Optimizer, WebCordHardened) are temporarily bypassed for Discord badge/science traffic and restored automatically when it finishes. Make sure Discord's "Use data to personalize my Discord experience" setting is enabled in Data &amp; Privacy. Events are sent as a launch followed by 5-minute playtime heartbeats (up to 24h per wave, with automatic direct /api/v9/science fallback). For Streaming, the spoofer genuinely goes live because Discord's RTC backend validates streams and requires at least one other user in the voice channel to credit hours. Discord may enforce server-side playtime caps and can take 24–48 hours to refresh badge tiers.
                    </Text>
                </div>
            </ModalContent>

            <ModalFooter>
                <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
                    <div style={{ display: "flex", gap: "8px" }}>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.PRIMARY}
                            look={Button.Looks.FILLED}
                            disabled={isRunning}
                            onClick={handleRefreshGames}
                        >
                            Reload Database
                        </Button>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.PRIMARY}
                            look={Button.Looks.FILLED}
                            disabled={isRunning}
                            onClick={handleClearStats}
                        >
                            Reset Stats
                        </Button>
                    </div>

                    <div style={{ display: "flex", gap: "8px" }}>
                        {isRunning ? (
                            <Button
                                color={Button.Colors.RED}
                                onClick={handleStop}
                            >
                                Stop Spoofing
                            </Button>
                        ) : (
                            <Button
                                color={Button.Colors.BRAND}
                                disabled={!!pendingJob}
                                onClick={handleStart}
                            >
                                Start Spoofing
                            </Button>
                        )}
                    </div>
                </div>
            </ModalFooter>
        </Modal>
    );
}

export function openBadgeSpooferModal() {
    openModal(props => <BadgeSpooferModal modalProps={props} />);
}
