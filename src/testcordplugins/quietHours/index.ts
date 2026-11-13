/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findByProps } from "@webpack";

const logger = new Logger("QuietHours");

const settings = definePluginSettings({
    start: {
        type: OptionType.NUMBER,
        description: "Quiet hours start (24h hour, 0-23)",
        default: 23
    },
    end: {
        type: OptionType.NUMBER,
        description: "Quiet hours end (24h hour, 0-23)",
        default: 8
    }
});

function inQuietHours(): boolean {
    const h = new Date().getHours();
    const { start, end } = settings.store;
    // window may wrap past midnight (e.g. 23 -> 8)
    return start <= end ? (h >= start && h < end) : (h >= start || h < end);
}

let restorePlaySound: (() => void) | null = null;

export default definePlugin({
    id: "QuietHours",
    name: "QuietHours",
    description: "Silences notification sounds during a time window you set (e.g. 23:00–08:00). Visual notifications still show.",
    authors: [{ name: "Sharp", id: 0n }],
    tags: ["Utility"],
    settings,

    start() {
        this.stop();
        try {
            const mod = findByProps("playSound", "createSound") as { playSound?: (...args: unknown[]) => unknown; } | undefined;
            if (typeof mod?.playSound !== "function") {
                // Discord moved these; without this the feature just silently stops
                // muting sounds and there is nothing to grep for.
                logger.warn("Could not find the sound module; sound muting is inactive this session.");
                return;
            }
            const orig = mod.playSound;
            let active = true;
            const wrapped = function (this: unknown, ...args: unknown[]) {
                if (active && inQuietHours()) return;
                return orig.apply(this ?? mod, args);
            };
            mod.playSound = wrapped;
            restorePlaySound = () => {
                active = false;
                if (mod.playSound === wrapped) {
                    mod.playSound = orig;
                }
            };
        } catch (e) {
            logger.error("Failed to hook playSound", e);
        }
    },

    stop() {
        restorePlaySound?.();
        restorePlaySound = null;
    }
});
