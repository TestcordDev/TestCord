/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sleep } from "@utils/misc";
import { closeModal, GuildStore, showToast, Toasts } from "@webpack/common";

import { getMirrorPairs, logger, settings } from "../settings";
import { countPending, nativeAvailable, runner } from "./engine";
import { openStartupPrompt } from "./StartupPrompt";

let controller: AbortController | undefined;
let prompt: string | undefined;

export function resetStartup() {
    controller?.abort();
    controller = undefined;
    if (prompt) closeModal(prompt);
    prompt = undefined;
}

function waitForGuilds(signal: AbortSignal) {
    if (GuildStore.getGuildCount()) return Promise.resolve();
    return new Promise<void>(resolve => {
        function cleanup() {
            GuildStore.removeChangeListener(onChange);
            signal.removeEventListener("abort", cleanup);
            resolve();
        }
        function onChange() {
            if (GuildStore.getGuildCount()) cleanup();
        }
        GuildStore.addChangeListener(onChange);
        signal.addEventListener("abort", cleanup, { once: true });
    });
}

export async function startupLiveCheck() {
    if (controller || !settings.store.liveMirror || !getMirrorPairs().length) return;
    if (!nativeAvailable && settings.store.sendMode !== "plain") return;
    controller = new AbortController();
    const { signal } = controller;
    const active = () => !signal.aborted && settings.store.liveMirror;
    try {
        await waitForGuilds(signal);
        if (!active()) return;
        await sleep(2000);
        if (!active() || runner.liveActive) return;

        const pairs = getMirrorPairs().filter(pair => GuildStore.getGuild(pair.src) && GuildStore.getGuild(pair.tgt));
        if (!pairs.length) return;
        const pending = await Promise.all(pairs.map(countPending));
        if (!active() || runner.liveActive) return;

        const mode = settings.store.startupConfirm;
        const hasPending = pending.some(result => result.channels > 0);
        const begin = () => {
            if (!active()) return;
            if (hasPending && runner.busy) {
                showToast("Live Clone is paused. Finish the current job, then resume from Clone Messages.", Toasts.Type.MESSAGE);
                return;
            }
            runner.setLive(true);
            if (hasPending) void runner.sync(pairs);
        };
        if (mode === "never" || (mode !== "always" && !hasPending)) {
            begin();
            return;
        }

        prompt = openStartupPrompt({
            lines: pairs.map((pair, index) => ({
                pairId: `${pair.src}:${pair.tgt}`,
                src: GuildStore.getGuild(pair.src)?.name ?? pair.src,
                tgt: GuildStore.getGuild(pair.tgt)?.name ?? pair.tgt,
                detail: pending[index].channels ? `${pending[index].channels} with new messages: ${pending[index].names.slice(0, 6).join(", ")}${pending[index].names.length > 6 ? "…" : ""}` : "Nothing new to copy.",
            })),
            onStart() { prompt = undefined; begin(); },
            onLater() {
                prompt = undefined;
                if (active() && !runner.liveActive) showToast("Live Clone is paused in this client.", Toasts.Type.MESSAGE);
            },
        });
    } catch (error) {
        logger.error("Live Clone startup check failed", error);
    }
}
