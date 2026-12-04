/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { FluxDispatcher } from "@webpack/common";

const Native = IS_DISCORD_DESKTOP
    ? VencordNative.pluginHelpers.PowerSync as PluginNative<typeof import("./native")>
    : null;
const RunningGameStore = findByPropsLazy("getRunningGames");

const STANDARDS = {
    BALANCED: "381b4222-f694-41f0-9685-ff5bb260df2e",
    HIGH_PERF: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
    POWER_SAVER: "a1841308-3541-4fab-bc81-f71556f20b4a"
} as const;

const settings = definePluginSettings({
    planMode: {
        description: "Select power plan for gaming",
        type: OptionType.SELECT,
        options: [
            { label: "High Performance", value: STANDARDS.HIGH_PERF, default: true },
            { label: "Balanced", value: STANDARDS.BALANCED },
            { label: "Power Saver", value: STANDARDS.POWER_SAVER },
            { label: "Custom (GUID)", value: "custom" }
        ],
        default: STANDARDS.HIGH_PERF
    },
    customGuid: {
        description: "Your custom GUID (if 'Custom' is selected)",
        type: OptionType.STRING,
        default: ""
    },
    blacklist: {
        description: "Ignored processes - comma-separated, e.g: spotify.exe, code.exe",
        type: OptionType.STRING,
        default: "spotify.exe, chrome.exe"
    },
    onlyOnAC: {
        description: "Only switch plan when plugged into AC power (laptops)",
        type: OptionType.BOOLEAN,
        default: false
    },
    restorePrevious: {
        description: "Restore previous plan when game closes",
        type: OptionType.BOOLEAN,
        default: true
    }
});

const state = {
    isBoosted: false,
    originalPlan: null as string | null,
    activeGames: new Set<string>(),
    startTimer: null as ReturnType<typeof setTimeout> | null
};

function resolveGuid(raw: unknown): string {
    if (typeof raw === "string") return raw;
    if (typeof raw === "object" && raw !== null && "value" in raw) return String((raw as { value: unknown; }).value ?? "");
    return String(raw ?? "");
}

// Serialise plan changes: RUNNING_GAMES_CHANGE bursts can otherwise interleave
// getActivePlan/setPowerPlan and leave isBoosted out of sync with the real plan.
let desiredGameRunning = false;
let powerPlanQueue: Promise<void> = Promise.resolve();

function updatePowerPlan(isGameRunning: boolean) {
    desiredGameRunning = isGameRunning;
    if (!Native) return;

    powerPlanQueue = powerPlanQueue.then(async () => {
        if (desiredGameRunning && !state.isBoosted) {
            if (settings.store.onlyOnAC && !await Native.isOnACPower()) return;

            state.originalPlan = await Native.getActivePlan();
            if (settings.store.restorePrevious && !state.originalPlan) {
                console.error("[PowerSync] Could not read the current plan; skipping plan change.");
                return;
            }

            const mode = resolveGuid(settings.store.planMode);
            const target = mode === "custom" ? resolveGuid(settings.store.customGuid) : mode;
            if (!target || (mode === "custom" && !/^[\da-f-]{36}$/i.test(target))) return;

            const error = await Native.setPowerPlan(target);
            if (error === null) state.isBoosted = true;
            else console.error("[PowerSync] Failed to switch plan:", error);
        } else if (!desiredGameRunning && state.isBoosted) {
            if (settings.store.restorePrevious && state.originalPlan) {
                const error = await Native.setPowerPlan(state.originalPlan);
                if (error !== null) console.error("[PowerSync] Failed to restore plan:", error);
            }
            state.isBoosted = false;
            state.originalPlan = null;
        }
    }).catch(error => console.error("[PowerSync] Power plan update failed:", error));
}

function isBlacklisted(game: any): boolean {
    const blacklist = settings.store.blacklist.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
    const displayName = String(game.name ?? "").toLowerCase();
    const exeName = String(game.exeName ?? "").toLowerCase();
    return blacklist.some(name => displayName.includes(name) || exeName.includes(name));
}

function handleGamesChange(event: { games?: Array<{ id: string; name?: string; exeName?: string; }>; }) {
    state.activeGames.clear();
    for (const game of event.games ?? []) {
        if (!isBlacklisted(game)) state.activeGames.add(game.id);
    }
    updatePowerPlan(state.activeGames.size > 0);
}

export default definePlugin({
    name: "PowerSync",
    description: "Automatically switches Windows power plans when a game is detected.",
    authors: [{ name: "unclide", id: 395504896817758210n }],
    tags: ["Utility", "Developers"],
    enabledByDefault: false,
    settings,

    start() {
        state.activeGames.clear();
        FluxDispatcher.subscribe("RUNNING_GAMES_CHANGE", handleGamesChange);
        state.startTimer = setTimeout(() => {
            state.startTimer = null;
            const currentGames = RunningGameStore?.getRunningGames?.() ?? [];
            for (const game of currentGames) {
                if (!isBlacklisted(game)) state.activeGames.add(game.id);
            }
            updatePowerPlan(state.activeGames.size > 0);
        }, 1000);
    },

    stop() {
        if (state.startTimer) clearTimeout(state.startTimer);
        state.startTimer = null;
        FluxDispatcher.unsubscribe("RUNNING_GAMES_CHANGE", handleGamesChange);
        state.activeGames.clear();
        updatePowerPlan(false);
    }
});
