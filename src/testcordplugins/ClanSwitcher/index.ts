/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { RestAPI } from "@webpack/common";

const settings = definePluginSettings({
    clans: {
        type: OptionType.STRING,
        default: "",
        description: "Clan IDs (comma-separated)"
    },
    intervalSeconds: {
        type: OptionType.NUMBER,
        default: 10,
        description: "Interval between clan join attempts (in seconds, min 5)"
    }
});

let loopTimeout: ReturnType<typeof setTimeout> | null = null;
let running = false;

export default definePlugin({
    id: "ClanSwitcher",
    name: "ClanSwitcher",
    description: "Automatically switches discord clantags",
    tags: ["Servers", "Utility"],
    authors: [],
    settings,

    start() {
        const clanList = settings.store.clans
            .split(",")
            .map(c => c.trim())
            .filter(c => /^\d{17,20}$/.test(c));

        if (clanList.length === 0) {
            console.warn("[Clan Switcher] No valid clan guild IDs configured.");
            return;
        }

        running = true;
        let index = 0;

        const step = async () => {
            if (!running) return;
            const baseIntervalMs = Math.max(5, settings.store.intervalSeconds || 10) * 1000;
            const clanId = clanList[index % clanList.length];
            index++;

            let nextDelayMs = baseIntervalMs;
            try {
                await RestAPI.put({
                    url: "/users/@me/clan",
                    body: {
                        identity_enabled: true,
                        identity_guild_id: clanId
                    }
                });
            } catch (err: any) {
                const status = err?.status ?? err?.httpStatus;
                if (status === 401 || status === 403) {
                    console.warn("[Clan Switcher] Stopping due to authorization failure:", status);
                    running = false;
                    return;
                }
                if (status === 429) {
                    const retryAfter = Number(err?.body?.retry_after ?? err?.headers?.["retry-after"]) || 10;
                    nextDelayMs = Math.max(baseIntervalMs, Math.ceil(retryAfter * 1000) + 500);
                } else {
                    console.error("[Clan Switcher] Error:", err);
                    nextDelayMs = Math.max(baseIntervalMs, 10_000);
                }
            }

            if (running) {
                loopTimeout = setTimeout(() => {
                    void step();
                }, nextDelayMs);
            }
        };

        loopTimeout = setTimeout(() => {
            void step();
        }, Math.max(5, settings.store.intervalSeconds || 10) * 1000);
    },

    stop() {
        running = false;
        if (loopTimeout) {
            clearTimeout(loopTimeout);
            loopTimeout = null;
            console.log("[Clan Switcher] Stopped.");
        }
    }
});
