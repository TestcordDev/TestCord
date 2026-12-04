/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface PlaybackOutput {
    id: number;
    name: string;
    label: string;
}

export interface PlaybackSession {
    id: number;
    output: number;
    application: string;
    label: string;
}

export interface AudioApplication {
    id: string;
    label: string;
    sessions: PlaybackSession[];
}

// PipeWire reports "no sink" as PA_INVALID_INDEX; such a stream is not on the captured output.
const INVALID_INDEX = 0xFFFFFFFF;

function readRows(raw: string): Record<string, unknown>[] {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) throw new Error("Unexpected pactl playback listing.");
    return rows.filter(row => row && typeof row === "object" && !Array.isArray(row));
}

/** pactl JSON mixes numbers and quoted numbers ("client":"59"), and PipeWire wraps ids at 32 bits. */
function toIndex(value: unknown): number | null {
    const index = typeof value === "number" ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
    return Number.isSafeInteger(index) && index >= 0 && index < 2 ** 32 ? index : null;
}

export const isPlaybackId = (value: unknown): value is number => {
    const index = toIndex(value);
    return typeof value === "number" && index !== null && index !== INVALID_INDEX;
};

export function parsePlaybackOutputs(raw: string): PlaybackOutput[] {
    return readRows(raw).flatMap(({ index, name, description }) => {
        const id = toIndex(index);
        return id !== null && id !== INVALID_INDEX && typeof name === "string"
            ? [{ id, name, label: typeof description === "string" ? description : name }]
            : [];
    });
}

export function parsePlaybackSessions(raw: string): PlaybackSession[] {
    const sessions: PlaybackSession[] = [];
    for (const { index, sink, client, properties } of readRows(raw)) {
        const output = toIndex(sink);
        const clientId = toIndex(client);
        const sessionId = toIndex(index);
        if (output === null || output === INVALID_INDEX || clientId === null || sessionId === null) continue;
        if (!properties || typeof properties !== "object") continue;
        const props = properties as Record<string, unknown>;
        // Internal routing nodes (e.g. a soundboard's mic feeder) are not user apps.
        if (props["media.role"] === "filter" || props["node.always-process"] === "true") continue;
        const pid = props["application.process.id"];
        const name = props["application.name"] ?? props["application.process.binary"] ?? props["media.name"];
        if (typeof name !== "string" || !name.trim()) continue;
        // PID groups every window/thread of one app; the client id keeps PID-less streams distinct.
        const application = typeof pid === "string" && /^\d{1,10}$/.test(pid) ? `pid:${pid}:${name}` : `client:${clientId}:${name}`;
        sessions.push({ id: sessionId, output, application, label: name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) });
    }
    return sessions;
}

export function applicationsOnOutput(sessions: PlaybackSession[], output: number): AudioApplication[] {
    const applications = new Map<string, AudioApplication>();
    for (const session of sessions) {
        if (session.output !== output) continue;
        const entry = applications.get(session.application);
        if (entry) entry.sessions.push(session);
        else applications.set(session.application, { id: session.application, label: session.label, sessions: [session] });
    }
    return [...applications.values()].sort((a, b) => a.label.localeCompare(b.label));
}
