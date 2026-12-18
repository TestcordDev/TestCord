/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { del, get, set } from "@api/DataStore";
import type { PluginNative } from "@utils/types";

type CiderNative = Partial<PluginNative<typeof import("../../../native")>>;

const Native = (VencordNative?.pluginHelpers?.PanelLayout || {}) as CiderNative;
const tokenKey = "CiderControlsToken";

export const scopes = ["playback", "queue", "library", "audio", "lyrics"] as const;
export type Scope = typeof scopes[number];
export interface Connection {
    token: string;
    scopes: Scope[];
}
export interface Envelope<T> {
    data: T;
    meta?: { offset: number; limit: number; total: number; };
}
export class CiderError extends Error {
    constructor(public code: string, message: string) {
        super(message);
    }
}

export function isAuthError(error: unknown): error is CiderError {
    return error instanceof CiderError && ["UNAUTHORIZED_APP_TOKEN", "INSUFFICIENT_SCOPE"].includes(error.code);
}

export async function request<T>(
    path: string,
    token?: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
    body?: Record<string, unknown>
): Promise<Envelope<T>> {
    if (typeof Native.ciderRequest !== "function") {
        throw new CiderError("UNAVAILABLE", "Cider Controls requires the TestCord desktop app.");
    }
    const response = await Native.ciderRequest(method, path, token, body);
    if (response.error) throw new CiderError(response.error.code, response.error.message);
    return response;
}

export const getConnection = () => get<Connection>(tokenKey);
export const forgetConnection = () => del(tokenKey);
export const saveConnection = (connection: Connection) => set(tokenKey, connection);

/**
 * Checks whether this Cider install already allows unauthenticated playback
 * access. This never opens an approval prompt in Cider; it is used by the
 * player and Rich Presence so they can read Cider without forcing a connection.
 */
export async function probeConnection(): Promise<Connection | undefined> {
    try {
        const { data } = await request<{ state: Playback["state"]; }>("playback/state");
        if (typeof data?.state === "string") return { token: "", scopes: [...scopes] };
    } catch (error) {
        if (!isAuthError(error)) throw error;
    }
    return undefined;
}

export async function requestConnection() {
    const direct = await probeConnection();
    if (direct) return direct;
    const { data } = await request<Connection>("auth/request", undefined, "POST", {
        app_name: "TestCord Cider Controls",
        scopes
    });
    if (!data?.token || !Array.isArray(data.scopes)) {
        throw new CiderError("AUTH_RESPONSE_MALFORMED", "Cider returned an incomplete authorization response. Use an API token to connect.");
    }
    return data;
}

export async function connectWithToken(token: string): Promise<Connection> {
    const checks = {
        playback: "playback/state",
        queue: "queue/position",
        library: "library/songs?limit=1",
        audio: "audio/volume",
        lyrics: "lyrics/languages"
    } satisfies Record<Scope, string>;
    await request("client/info", token);
    const granted = await Promise.all(scopes.map(async scope => {
        try {
            await request(checks[scope], token);
            return scope;
        } catch (error) {
            if (error instanceof CiderError && error.code === "INSUFFICIENT_SCOPE") return undefined;
            throw error;
        }
    }));
    const approved = granted.filter(scope => scope !== undefined);
    if (!approved.length) throw new CiderError("INSUFFICIENT_SCOPE", "Grant at least one Cider scope to this API token.");
    return { token, scopes: approved };
}

export interface Track {
    id?: string;
    name?: string;
    artistName?: string;
    albumName?: string;
    artwork?: { url: string; };
    url?: string;
    playParams?: { id?: string; catalogId?: string; };
}

export interface Playback {
    state: "playing" | "paused" | "stopped";
    nowPlaying?: Track | null;
    time?: { currentTime: number; duration: number; };
    volume: number;
    repeatMode: string;
    shuffleMode: boolean;
    autoplay: boolean;
    rate: number;
}

export interface Resource {
    id: string;
    type: string;
    attributes?: Track;
}

export interface Session {
    token: string;
    allows(scope: Scope): boolean;
}

export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : "Cider request failed.";
}
