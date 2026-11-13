/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { BrowserWindow, Notification } from "electron";
import { createServer, type Server, type Socket } from "net";

const MESSAGE_EVENT = "testcord-socket-message";
const MAX_MESSAGE_LENGTH = 2000;
const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const MAX_FAILURES_BEFORE_BLOCK = 5;
const FAILURE_WINDOW_MS = 60_000;
const BLOCK_DURATION_MS = 60_000;
const AUTH_TIMEOUT_MS = 10_000;

interface AuthFailureState {
    failures: number;
    blockedUntil: number;
    lastFailureAt: number;
}

let server: Server | null = null;
let startingPromise: Promise<string> | null = null;
const openSockets = new Set<Socket>();
const authFailures = new Map<string, AuthFailureState>();
let password = "";
let allowUnauthedLocal = false;

function isSocketEnabled(): boolean {
    return RendererSettings.store.plugins?.Socket?.enabled === true;
}

async function ensureSocketEnabled(): Promise<boolean> {
    if (isSocketEnabled()) return true;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    return isSocketEnabled();
}

function verifyPassword(candidate: string, expected: string): boolean {
    if (!expected) return false;
    const candidateDigest = createHash("sha256").update(candidate, "utf8").digest();
    const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
    return timingSafeEqual(candidateDigest, expectedDigest);
}

function pruneAuthFailures(now: number) {
    if (authFailures.size <= 256) return;
    for (const [key, state] of authFailures) {
        if (now - state.lastFailureAt > FAILURE_WINDOW_MS && now >= state.blockedUntil) {
            authFailures.delete(key);
        }
    }
}

function isClientThrottled(remoteKey: string, now: number): boolean {
    const state = authFailures.get(remoteKey);
    if (!state) return false;
    if (now < state.blockedUntil) return true;
    if (now - state.lastFailureAt > FAILURE_WINDOW_MS) {
        authFailures.delete(remoteKey);
    }
    return false;
}

function recordAuthFailure(remoteKey: string, now: number): { blockedNow: boolean; firstInWindow: boolean; } {
    pruneAuthFailures(now);
    const prev = authFailures.get(remoteKey);
    const withinWindow = prev != null && now - prev.lastFailureAt <= FAILURE_WINDOW_MS;
    const failures = (withinWindow ? prev.failures : 0) + 1;
    const blockedNow = failures >= MAX_FAILURES_BEFORE_BLOCK;
    authFailures.set(remoteKey, {
        failures,
        blockedUntil: blockedNow ? now + BLOCK_DURATION_MS : 0,
        lastFailureAt: now
    });
    return { blockedNow, firstInWindow: failures === 1 };
}

function notify(title: string, body: string) {
    if (Notification.isSupported()) new Notification({ title: `Socket: ${title}`, body, silent: true }).show();
}

function settings() {
    const stored = RendererSettings.store.plugins?.Socket;
    return {
        port: stored?.port || 3009,
        host: stored?.host || "127.0.0.1",
        password: stored?.password || "",
        allowUnauthedLocalConnections: stored?.allowUnauthedLocalConnections || false
    };
}

/**
 * Everything a socket sends is untrusted network input, so the first line is only ever
 * compared against the password and the rest is length capped before it reaches the renderer.
 */
