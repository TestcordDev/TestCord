/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Toasts } from "@webpack/common";

import { openBadgeSpooferModal } from "./components/BadgeSpooferModal";
import { badgeSpooferEngine } from "./engine";
import { applyHouse, type HouseId, HOUSES } from "./hypesquad";
import { settings } from "./settings";
import managedStyle from "./styles.css?managed";

function formatProgress(p: { owned: boolean; current: number; threshold: number | null; unit: string | null; tier: string | null }): string {
    const unit = p.unit ? ` ${p.unit}` : "";
    const target = p.threshold != null ? `/${p.threshold}${unit}` : unit;
    return `${p.current}${target}${p.owned ? " (owned)" : ""}`;
}

const logger = new Logger("BadgeSpoofer", "#ff73fa");

export default definePlugin({
    managedStyle,
    id: "BadgeSpoofer",
    name: "BadgeSpoofer",
    description: "Manage game badge runs, view streaming progress, and change your HypeSquad house.",
    authors: [TestcordDevs.sirphantom89],
    tags: ["Customisation", "Appearance", "Utility", "Commands"],
    requiresRestart: true,
    settings,

    toolboxActions: {
        "Open Badge Spoofer": () => openBadgeSpooferModal()
    },

    async start() {
        await badgeSpooferEngine.init();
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
                        content: "A checkpoint is already saved. Review it in the dashboard or discard it with `/badgespoof-stop`."
                    });
                    return;
                }

                const hours = findOption(options, "hours", settings.store.sessionHours || 1);
                const games = findOption(options, "games", undefined);
                const concurrency = findOption(options, "concurrency", settings.store.concurrency || 5);
                const fingerprint = findOption(options, "fingerprint", settings.store.customFingerprint || undefined);

                sendBotMessage(channel.id, {
                    content: `Starting Badge Spoofer: **${games || 25}** games, **${hours}h** real play each, **${concurrency}** sessions in parallel. Check real progress with \`/badgespoof-status\`.`
                });

                Toasts.show({
                    id: Toasts.genId(),
                    message: "Badge Spoofer is preparing the run…",
                    type: Toasts.Type.MESSAGE
                });

                badgeSpooferEngine.startSpoofing({
                    hours,
                    count: games || 25,
                    concurrency,
                    fingerprint,
                    onProgress: progress => {
                        if (!progress.isRunning) {
                            Toasts.show({
                                id: Toasts.genId(),
                                message: progress.status,
                                type: Toasts.Type.MESSAGE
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

                let server: Awaited<ReturnType<typeof badgeSpooferEngine.fetchServerProgress>> | null = null;
                try {
                    server = await badgeSpooferEngine.fetchServerProgress();
                } catch {
                    server = null;
                }

                const lines = [
                    "**Discord Badge Spoofer Status**",
                    `• Running: ${running ? `Yes (${badgeSpooferEngine.getActiveSessions()} sessions live)` : pending ? pending.incomplete ? "Ended early" : "Checkpoint saved" : "Idle"}`,
                    `• Saved Run: ${pending ? `${pending.completed}/${pending.games.length} games (${pending.sessionHours}h real play each)` : "None"}`,
                    `• Sessions finished: \`${stats.totalGamesClaimed.toLocaleString()}\``,
                    `• Playtime (local): \`${Math.round(stats.totalHoursClaimed).toLocaleString()} hours\``,
                    `• Stream time (local estimate): \`${stats.totalStreamHoursClaimed.toFixed(1)} hours\``,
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
                    sendBotMessage(channel.id, { content: "Mass spoof stopping. Resume saved progress explicitly with this command." });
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
                const massRunning = badgeSpooferEngine.getMassRunning();

                if (!running && !pending && !massRunning) {
                    sendBotMessage(channel.id, { content: "Badge Spoofer is not currently running." });
                    return;
                }

                const discard = badgeSpooferEngine.cancelSpoofing();
                badgeSpooferEngine.cancelMassSpoof();
                const cleared = await discard;
                const status = !cleared ? "Stopped, but could not discard the saved checkpoint."
                    : massRunning ? "Mass run stop requested. Requests already in flight may finish."
                        : running ? "Badge Spoofer stopped." : "Saved Badge Spoofer run discarded.";
                sendBotMessage(channel.id, { content: status });
            }
        }
    ]
});
