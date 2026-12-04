/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { execFile } from "child_process";
import { type IpcMainInvokeEvent, shell } from "electron";
import { promisify } from "util";

import { applicationsOnOutput, isPlaybackId, parsePlaybackOutputs, parsePlaybackSessions } from "./audioRouting";

const exec = promisify(execFile);
const moves = new Map<number, { sender: number; application: string; original: number; destination: number; }>();
const trackedSenders = new Set<number>();
let pending: Promise<unknown> = Promise.resolve();

// A restore must run after any in-flight move, including during renderer teardown.
function serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = pending.then(task);
    pending = next.catch(() => { });
    return next;
}

async function pactl(...args: string[]): Promise<string> {
    try {
        return (await exec("pactl", args, { timeout: 5000, maxBuffer: 2 * 1024 * 1024 })).stdout;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Install the pactl utility to use per-app routing.");
        throw new Error(`PulseAudio/PipeWire could not ${args[0] === "move-sink-input" ? "move this playback session" : "read playback routing"}. Refresh the app list and try again.`);
    }
}

const readSessions = async () => parsePlaybackSessions(await pactl("-f", "json", "list", "sink-inputs"));

async function readRouting() {
    const [rawOutputs, defaultName, sessions] = await Promise.all([
        pactl("-f", "json", "list", "sinks"), pactl("get-default-sink"), readSessions()
    ]);
    const outputs = parsePlaybackOutputs(rawOutputs);
    const capture = outputs.find(output => output.name === defaultName.trim());
    if (!capture) throw new Error("The default playback output is unavailable.");
    return { capture, outputs, sessions };
}

export function getAudioPlatform(_: IpcMainInvokeEvent) {
    return process.platform;
}

// The sender id is also the ownership key for tracked routes; a reused id must not inherit moves.
function senderId(event: IpcMainInvokeEvent) {
    return event.sender.id as number;
}

export async function listStreamAudioRoutes(event: IpcMainInvokeEvent) {
    if (process.platform !== "linux") throw new Error("Automatic app routing requires Linux.");
    if (RendererSettings.store.plugins?.StreamEnhancer?.enabled !== true) throw new Error("Enable StreamEnhancer to use per-app routing.");
    return serialize(async () => {
        const { capture, outputs, sessions } = await readRouting();
        const sender = senderId(event);
        return {
            capture: capture.label,
            outputs: outputs.filter(output => output.id !== capture.id).map(({ id, label }) => ({ id, label })),
            apps: applicationsOnOutput(sessions, capture.id).map(({ id, label, sessions }) => ({ id, label, count: sessions.length })),
            moved: [...moves.values()].filter(move => move.sender === sender).length
        };
    });
}

async function restoreMoves(sender: number, only?: Set<number>) {
    const owned = [...moves].filter(([id, move]) => move.sender === sender && (!only || only.has(id)));
    if (!owned.length) return 0;
    const live = new Map((await readSessions()).map(session => [session.id, session]));
    let restored = 0;
    let failed = false;
    for (const [id, move] of owned) {
        const session = live.get(id);
        // Leave ended sessions, reused IDs and user-initiated route changes alone.
        if (session?.application === move.application && session.output === move.destination) {
            try {
                await pactl("move-sink-input", String(id), String(move.original));
                restored++;
            } catch {
                failed = true;
                continue;
            }
        }
        moves.delete(id);
    }
    if (failed) throw new Error("Some playback routes could not be restored. Reconnect the original output or use your system audio mixer.");
    return restored;
}

function trackSender(event: IpcMainInvokeEvent) {
    const { sender } = event;
    const id = senderId(event);
    if (trackedSenders.has(id)) return;
    trackedSenders.add(id);
    const restore = () => void serialize(() => restoreMoves(id)).catch(error => console.warn("[StreamEnhancer]", error));
    sender.once("destroyed", () => {
        trackedSenders.delete(id);
        restore();
    });
}

export function excludeStreamAudioApp(event: IpcMainInvokeEvent, application: unknown, output: unknown) {
    if (process.platform !== "linux" || RendererSettings.store.plugins?.StreamEnhancer?.enabled !== true) {
        throw new Error("Enable StreamEnhancer on Linux to use per-app routing.");
    }
    if (typeof application !== "string" || !application || application.length > 512 || !isPlaybackId(output)) {
        throw new Error("Select an application and a local playback output.");
    }
    return serialize(async () => {
        const { capture, outputs, sessions } = await readRouting();
        const app = applicationsOnOutput(sessions, capture.id).find(candidate => candidate.id === application);
        const destination = outputs.find(candidate => candidate.id === output && candidate.id !== capture.id);
        if (!app || !destination) throw new Error("Playback routes changed. Refresh and select the app and output again.");
        if (event.sender.isDestroyed()) throw new Error("The routing window closed.");
        const sender = senderId(event);
        trackSender(event);
        const changed = new Set<number>();
        try {
            for (const session of app.sessions) {
                if (moves.has(session.id)) throw new Error("Restore the existing route before moving this app again.");
                await pactl("move-sink-input", String(session.id), String(destination.id));
                moves.set(session.id, { sender, application, original: capture.id, destination: destination.id });
                changed.add(session.id);
            }
        } catch (error) {
            await restoreMoves(sender, changed);
            throw error;
        }
        return changed.size;
    });
}

export function restoreStreamAudio(event: IpcMainInvokeEvent) {
    const sender = senderId(event);
    return serialize(() => restoreMoves(sender));
}

// ponytail: Windows/macOS use system controls. Keep driver installs and registry edits out of the renderer bridge.
export async function openPlatformAudioSettings(_: IpcMainInvokeEvent) {
    if (process.platform === "win32") await shell.openExternal("ms-settings:apps-volume");
    else if (process.platform === "darwin") await exec("/usr/bin/open", ["-a", "Audio MIDI Setup"], { timeout: 5000 });
}