function attachClient(win: Electron.BrowserWindow, socket: Socket) {
    const remoteAddress = socket.remoteAddress ?? "";
    const remoteKey = remoteAddress || "unknown";
    let authenticated = LOOPBACK.includes(remoteAddress) && allowUnauthedLocal;

    if (!authenticated && isClientThrottled(remoteKey, Date.now())) {
        socket.destroy();
        return;
    }

    openSockets.add(socket);
    socket.setNoDelay(true);

    let buffer = "";
    let disconnectedNotified = false;
    let authTimer: ReturnType<typeof setTimeout> | null = authenticated
        ? null
        : setTimeout(() => {
            authTimer = null;
            if (!authenticated) socket.destroy();
        }, AUTH_TIMEOUT_MS);

    const clearAuthTimer = () => {
        if (authTimer != null) {
            clearTimeout(authTimer);
            authTimer = null;
        }
    };

    const deliver = (line: string) => {
        const content = line.slice(0, MAX_MESSAGE_LENGTH);
        if (!content) return;
        win.webContents
            .executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(MESSAGE_EVENT)}, { detail: ${JSON.stringify(content)} }))`)
            .catch(() => { });
    };

    socket.on("data", chunk => {
        buffer += chunk.toString("utf-8");
        if (buffer.length > MAX_MESSAGE_LENGTH * 2) {
            socket.destroy();
            return;
        }

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;

            if (!authenticated) {
                const now = Date.now();
                if (isClientThrottled(remoteKey, now)) {
                    socket.destroy();
                    return;
                }

                if (verifyPassword(line, password)) {
                    authenticated = true;
                    clearAuthTimer();
                    authFailures.delete(remoteKey);
                    socket.write("authed\n");
                    notify("client authenticated", `${remoteKey} can now send messages`);
                } else {
                    const { blockedNow, firstInWindow } = recordAuthFailure(remoteKey, now);
                    if (blockedNow) {
                        notify("rejected client", `${remoteKey} temporarily throttled after repeated bad passwords`);
                    } else if (firstInWindow) {
                        notify("rejected client", `${remoteKey} sent a bad password`);
                    }
                    socket.destroy();
                    return;
                }
                continue;
            }

            deliver(line);
        }
    });

    const teardown = () => {
        clearAuthTimer();
        if (!openSockets.delete(socket)) return;
        if (authenticated && !disconnectedNotified) {
            disconnectedNotified = true;
            notify("client disconnected", remoteKey);
        }
    };

    socket.on("close", teardown);
    socket.on("error", teardown);
}

export async function startServer(): Promise<string> {
    if (!await ensureSocketEnabled()) {
        throw new Error("Socket plugin is disabled.");
    }

    if (server?.listening) return password;
    if (startingPromise) return startingPromise;

    const runStart = async (): Promise<string> => {
        const { port, host, password: configured, allowUnauthedLocalConnections } = settings();
        password = configured;
        allowUnauthedLocal = allowUnauthedLocalConnections;

        let generated: string | null = null;
        if (!password) {
            generated = password = randomBytes(16).toString("hex");
        }

        const nextServer = createServer(socket => {
            if (RendererSettings.store.plugins?.Socket?.enabled !== true) {
                socket.destroy();
                return;
            }
            const [win] = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
            if (!win) {
                socket.destroy();
                return;
            }
            attachClient(win, socket);
        });

        await new Promise<void>((resolve, reject) => {
            const onError = (error: NodeJS.ErrnoException) => {
                nextServer.removeListener("listening", onListening);
                if (server === nextServer) server = null;
                notify("server error", error.code ?? "could not start listening");
                reject(error);
            };
            const onListening = () => {
                nextServer.removeListener("error", onError);
                nextServer.on("error", (error: NodeJS.ErrnoException) => {
                    notify("server error", error.code ?? "socket server error");
                    if (server === nextServer) stopServer();
                });
                notify("listening", `On ${host}:${port}${generated ? " with a generated session password" : ""}`);
                if (generated) console.log(`[Socket] Generated session password: ${generated}`);
                resolve();
            };

            nextServer.once("error", onError);
            nextServer.once("listening", onListening);
            server = nextServer;
            nextServer.listen(port, host);
        });

        if (server !== nextServer || RendererSettings.store.plugins?.Socket?.enabled !== true) {
            nextServer.close();
            if (server === nextServer) server = null;
            throw new Error("Socket server stopped before startup completed.");
        }

        return password;
    };

    startingPromise = runStart().finally(() => {
        startingPromise = null;
    });
    return startingPromise;
}

export function stopServer() {
    for (const socket of openSockets) socket.destroy();
    openSockets.clear();
    authFailures.clear();
    server?.close();
    server = null;
}
