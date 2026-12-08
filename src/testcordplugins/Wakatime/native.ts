/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { IpcMainInvokeEvent } from "electron";

const active = new Map<number, AbortController>();
const ORIGINS = new Set(["https://discord.com", "https://canary.discord.com", "https://ptb.discord.com", "https://discordapp.com"]);

function assertOwner(event: IpcMainInvokeEvent) {
    if (event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || !ORIGINS.has(event.senderFrame.origin)) {
        throw new Error("WakaTime requests must originate from Discord's main frame.");
    }
}

export function cancel(event: IpcMainInvokeEvent) {
    assertOwner(event);
    active.get(event.sender.id)?.abort();
    active.delete(event.sender.id);
}

export async function heartbeat(event: IpcMainInvokeEvent, key: string, machine: string, project: string) {
    assertOwner(event);
    if (typeof key !== "string" || !/^waka_[A-Za-z0-9_-]{1,200}$/.test(key)) throw new Error("Invalid WakaTime API key.");
    if (typeof machine !== "string" || typeof project !== "string" || machine.length > 200 || project.length > 200 || /[\r\n\0]/.test(machine + project)) {
        throw new Error("Machine and project names must be at most 200 characters without line breaks.");
    }
    active.get(event.sender.id)?.abort();
    const controller = new AbortController();
    active.set(event.sender.id, controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch("https://api.wakatime.com/api/v1/users/current/heartbeats", {
            method: "POST",
            signal: controller.signal,
            redirect: "error",
            headers: {
                Authorization: `Basic ${Buffer.from(key + ":").toString("base64")}`,
                "Content-Type": "application/json",
                ...(machine ? { "X-Machine-Name": machine } : {})
            },
            body: JSON.stringify({ time: Date.now() / 1000, entity: "Discord", type: "app", project: project || "Discord", plugin: "testcord/discord-wakatime" })
        });
        if (!response.ok) throw new Error(`WakaTime returned HTTP ${response.status}.`);
        await response.body?.cancel();
    } finally {
        clearTimeout(timer);
        if (active.get(event.sender.id) === controller) active.delete(event.sender.id);
    }
}
