/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/index";
import definePlugin from "@utils/types";

import { settings } from "./settings";

let maxwellRunning = false;
let currentRunId = 0;
const activeCleanups = new Set<() => void>();

function waitAbortable(ms: number, runId: number): Promise<void> {
    if (!maxwellRunning || runId !== currentRunId) return Promise.resolve();
    return new Promise(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            activeCleanups.delete(finish);
            resolve();
        };
        const timer = setTimeout(finish, Math.max(0, ms));
        activeCleanups.add(finish);
    });
}

export default definePlugin({
    id: "Maxwell :3",
    name: "Maxwell :3",
    description: "Silly Silly Silly",
    tags: ["Utility", "Fun"],
    authors: [TestcordDevs.x2b, TestcordDevs.nnenaza],
    dependencies: ["CommandsAPI"],
    settings,
    async start() {
        const runId = ++currentRunId;
        maxwellRunning = true;
        await sleep(5);
        if (!maxwellRunning || runId !== currentRunId) return;
        const count = Math.max(0, Math.min(Number(settings.store.concurrentMaxwells) || 0, 50));
        for (let i = 0; i < count; i += 1) {
            addGifToScreen(runId);
        }
    },
    stop() {
        maxwellRunning = false;
        currentRunId++;
        for (const cleanup of activeCleanups) cleanup();
        activeCleanups.clear();
        document.querySelectorAll(".moving-gif").forEach(el => el.remove());
    }

});

export async function addGifToScreen(runId = currentRunId) {
    if (!maxwellRunning || runId !== currentRunId || !document.body) return;

    // Make Maxwell happy spot :3
    const gifElement = document.createElement("img");
    gifElement.src = settings.store.gifLink2; // Start with spinny car
    gifElement.className = "moving-gif";
    gifElement.style.position = "fixed";
    gifElement.style.bottom = "10px";
    gifElement.style.left = "0px";
    gifElement.style.width = settings.store.gifSize + "px";
    gifElement.style.zIndex = "9999";
    gifElement.style.transition = "all ease";
    // Maxwell approves of directly modifying the DOM
    document.body.appendChild(gifElement);

    const getRandTime = (min: number, max: number) => Math.random() * (max - min) + min;

    // Where will Maxwell be silly next?
    const getRandPos = () => {
        const screenW = window.innerWidth;
        const screenH = window.innerHeight;
        const gifW = gifElement.offsetWidth;
        const gifH = gifElement.offsetHeight;

        return {
            x: Math.max(0, Math.random() * (screenW - gifW)),
            y: Math.max(0, Math.random() * (screenH - gifH))
        };
    };

    const timeToGetReallySilly = async () => {
        while (maxwellRunning && runId === currentRunId && gifElement.isConnected) {
            // spinny spinny spinny spinny spinny spinny spinny
            gifElement.src = settings.store.gifLink2;
            gifElement.style.transition = "none";
            await waitAbortable(getRandTime(4000, 8000), runId);
            if (!maxwellRunning || runId !== currentRunId || !gifElement.isConnected) break;

            // dancy dancy dancy dancy dancy dancy dancy
            const { x, y } = getRandPos();
            const durationSec = getRandTime(4, 8);
            gifElement.src = settings.store.gifLink1;
            gifElement.style.transition = `all ${durationSec}s ease`;
            gifElement.style.left = `${x}px`;
            gifElement.style.bottom = `${y}px`;

            await new Promise<void>(resolve => {
                if (!maxwellRunning || runId !== currentRunId || !gifElement.isConnected) {
                    resolve();
                    return;
                }
                let settled = false;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(fallbackTimer);
                    gifElement.removeEventListener("transitionend", finish);
                    activeCleanups.delete(finish);
                    resolve();
                };
                const fallbackTimer = setTimeout(finish, Math.ceil(durationSec * 1000) + 250);
                activeCleanups.add(finish);
                gifElement.addEventListener("transitionend", finish, { once: true });
            });
        }
    };

    if (maxwellRunning && runId === currentRunId) {
        void timeToGetReallySilly();
    }
}
