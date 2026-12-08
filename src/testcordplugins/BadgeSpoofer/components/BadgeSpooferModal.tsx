/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalContent, ModalFooter, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { findByCode } from "@webpack";
import { Button, Forms, Modal, React, SelectedChannelStore, showToast, Text, TextInput, Toasts, useEffect, useRef, useState } from "@webpack/common";

import { badgeSpooferEngine } from "../engine";
import { HypeSquadPicker } from "../hypesquad";
import { settings } from "../settings";
import type { ServerProgress, SpoofJob, SpoofLog, SpoofProgress } from "../types";

export function BadgeSpooferModal({ modalProps }: { modalProps: RenderModalProps }) {
    const [hours, setHours] = useState(() => String(settings.store.sessionHours ?? 1));
    const [gameCount, setGameCount] = useState("all");
    const [concurrency, setConcurrency] = useState(() => String(settings.store.concurrency ?? 5));
    const [fingerprint, setFingerprint] = useState(() => settings.store.customFingerprint || "");
    const [stats, setStats] = useState(() => badgeSpooferEngine.getStats());
    const [totalAvailableGames, setTotalAvailableGames] = useState(0);
    const [isRunning, setIsRunning] = useState(() => badgeSpooferEngine.getIsRunning());
    const [pendingJob, setPendingJob] = useState<SpoofJob | null>(null);
    const [progress, setProgress] = useState<SpoofProgress | null>(null);
    const [logs, setLogs] = useState<SpoofLog[]>(() => [
        {
            id: "init",
            timestamp: Date.now(),
            type: "info",
            message: "Badge Spoofer ready. Screen sharing starts only when you choose a source in Discord."
        }
    ]);

    const logsEndRef = useRef<HTMLDivElement>(null);
    const [serverProgress, setServerProgress] = useState<ServerProgress | null>(null);

    const openScreenShare = async () => {
        if (!SelectedChannelStore.getVoiceChannelId()) {
            showToast("Join a voice call before sharing your screen.");
            return;
        }
        if (IS_DISCORD_DESKTOP) {
            try {
                const openPicker = findByCode(/^(?:async )?(?:function\s*\i?\s*)?\(\{[^{}]{0,200}\ballowOneClickGoLive:\i[=,}]/, "appContext");
                if (typeof openPicker === "function") {
                    await openPicker({ allowOneClickGoLive: false, appContext: "APP", pid: null });
                    return;
                }
            } catch {
                // Discord's picker action differs across builds. Leave capture to the native button.
            }
        }
        modalProps.onClose();
        showToast("Use Discord's Share Your Screen button in the voice call.");
    };

    const refreshServerProgress = async () => {
        setStats(badgeSpooferEngine.getStats());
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

            const saved = await badgeSpooferEngine.loadCheckpoint();
            setPendingJob(saved);
            if (saved) {
                const running = badgeSpooferEngine.getIsRunning();
                setIsRunning(running);
                setProgress({
                    total: saved.games.length,
                    sent: saved.completed,
                    hours: saved.sessionHours,
                    activeSessions: badgeSpooferEngine.getActiveSessions(),
                    isRunning: running,
                    status: running
                        ? "Run active."
                        : `${saved.incomplete ? "Ended early" : "Saved checkpoint"}: ${saved.completed}/${saved.games.length} sessions finished locally.`
                });
            }

            void refreshServerProgress();
            const games = await badgeSpooferEngine.loadGames();
            setTotalAvailableGames(games.length);
        })();
    }, []);

    useEffect(() => {
        logsEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [logs]);

    const handleProgress = (next: SpoofProgress) => {
        setProgress(next);
        setIsRunning(next.isRunning);
        setStats(badgeSpooferEngine.getStats());
        if (!next.isRunning) setPendingJob(badgeSpooferEngine.getPendingJob());
    };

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
        const parsedConcurrency = Math.min(Math.max(1, Math.floor(Number(concurrency) || 5)), 10);

        setIsRunning(true);
        setPendingJob(null);
        badgeSpooferEngine.setFingerprint(fingerprint);

        await badgeSpooferEngine.startSpoofing({
            count: parsedCount,
            hours: parsedHours,
            concurrency: parsedConcurrency,
            fingerprint: fingerprint.trim() || undefined,
            onProgress: handleProgress,
            onLog: log => {
                setLogs(prev => [...prev.slice(-150), log]);
            }
        });

        setIsRunning(badgeSpooferEngine.getIsRunning());
        setPendingJob(badgeSpooferEngine.getPendingJob());
        setStats(badgeSpooferEngine.getStats());
    };

    const handleStop = async () => {
        const running = badgeSpooferEngine.getIsRunning();
        const cleared = await badgeSpooferEngine.cancelSpoofing();
        setIsRunning(badgeSpooferEngine.getIsRunning());
        setPendingJob(badgeSpooferEngine.getPendingJob());
        if (cleared) setProgress(null);
        showToast(cleared
            ? running ? "Run stopped." : "Saved checkpoint discarded."
            : "Could not discard the saved checkpoint. It is still available in the dashboard.");
    };

    const handleResume = async () => {
        setIsRunning(true);
        const resumed = await badgeSpooferEngine.resumePendingJob(
            log => setLogs(prev => [...prev.slice(-150), log]),
            handleProgress
        );
        const saved = badgeSpooferEngine.getPendingJob();
        setIsRunning(badgeSpooferEngine.getIsRunning());
        setPendingJob(saved);
        setStats(badgeSpooferEngine.getStats());
        showToast(resumed ? "Saved run resumed." : saved ? "The run is still paused. Check the log." : "No saved run to resume.");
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
            subtitle="Game runs, screen sharing, and Discord badge progress"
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
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>SESSIONS DONE (LOCAL)</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{stats.totalGamesClaimed.toLocaleString()}</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>PLAYTIME (LOCAL)</Forms.FormTitle>
                        <Text variant="heading-md/bold" color="header-primary">{Math.round(stats.totalHoursClaimed).toLocaleString()}h</Text>
                    </div>
                    <div>
                        <Forms.FormTitle tag="h5" style={{ margin: 0, marginBottom: "4px", fontSize: "11px" }}>STREAM TIME (LOCAL)</Forms.FormTitle>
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
                            <Text variant="text-sm/semibold" color="header-primary">
                                {pendingJob.incomplete ? "Run ended early" : "Saved checkpoint"}
                            </Text>
                            <Text variant="text-xs/normal" color="text-muted">
                                {pendingJob.completed}/{pendingJob.games.length} sessions finished locally.
                                {pendingJob.incomplete ? " This checkpoint is kept for review." : ""}
                            </Text>
                        </div>
                        <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
                            {!pendingJob.incomplete && pendingJob.completed < pendingJob.games.length && (
                                <Button size={Button.Sizes.SMALL} color={Button.Colors.BRAND} onClick={handleResume}>
                                    Resume
                                </Button>
                            )}
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.RED} onClick={handleStop}>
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
                            <Forms.FormTitle tag="h5">SCREEN SHARING</Forms.FormTitle>
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={openScreenShare}>
                                Open Screen Share
                            </Button>
                            <Forms.FormText style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "4px" }}>
                                Join a voice call, then choose a window or screen in Discord.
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
                        Screen sharing starts only after you choose a source in Discord; the spoofer never automatically streams. Local stream estimates are not server-credited progress. Check Server-Credited Progress for what Discord has counted.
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
