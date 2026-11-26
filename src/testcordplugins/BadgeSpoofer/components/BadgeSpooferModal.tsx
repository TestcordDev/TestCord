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
    const [hours, setHours] = useState(String(settings.store.sessionHours ?? 1));
    const [streamHours, setStreamHours] = useState(String(settings.store.defaultStreamHours ?? 2));
    const [gameCount, setGameCount] = useState("all");
    const [concurrency, setConcurrency] = useState(String(settings.store.concurrency ?? 5));
    const [fingerprint, setFingerprint] = useState("");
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
            message: "Badge Spoofer ready. Plays games in real time, tracks streamed hours, and switches HypeSquad houses."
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
            setFingerprint(currentStats.fingerprint || "");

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
                    sent: saved.completed,
                    hours: saved.sessionHours,
                    streamHours: saved.streamHours,
                    activeSessions: 0,
                    isRunning: running,
                    status: running
                        ? "Resuming saved run..."
                        : `Paused at ${saved.completed}/${saved.games.length}.`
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

        const parsedCount = !gameCount.trim() || gameCount.trim().toLowerCase() === "all"
            ? totalAvailableGames
            : Math.min(Math.max(1, Math.floor(Number(gameCount) || 1)), totalAvailableGames);
        const parsedHours = Math.min(Math.max(0.25, Number(hours) || 1), 24);
        const parsedConcurrency = Math.min(Math.max(1, Number(concurrency) || 5), 10);
        const parsedStreamHours = Math.max(0, Number(streamHours) || 0);

        setIsRunning(true);
        setPendingJob(null);
        badgeSpooferEngine.setFingerprint(fingerprint);

        await badgeSpooferEngine.startSpoofing({
            count: parsedCount,
            hours: parsedHours,
            streamHours: parsedStreamHours,
            concurrency: parsedConcurrency,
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

        setIsRunning(badgeSpooferEngine.getIsRunning());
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
        await badgeSpooferEngine.resumePendingJob(
            log => setLogs(prev => [...prev.slice(-150), log]),
            p => {
                setProgress(p);
                setIsRunning(p.isRunning);
                setStats(badgeSpooferEngine.getStats());
            }
        );

        setIsRunning(badgeSpooferEngine.getIsRunning());
        setPendingJob(badgeSpooferEngine.getPendingJob());
        setStats(badgeSpooferEngine.getStats());

        Toasts.show({
            id: Toasts.genId(),
            message: badgeSpooferEngine.getIsRunning() ? "Saved run resumed." : "No saved run to resume.",
            type: Toasts.Type.MESSAGE
        });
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

    const formatBadge = (p: ServerProgress["variety"]) =>
        p.threshold != null ? `${p.current}/${p.threshold}${p.unit ? ` ${p.unit}` : ""}` : `${p.current}${p.unit ? ` ${p.unit}` : ""}`;

    return (
            <Modal
            {...modalProps}
            size="md"
            title="Discord Badge Spoofer"
            subtitle="Farm Game Variety (Games Played) & Game Time (Playtime) in real time, track real Streaming hours"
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
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>SESSIONS DONE</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{stats.totalGamesClaimed.toLocaleString()}</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>HOURS PLAYED</Forms.FormTitle>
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
                                {pendingJob.completed}/{pendingJob.games.length} games finished. It resumes automatically after a restart.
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
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                        <div>
                            <Forms.FormTitle tag="h5">SESSION HOURS</Forms.FormTitle>
                            <TextInput
                                type="number"
                                disabled={isRunning}
                                value={hours}
                                onChange={setHours}
                                placeholder="1"
                            />
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Real hours each game plays before rotating
                            </Forms.FormText>
                        </div>

                        <div>
                            <Forms.FormTitle tag="h5">CONCURRENT GAMES</Forms.FormTitle>
                            <TextInput
                                type="number"
                                disabled={isRunning}
                                value={concurrency}
                                onChange={setConcurrency}
                                placeholder="5"
                            />
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Games played at the same time (1-10)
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
                                Auto streams your screen in an empty voice channel for this many hours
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
                                Total games to farm this run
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
                                <Text variant="text-sm/semibold" color="header-primary">{formatBadge(serverProgress.variety)}</Text>
                            </div>
                            <div>
                                <Text variant="text-xs/medium" color="text-muted">Game Time</Text>
                                <Text variant="text-sm/semibold" color="header-primary">{formatBadge(serverProgress.time)}</Text>
                            </div>
                            <div>
                                <Text variant="text-xs/medium" color="text-muted">Streaming</Text>
                                <Text variant="text-sm/semibold" color="header-primary">{formatBadge(serverProgress.streaming)}</Text>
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
                        Sessions play out in real time exactly like the desktop client: a launch event, then playtime heartbeats every 5 minutes crediting the time that actually elapsed. Backfilled bursts claiming more playtime than elapsed get discarded by Discord's backend, which is why this runs as a background farmer instead of finishing instantly. Events are delivered through TestCord's main-process science passthrough, since renderer analytics get dropped. For Streaming, the spoofer really goes live (preferably in an empty voice channel of a server you own, since your screen is genuinely broadcast) because Discord only credits streams its RTC backend actually saw. Progress is saved continuously and resumes after a restart. Badge tiers refresh on Discord's backend within a few hours.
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
