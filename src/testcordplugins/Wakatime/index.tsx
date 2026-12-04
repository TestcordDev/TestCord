/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";

const Native = IS_DISCORD_DESKTOP ? VencordNative.pluginHelpers.Wakatime as PluginNative<typeof import("./native")> : undefined;
let running = false;
let inFlight = false;

const settings = definePluginSettings({
    sendHeartbeats: {
        type: OptionType.BOOLEAN,
        description: "Send WakaTime heartbeats using your own API key.",
        default: false,
        onChange(value) {
            if (!value) void Native?.cancel().catch(() => undefined);
        }
    },
    apiKey: {
        type: OptionType.STRING,
        description: "Your own WakaTime API key (starts with waka_). Leave empty to disable requests.",
        default: "",
        isValid: (value: string) => {
            if (value && !value.startsWith("waka_")) return "Invalid key: use your own WakaTime API key starting with waka_.";
            return true;
        },
    },
    debug: {
        type: OptionType.BOOLEAN,
        description: "Enable debug logging",
        default: false,
    },
    machineName: {
        type: OptionType.STRING,
        description: "Machine name sent with heartbeats",
        default: "TestCord User",
    },
    projectName: {
        type: OptionType.STRING,
        description: "Project name sent with heartbeats",
        default: "Discord",
    },
});

async function sendHeartbeat() {
    const { sendHeartbeats, apiKey, debug, machineName, projectName } = settings.store;
    if (!running || inFlight || !sendHeartbeats || !apiKey) return;
    if (!Native) {
        console.warn("WakaTime heartbeats require the desktop native helper.");
        return;
    }
    inFlight = true;
    try {
        await Native.heartbeat(apiKey, machineName, projectName);
        if (debug && running) console.log("WakaTime heartbeat sent.");
    } catch (error) {
        if (running) console.warn("WakaTime heartbeat failed", error instanceof Error ? error.message : "Network request failed");
    } finally {
        inFlight = false;
    }
}

export default definePlugin({
    name: "Wakatime",
    description: "Fully automatic code stats via WakaTime (opt-in with your own API key)",
    authors: [
        { name: "Neon", id: 566766267046821888n },
        { name: "thororen", id: 848339671629299742n }
    ],
    enabledByDefault: false,
    settings,
    sendHeartbeat,
    updateInterval: undefined as ReturnType<typeof setInterval> | undefined,
    start() {
        if (running) return;
        running = true;
        if (Native) this.updateInterval = setInterval(() => { void this.sendHeartbeat(); }, 120000);
    },
    stop() {
        running = false;
        if (this.updateInterval) clearInterval(this.updateInterval);
        this.updateInterval = undefined;
        void Native?.cancel().catch(() => undefined);
    }
});
