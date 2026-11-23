/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Toasts } from "@webpack/common";

import { openBadgeSpooferModal } from "./components/BadgeSpooferModal";
import { badgeSpooferEngine } from "./engine";
import { applyHouse, type HouseId, HOUSES } from "./hypesquad";
import { settings } from "./settings";

function formatProgress(p: { owned: boolean; current: number; threshold: number | null; unit: string | null; tier: string | null }): string {
    const unit = p.unit ? ` ${p.unit}` : "";
    const target = p.threshold != null ? `/${p.threshold}${unit}` : unit;
    return `${p.current}${target}${p.owned ? " (owned)" : ""}`;
}

const logger = new Logger("BadgeSpoofer", "#ff73fa");

export default definePlugin({
    id: "BadgeSpoofer",
    name: "BadgeSpoofer",
    description: "Farm Discord's Game Variety (games played) & Game Time (playtime) badges with real-time play sessions, track real Streaming hours with auto Go Live, and switch your real HypeSquad house.",
    authors: [TestcordDevs.sirphantom89],
    tags: ["Customisation", "Appearance", "Utility", "Commands"],
    settings,

    toolboxActions: {
        "Open Badge Spoofer": () => openBadgeSpooferModal()
    },

    flux: {
        SET_ANALYTICS_TOKEN() {
            void badgeSpooferEngine.resumePendingJob();
        }
    },

    async start() {
        await badgeSpooferEngine.init();

        const job = badgeSpooferEngine.getPendingJob();
        if (job) {
            Toasts.show({
                id: Toasts.genId(),
                message: `Badge Spoofer resuming saved run (${job.completed}/${job.games.length} games)...`,
                type: Toasts.Type.MESSAGE
            });
            void badgeSpooferEngine.resumePendingJob();
        }

        void badgeSpooferEngine.startMassSpoof(undefined, undefined, true);
    },

    stop() {
        badgeSpooferEngine.stopSpoofing();
    },

    commands: [
        {
            name: "badgespoof",
            description: "Farm playtime and games-played for the Discord Game Time and Game Variety badges in real time",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "hours",
                    description: "Real hours each game session plays before rotating (default 1)",
                    type: ApplicationCommandOptionType.NUMBER,
                    required: false,
                },
                {
                    name: "games",
                    description: "Total games to farm this run (default 25)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false,
                },
                {
                    name: "concurrency",
                    description: "Games played simultaneously, 1-10 (default 5)",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: false,
                },
                {
                    name: "streamhours",
                    description: "Real hours to Go Live stream (default 0 = off)",
                    type: ApplicationCommandOptionType.NUMBER,
                    required: false,
                },
                {
                    name: "fingerprint",
                    description: "Optional custom executable_fingerprint for Games-Played badge",
                    type: ApplicationCommandOptionType.STRING,
                    required: false,
                }
            ],
            execute: async (options, { channel }) => {
                if (badgeSpooferEngine.getIsRunning()) {
                    sendBotMessage(channel.id, {
                        content: "Badge Spoofer is already running. Use `/badgespoof-stop` to cancel."
                    });
                    return;
                }

                if (badgeSpooferEngine.hasPendingJob()) {
                    sendBotMessage(channel.id, {
                        content: "A saved Badge Spoofer run is pending and will resume automatically. Use `/badgespoof-stop` to discard it before starting a new run."
                    });
                    return;
                }

                const hours = findOption(options, "hours", settings.store.sessionHours || 1);
                const games = findOption(options, "games", undefined);
                const concurrency = findOption(options, "concurrency", settings.store.concurrency || 5);
                const streamHours = findOption(options, "streamhours", 0);
                const fingerprint = findOption(options, "fingerprint", settings.store.customFingerprint || undefined);

                sendBotMessage(channel.id, {
                    content: `Starting Badge Spoofer: **${games || 25}** games, **${hours}h** real play each, **${concurrency}** sessions in parallel${streamHours > 0 ? `, **${streamHours}h** real Go Live stream` : ""}. Check real progress with \`/badgespoof-status\`.`
                });

                Toasts.show({
                    id: Toasts.genId(),
                    message: `Badge Spoofer launched (${hours}h per game, real time)...`,
                    type: Toasts.Type.MESSAGE
                });

                badgeSpooferEngine.startSpoofing({
                    hours,
                    count: games || 25,
                    concurrency,
                    streamHours,
                    fingerprint,
                    onProgress: progress => {
                        if (!progress.isRunning && progress.total > 0) {
                            Toasts.show({
                                id: Toasts.genId(),
                                message: `Badge Spoofer Finished: ${progress.sent} games played!`,
                                type: Toasts.Type.SUCCESS
                            });
                        }
                    }
                });
            }
        },
        {
            name: "hypesquad",
            description: "Switch your real HypeSquad house or remove your badge",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "house",
                    description: "Which HypeSquad house to join",
                    type: ApplicationCommandOptionType.INTEGER,
                    required: true,
                    choices: [
                        { label: "Remove Badge (Leave)", value: "0", name: "Remove Badge (Leave)" },
                        ...HOUSES.map(h => ({ label: `House ${h.name}`, value: String(h.id), name: `House ${h.name}` }))
                    ]
                }
            ],
            execute: async (args, { channel }) => {
                const houseId = parseInt(args[0].value, 10) as HouseId;
                const ok = await applyHouse(houseId);
                if (ok) {
                    sendBotMessage(channel.id, {
                        content: `HypeSquad updated${houseId === 0 ? ", badge removed" : ""}. Reload Discord (Ctrl+R) to see the change.`
                    });
                }
            }
        },
        {
            name: "badgespoof-dashboard",
            description: "Open the interactive Badge Spoofer dashboard modal",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: () => {
                openBadgeSpooferModal();
            }
        },
        {
            name: "badgespoof-status",
            description: "View spoofer stats and your real Discord badge progress",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: async (_, { channel }) => {
                const stats = await badgeSpooferEngine.loadStats();
                const games = await badgeSpooferEngine.loadGames();
                const running = badgeSpooferEngine.getIsRunning();
                const pending = badgeSpooferEngine.getPendingJob();

                let server;
                try {
                    server = await badgeSpooferEngine.fetchServerProgress();
                } catch {
                    server = null;
                }

                const lines = [
                    "**Discord Badge Spoofer Status**",
                    `• Running: ${running ? `Yes (${badgeSpooferEngine.getActiveSessions()} sessions live)` : pending ? "Paused (resumes automatically)" : "Idle"}`,
                    `• Saved Run: ${pending ? `${pending.completed}/${pending.games.length} games (${pending.sessionHours}h real play each)` : "None"}`,
                    `• Sessions finished: \`${stats.totalGamesClaimed.toLocaleString()}\``,
                    `• Playtime farmed: \`${Math.round(stats.totalHoursClaimed).toLocaleString()} hours\``,
                    `• Streamed (real, tracked): \`${stats.totalStreamHoursClaimed.toFixed(1)} hours\``,
                    `• Available in Database: \`${games.length.toLocaleString()} games\``
                ];

                if (server) {
                    lines.push(
                        "",
                        "**Server-credited progress**",
                        `• Game Variety: \`${formatProgress(server.variety)}\``,
                        `• Game Time: \`${formatProgress(server.time)}\``,
                        `• Streaming: \`${formatProgress(server.streaming)}\``
                    );
                } else {
                    lines.push("", "Could not read server badge progress.");
                }

                sendBotMessage(channel.id, { content: lines.join("\n") });
            }
        },
        {
            name: "badgespoof-mass",
            description: "Credit every game in the database at once (opens all games, closes them after 30 real minutes)",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "action",
                    description: "Start or stop the mass run",
                    type: ApplicationCommandOptionType.STRING,
                    required: true,
                    choices: [
                        { label: "Start", value: "start", name: "Start" },
                        { label: "Stop", value: "stop", name: "Stop" },
                        { label: "Status", value: "status", name: "Status" }
                    ]
                }
            ],
            execute: async (args, { channel }) => {
                const action: string = findOption(args, "action", "status");

                if (action === "stop") {
                    badgeSpooferEngine.cancelMassSpoof();
                    sendBotMessage(channel.id, { content: "Mass spoof stopping. Progress is saved and resumes on next start." });
                    return;
                }

                if (action === "status") {
                    const state = badgeSpooferEngine.getMassState();
                    sendBotMessage(channel.id, {
                        content: state
                            ? `Mass spoof: phase **${state.phase}**, ${state.index} processed, ${state.creditedGames} games credited, ~${Math.round(state.creditedSeconds / 3600)}h playtime.`
                            : "No mass spoof has run."
                    });
                    return;
                }

                if (badgeSpooferEngine.getMassRunning()) {
                    sendBotMessage(channel.id, { content: "Mass spoof is already running. Use `/badgespoof-mass action:Status` to check progress." });
                    return;
                }

                sendBotMessage(channel.id, { content: "Mass spoof started: opening every game in the database now, closing them after 30 real minutes. Each game credits up to 30 minutes of playtime (the server caps and validates durations against real time)." });
                void badgeSpooferEngine.startMassSpoof(
                    p => {
                        if (p.done >= p.total && p.phase === "close") {
                            Toasts.show({ id: Toasts.genId(), message: `Mass spoof done: ${p.creditedGames} games, ~${p.creditedHours}h credited!`, type: Toasts.Type.SUCCESS });
                        }
                    },
                    log => logger.info(`[mass] ${log.message}`)
                );
            }
        },
        {
            name: "badgespoof-stop",
            description: "Stop the currently running Badge Spoofer task",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute: async (_, { channel }) => {
                const running = badgeSpooferEngine.getIsRunning();
                const pending = badgeSpooferEngine.hasPendingJob();

                if (!running && !pending) {
                    sendBotMessage(channel.id, { content: "Badge Spoofer is not currently running." });
                    return;
                }

                await badgeSpooferEngine.cancelSpoofing();
                sendBotMessage(channel.id, {
                    content: running ? "Badge Spoofer stopped." : "Saved Badge Spoofer run discarded."
                });
            }
        }
    ]
});
