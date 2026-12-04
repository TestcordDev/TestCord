/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { resetIdleTimer } from "./idleLock";

export const settings = definePluginSettings({
    relockOnLeave: {
        type: OptionType.BOOLEAN,
        description: "Relock a protected chat when you leave it. Unlocked access otherwise lasts until you lock it or stop the plugin.",
        default: true
    },
    idleSeconds: {
        type: OptionType.NUMBER,
        description: "Idle timeout in seconds for chats opted in through the Password Protect menu. No chat opts in automatically.",
        default: 300,
        isValid: value => typeof value === "number" && Number.isFinite(value) && value >= 5 && value <= 86400 || "Choose 5 to 86400 seconds.",
        onChange: () => resetIdleTimer()
    },
    backgroundImage: {
        type: OptionType.STRING,
        description: "Optional HTTPS image for the locked chat background. External images contact their image host.",
        default: "",
        isValid: value => {
            if (value === "") return true;
            if (typeof value !== "string") return "Use an HTTPS image URL.";
            try { return value.length <= 4096 && new URL(value).protocol === "https:" || "Use an HTTPS image URL of at most 4096 characters."; }
            catch { return "Use an HTTPS image URL."; }
        }
    },
    blur: {
        type: OptionType.SLIDER,
        description: "Blur strength for locked content and the custom background.",
        markers: [0, 8, 16, 24, 32, 40],
        default: 24,
        stickToMarkers: false
    }
}).withPrivateSettings<{ idleChannels?: Record<string, boolean>; }>();

export function isIdleLockEnabled(channelId: string) { return settings.store.idleChannels?.[channelId] === true; }
export function toggleIdleLock(channelId: string) {
    settings.store.idleChannels = { ...settings.store.idleChannels, [channelId]: !isIdleLockEnabled(channelId) };
    resetIdleTimer();
}
