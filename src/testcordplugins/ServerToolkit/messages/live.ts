/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sleep } from "@utils/misc";
import { GuildStore, Toasts } from "@webpack/common";

import { getMirrorPairs, logger, settings } from "../settings";
import { countPending, runner, syncPairs } from "./engine";
import { openStartupPrompt } from "./StartupPrompt";

let started = false;
let generation = 0;

export function resetStartup() {
    started = false;
    generation++;
}

async function waitForGuilds(active: () => boolean): Promise<boolean> {
    for (let i = 0; i < 30; i++) {
        if (!active()) return false;
        if (((GuildStore as any).getGuildCount?.() ?? 0) > 0) return true;
        await sleep(2000);
    }
    return false;
}

const guildName = (id: string) => (GuildStore as any).getGuild?.(id)?.name ?? id;

/** Runs once per client start: decides whether live clone may start here (asks the user when needed). */
export async function startupLiveCheck() {
    if (started) return;
    started = true;
    const owner = generation;
    const active = () => started && owner === generation && settings.store.liveMirror;
    try {
        if (!settings.store.liveMirror) return;
        if (!(await waitForGuilds(active))) return;
        await sleep(4000); // let channel / last-message state settle after READY
        if (!active()) return;

        const pairs = getMirrorPairs().filter(p => (GuildStore as any).getGuild?.(p.src) && (GuildStore as any).getGuild?.(p.tgt));
        if (!pairs.length) return;

        let pendingTotal = 0;
        const lines: Array<{ title: string; detail: string; }> = [];
        for (const p of pairs) {
            const pending = await countPending(p);
            if (!active()) return;
            pendingTotal += pending.channels;
            const shown = pending.names.slice(0, 6).map(n => `#${n}`).join(", ");
            lines.push({
                title: `${guildName(p.src)} ➜ ${guildName(p.tgt)}`,
                detail: pending.channels
                    ? `${pending.channels} channel(s) with new messages: ${shown}${pending.names.length > 6 ? "…" : ""}`
                    : "nothing new to clone",
            });
        }

        const mode = settings.store.startupConfirm ?? "pending";
        const begin = () => {
            if (!active()) return;
            runner.setLive(true);
            if (pendingTotal > 0) void syncPairs(pairs);
        };

        if (mode === "never" || (mode === "pending" && pendingTotal === 0)) {
            begin();
            return;
        }

        openStartupPrompt({
            lines,
            onStart: begin,
            onLater: () => {
                if (!active()) return;
                runner.setLive(false);
                Toasts.show({
                    message: "Live clone is paused in this client (enable it in Clone Messages…)",
                    type: Toasts.Type.MESSAGE,
                    id: Toasts.genId(),
                });
            },
        });
    } catch (e) {
        logger.error("Live clone startup check failed", e);
    }
}
