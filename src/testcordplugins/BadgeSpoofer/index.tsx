/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { TestcordDevs } from "@utils/constants";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { Toasts } from "@webpack/common";

import { openBadgeSpooferModal } from "./components/BadgeSpooferModal";
import { badgeSpooferEngine } from "./engine";
import { applyHouse, type HouseId, HOUSES } from "./hypesquad";
import { settings } from "./settings";
import managedStyle from "./styles.css?managed";

let cancelDeferredInit: (() => void) | null = null;

export default definePlugin({
    managedStyle,
    id: "BadgeSpoofer",
    name: "BadgeSpoofer",
    description: "Discord profile badge farmer: Game Variety (Games Played) & Game Time (Playtime) via Discord's telemetry pipeline (automatically bypassing TestCord privacy/security guards while active). Also auto-stream for real Streaming hours and switch your real HypeSquad house.",
    authors: [TestcordDevs.sirphantom89],
    tags: ["Customisation", "Appearance", "Utility", "Commands"],
    requiresRestart: true,
    settings,

    toolboxActions: {
        "Open Badge Spoofer": () => openBadgeSpooferModal()
    },

    start() {
        cancelDeferredInit = runAfterFirstRender(() => {
            cancelDeferredInit = null;
            void badgeSpooferEngine.init().then(ok => {
                if (!ok) return;
                const job = badgeSpooferEngine.getPendingJob();
                if (job) {
                    Toasts.show({
                        id: Toasts.genId(),
                        message: `Badge Spoofer restoring saved run (${job.nextIndex}/${job.games.length} games)...`,
                        type: Toasts.Type.MESSAGE
                    });
                    badgeSpooferEngine.scheduleResume();
                }
            });
        }, { delayMs: 300 });
    },

    stop() {
        cancelDeferredInit?.();
        cancelDeferredInit = null;
        badgeSpooferEngine.stopSpoofing();
    },

    commands: [
        {
            name: "badgespoof",
            description: "Farm playtime and games-played for the Discord Game Time and Game Variety badges",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "hours",
                    description: "Claimed playtime per game, capped at 24 (e.g. 1, 8, 24)",
                    type: ApplicationCommandOptionType.NUMBER,
                    required: false,
                },
                {
                    name: "games",
                    description: "Number of games to farm (leave blank for 25)",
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
                        content: "A saved Badge Spoofer run is pending and will resume automatically. Use `/badgespoof-stop` to discard it before starting a new run."
                    });
                    return;
                }

                const hours = findOption(options, "hours", settings.store.defaultHours || 24);
                const games = findOption(options, "games", undefined);
                const fingerprint = findOption(options, "fingerprint", settings.store.customFingerprint || undefined);

                sendBotMessage(channel.id, {
                    content: `Starting Badge Spoofer: **${games || 25}** games with up to **${hours}h** claimed play each. Check real progress with \`/badgespoof-status\`.`
                });

                Toasts.show({
                    id: Toasts.genId(),
                    message: `Badge Spoofer launched (${hours}h per game)...`,
                    type: Toasts.Type.MESSAGE
                });

                badgeSpooferEngine.startSpoofing({
                    hours,
                    count: games || 25,
                    batchSize: settings.store.batchSize || 3,
                    batchDelay: settings.store.batchDelay || 90_000,
                    fingerprint,
                    onProgress: progress => {
                        if (!progress.isRunning) {
                            Toasts.show({
                                id: Toasts.genId(),
                                message: `Badge Spoofer Finished: ${progress.sent} games claimed!`,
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

                let server: Awaited<ReturnType<typeof badgeSpooferEngine.fetchServerProgress>> | null = null;
                try {
                    server = await badgeSpooferEngine.fetchServerProgress();
                } catch {
                    server = null;
                }

                const lines = [
                    "**Discord Badge Spoofer Status**",
                    `• Running: ${running ? "Yes (Active)" : pending ? "Paused (resumes automatically)" : "Idle"}`,
                    `• Saved Run: ${pending ? `${pending.nextIndex}/${pending.games.length} games (${pending.options.hours}h play each)` : "None"}`,
                    `• Games sent: \`${stats.totalGamesClaimed.toLocaleString()}\``,
                    `• Playtime claimed: \`${Math.round(stats.totalHoursClaimed).toLocaleString()} hours\``,
                    `• Streamed (real, tracked): \`${stats.totalStreamHoursClaimed.toFixed(1)} hours\``,
                    `• Available in Database: \`${games.length.toLocaleString()} games\``
                ];

                if (server) {
                    lines.push(
                        "",
                        "**Server-credited progress**",
                        `• Game Variety: \`${server.gameVarietyLabel ?? `${server.games} games`}\``,
                        `• Game Time: \`${server.gameTimeLabel ?? `${server.hours} hours`}\``,
                        `• Streaming: \`${server.streamingLabel ?? `${server.streamHours} hours`}\``
                    );
                } else {
                    lines.push("", "Could not read server badge progress.");
                }

                sendBotMessage(channel.id, { content: lines.join("\n") });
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
