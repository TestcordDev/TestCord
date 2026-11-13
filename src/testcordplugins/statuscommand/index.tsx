/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { DataStore } from "@api/index";
import { getUserSettingLazy } from "@api/UserSettings";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

const StatusSettings = getUserSettingLazy<string>("status", "status")!;

const MAX_TIMEOUT_CHUNK_MS = 2_000_000_000;
let activeRevertCancel: (() => void) | null = null;
let isStarted = false;
let statusCommandQueue: Promise<void> = Promise.resolve();

function clearActiveRevertTimers() {
    if (activeRevertCancel) {
        activeRevertCancel();
        activeRevertCancel = null;
    }
}

function scheduleLongTimeout(fn: () => void | Promise<void>, targetTimestampMs: number): () => void {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cancel = () => {
        cancelled = true;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };

    const step = () => {
        if (cancelled) return;
        const remaining = targetTimestampMs - Date.now();
        if (remaining <= 0) {
            if (activeRevertCancel === cancel) activeRevertCancel = null;
            void fn();
            return;
        }
        timer = setTimeout(step, Math.min(remaining, MAX_TIMEOUT_CHUNK_MS));
    };

    step();
    return cancel;
}

const parseDuration = (str: string): number | null => {
    let ms = 0;
    // Remove spaces to handle inputs like "1h 30m" -> "1h30m"
    const cleanStr = str.replace(/\s+/g, "");

    // Regex to find numbers followed by s, m, h, or d
    const regex = /(\d+)([smhd])/gi;
    let match;
    let found = false;

    while ((match = regex.exec(cleanStr)) !== null) {
        found = true;
        const value = parseInt(match[1], 10);
        const unit = match[2].toLowerCase();

        switch (unit) {
            case "s": ms += value * 1000; break;
            case "m": ms += value * 60 * 1000; break;
            case "h": ms += value * 60 * 60 * 1000; break;
            case "d": ms += value * 24 * 60 * 60 * 1000; break;
        }
    }

    return found ? ms : null;
};

interface RevertData {
    revertAt: number;
    originalStatus: string;
}

async function saveRevertData(revertAt: number, originalStatus: string) {
    const data: RevertData = { revertAt, originalStatus };
    await DataStore.set("statuscommand-revert", data);
}

async function loadRevertData(): Promise<RevertData | null> {
    return await DataStore.get("statuscommand-revert") as RevertData | null;
}

async function deleteRevertData() {
    await DataStore.del("statuscommand-revert");
}

export default definePlugin({
    id: "StatusCommand",
    name: "StatusCommand",
    description: "Set a temporary status that reverts after a set duration (e.g. /status dnd 1h)",
    tags: ["Activity", "Commands"],
    authors: [TestcordDevs.x2b, TestcordDevs.nnenaza],
    dependencies: ["UserSettingsAPI"],

    async start() {
        isStarted = true;
        clearActiveRevertTimers();

        // Check for pending revert on plugin load
        const revertData = await loadRevertData();
        if (!isStarted || !revertData) return;

        const now = Date.now();
        if (now >= revertData.revertAt) {
            // Time has already passed, revert immediately
            StatusSettings.updateSetting(revertData.originalStatus);
            await deleteRevertData();
        } else {
            // Time hasn't passed yet, schedule chunked timeout for target timestamp
            activeRevertCancel = scheduleLongTimeout(async () => {
                StatusSettings.updateSetting(revertData.originalStatus);
                await deleteRevertData();
            }, revertData.revertAt);
        }
    },

    commands: [{
        name: "status",
        description: "Set your status for a specific duration",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            {
                name: "presence",
                description: "The status to set",
                type: ApplicationCommandOptionType.STRING,
                required: true,
                choices: [
                    { name: "Online", value: "online", label: "Online" },
                    { name: "Idle", value: "idle", label: "Idle" },
                    { name: "Do Not Disturb", value: "dnd", label: "Do Not Disturb" },
                    { name: "Invisible (Offline)", value: "invisible", label: "Invisible (Offline)" }
                ]
            },
            {
                name: "duration",
                description: "Duration (e.g. 1h, 30m, 1h 30m, 900s, 2d)",
                type: ApplicationCommandOptionType.STRING,
                required: true
            }
        ],

        execute: async (args, ctx) => {
            const newStatusStr = findOption<string>(args, "presence", "").toLowerCase();
            const durationStr = findOption<string>(args, "duration", "");

            // 1. Validate and Parse Duration
            const durationMs = parseDuration(durationStr);
            if (durationMs === null || durationMs <= 0) {
                sendBotMessage(ctx.channel.id, {
                    content: `Invalid duration format: "${durationStr}".\nTry formats like: 10m, 1h, 30s, 1h 30m.`
                });
                return;
            }

            // 2. Validate status string
            const validStatuses = ["online", "idle", "dnd", "invisible"];
            if (!validStatuses.includes(newStatusStr)) {
                sendBotMessage(ctx.channel.id, { content: "Invalid status selected." });
                return;
            }

            const run = statusCommandQueue.then(async () => {
                // Serialize load → clear → update/save → schedule so overlapping commands keep one timer.
                const existingRevert = await loadRevertData();
                const hasPendingRevert = activeRevertCancel !== null || (existingRevert !== null && Date.now() < existingRevert.revertAt);
                const oldStatus = (hasPendingRevert && existingRevert?.originalStatus)
                    ? existingRevert.originalStatus
                    : (StatusSettings.getSetting() || "online");

                clearActiveRevertTimers();
                StatusSettings.updateSetting(newStatusStr);

                const revertAt = Date.now() + durationMs;
                await saveRevertData(revertAt, oldStatus);

                sendBotMessage(ctx.channel.id, {
                    content: `✅ Status set to **${newStatusStr.toUpperCase()}** for **${durationStr}**. I will revert you to **${oldStatus.toUpperCase()}** afterwards.`
                });

                activeRevertCancel = scheduleLongTimeout(async () => {
                    StatusSettings.updateSetting(oldStatus);
                    await deleteRevertData();

                    sendBotMessage(ctx.channel.id, {
                        content: `Time's up! Status reverted to **${oldStatus.toUpperCase()}**.`
                    });
                }, revertAt);
            });
            statusCommandQueue = run.catch(() => { });
            return run;
        }
    }],

    stop() {
        isStarted = false;
        clearActiveRevertTimers();
    }
});
