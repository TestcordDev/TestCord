/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import type { IpcMainInvokeEvent } from "electron";

export type WatchEvent = { StatusIdle: boolean; } | { NotifsIdle: boolean; };
export interface MonitorSnapshot {
    session: string;
    ready: boolean;
    events: WatchEvent[];
    error?: string;
}

interface MonitorRequest {
    executable: string;
    sha256: string;
    statusTimeout: number;
    pushTimeout: number;
}

interface MonitorSession {
    owner: IpcMainInvokeEvent["sender"];
    token: string;
    request: MonitorRequest;
    directory: string;
    child?: ChildProcess;
    socket?: Socket;
    retry?: ReturnType<typeof setTimeout>;
    deadline?: ReturnType<typeof setTimeout>;
    lease?: ReturnType<typeof setTimeout>;
    ready: boolean;
    closed: boolean;
    events: WatchEvent[];
    error?: string;
    destroy(): void;
    navigate(event: unknown, url: string, inPlace: boolean, mainFrame: boolean): void;
}

const sessions = new Map<number, MonitorSession>();
// Pinned upstream v0.3.1 digests. No binary is ever fetched or made executable here.
const upstreamHashes: Record<string, string> = {
    arm64: "70c1ed0ab9b2e18807bff445dd155167a061db85dc667b7b04d0a25895ca8e92",
    x64: "4cdd33481f55faf2140c91854a11b694c72008ea363ac9180f1314f1acae50ec"
};

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validRequest(value: unknown): value is MonitorRequest {
    return record(value)
        && typeof value.executable === "string" && value.executable.length <= 4096 && !value.executable.includes("\0")
        && (value.executable === "" || isAbsolute(value.executable))
        && typeof value.sha256 === "string" && (value.sha256 === "" || /^[a-f\d]{64}$/i.test(value.sha256))
        && typeof value.statusTimeout === "number" && Number.isInteger(value.statusTimeout) && value.statusTimeout >= 1 && value.statusTimeout <= 60
        && typeof value.pushTimeout === "number" && Number.isInteger(value.pushTimeout) && value.pushTimeout >= 1 && value.pushTimeout <= 60;
}

function dispose(session: MonitorSession) {
    if (session.closed) return;
    session.closed = true;
    session.ready = false;
    clearTimeout(session.retry);
    clearTimeout(session.deadline);
    const { socket } = session;
    if (socket && !socket.destroyed) {
        if (socket.writable) socket.end('{"StopWatch":null}\n{"Quit":null}\n');
        const close = setTimeout(() => socket.destroy(), 100);
        close.unref();
        socket.once("close", () => clearTimeout(close));
    }
    const { child } = session;
    if (child && child.exitCode === null && child.signalCode === null) {
        const terminate = setTimeout(() => child.kill("SIGTERM"), 100);
        const kill = setTimeout(() => child.kill("SIGKILL"), 500);
        terminate.unref();
        kill.unref();
        child.once("close", () => { clearTimeout(terminate); clearTimeout(kill); socket?.destroy(); });
    }
    try {
        rmSync(session.directory, { recursive: true, force: true });
    } catch {
        session.error ??= "The monitor stopped but its temporary directory could not be removed.";
    }
}

function stopSession(session: MonitorSession) {
    if (sessions.get(session.owner.id) === session) sessions.delete(session.owner.id);
    clearTimeout(session.lease);
    session.owner.removeListener("destroyed", session.destroy);
    session.owner.removeListener("render-process-gone", session.destroy);
    session.owner.removeListener("did-start-navigation", session.navigate);
    dispose(session);
}

function fail(session: MonitorSession, error: string) {
    if (session.closed) return;
    session.error = error;
    session.events = [];
    dispose(session);
}

function receive(session: MonitorSession, line: string) {
    let message: unknown;
    try {
        message = JSON.parse(line);
    } catch {
        fail(session, "The monitor sent invalid JSON.");
        return;
    }
    if (!record(message) || Object.keys(message).length !== 1) {
        fail(session, "The monitor sent an invalid protocol message.");
        return;
    }
    const started = message.WatchStarted;
    if (record(started) && Object.keys(started).length === 2
        && started.status_mins === session.request.statusTimeout && started.notifs_mins === session.request.pushTimeout && !session.ready) {
        session.ready = true;
        clearTimeout(session.deadline);
        return;
    }
    const event = message.WatchEvent;
    if (record(event) && Object.keys(event).length === 1) {
        const valid = typeof event.StatusIdle === "boolean" ? { StatusIdle: event.StatusIdle }
            : typeof event.NotifsIdle === "boolean" ? { NotifsIdle: event.NotifsIdle } : undefined;
        if (valid) {
            // No source takeover before the matching StartWatch acknowledgement.
            if (session.ready) {
                if (session.events.length >= 64) fail(session, "The monitor sent too many events.");
                else session.events.push(valid);
            }
            return;
        }
    }
    fail(session, "WatchStopped" in message ? "The monitor stopped its watch." : "The monitor sent an unexpected protocol message.");
}

function connect(session: MonitorSession) {
    if (session.closed) return;
    const socketPath = join(session.directory, "idle.sock");
    if (!existsSync(socketPath)) {
        session.retry = setTimeout(() => connect(session), 50);
        return;
    }
    try {
        const info = lstatSync(socketPath);
        if (!info.isSocket() || info.uid !== process.getuid?.()) {
            fail(session, "The monitor did not create a private Unix socket.");
            return;
        }
    } catch {
        fail(session, "The monitor socket is unavailable.");
        return;
    }
    const socket = session.socket = createConnection(socketPath);
    let connected = false;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
        if (session.closed) return socket.destroy();
        connected = true;
        socket.write(JSON.stringify({ StartWatch: { status_mins: session.request.statusTimeout, notifs_mins: session.request.pushTimeout } }) + "\n");
    });
    socket.on("data", (data: string) => {
        if (session.closed) return;
        if (data.length > 65536) return fail(session, "The monitor exceeded the protocol size limit.");
        buffer += data;
        let newline: number;
        while (!session.closed && (newline = buffer.indexOf("\n")) !== -1) {
            if (newline > 4096) return fail(session, "The monitor exceeded the protocol size limit.");
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            receive(session, line);
        }
        if (buffer.length > 4096) fail(session, "The monitor exceeded the protocol size limit.");
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
        if (session.closed) return;
        if (!connected && (error.code === "ECONNREFUSED" || error.code === "ENOENT")) {
            session.socket = undefined;
            socket.destroy();
            session.retry = setTimeout(() => connect(session), 50);
        } else fail(session, "The monitor socket failed.");
    });
    socket.on("close", () => {
        if (session.socket === socket) fail(session, "The monitor socket closed.");
    });
}

export function startMonitor(event: IpcMainInvokeEvent, request: unknown): MonitorSnapshot {
    const error = (message: string): MonitorSnapshot => ({ session: "", ready: false, events: [], error: message });
    if (process.platform !== "linux" || !(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === "wayland"))
        return error("System detection requires a Linux Wayland desktop.");
    if (!validRequest(request)) return error("Invalid monitor path, SHA256 or timeouts.");
    let executable = request.executable || ["/usr/bin/wayafknext-monitor", "/usr/local/bin/wayafknext-monitor", join(homedir(), ".local/bin/wayafknext-monitor")].find(existsSync);
    if (!executable) return error("No local wayafknext-monitor was found. Install a trusted copy or configure its absolute path.");
    try {
        executable = realpathSync(executable);
        const info = statSync(executable);
        if (!info.isFile() || info.size > 64 * 1024 * 1024 || (info.uid !== 0 && info.uid !== process.getuid?.()) || (info.mode & 0o6022))
            return error("The monitor must be a regular executable owned by you or root, without group/world write or set-ID permissions.");
        accessSync(executable, constants.X_OK);
        const expected = request.sha256.toLowerCase() || upstreamHashes[process.arch];
        if (!expected || createHash("sha256").update(readFileSync(executable)).digest("hex") !== expected)
            return error("Monitor SHA256 did not match. Configure the trusted SHA256 of your locally verified build.");
    } catch {
        return error("The configured monitor executable could not be verified.");
    }
    const previous = sessions.get(event.sender.id);
    if (previous) stopSession(previous);
    let directory: string;
    try {
        directory = mkdtempSync(join(tmpdir(), "tc-idle-"));
        if (Buffer.byteLength(join(directory, "idle.sock")) > 103) {
            rmSync(directory, { recursive: true, force: true });
            return error("The temporary directory path is too long for a Unix socket.");
        }
    } catch {
        return error("A private monitor directory could not be created.");
    }
    const session: MonitorSession = {
        owner: event.sender, token: randomUUID(), request, directory, ready: false, closed: false, events: [],
        destroy() { stopSession(session); },
        navigate(_event, _url, inPlace, mainFrame) { if (mainFrame && !inPlace) stopSession(session); }
    };
    sessions.set(event.sender.id, session);
    event.sender.once("destroyed", session.destroy);
    event.sender.once("render-process-gone", session.destroy);
    event.sender.on("did-start-navigation", session.navigate);
    session.lease = setTimeout(() => stopSession(session), 15000);
    session.deadline = setTimeout(() => fail(session, "The monitor did not acknowledge StartWatch within five seconds."), 5000);
    try {
        session.child = spawn(executable, [], {
            shell: false, detached: false, stdio: "ignore",
            env: { ...process.env, WAYAFKNEXT_SOCKET_PATH: join(directory, "idle.sock") }
        });
        session.child.on("error", () => fail(session, "The verified monitor could not be started."));
        session.child.on("exit", () => fail(session, "The monitor exited. Discord idle detection has been restored."));
        connect(session);
    } catch {
        fail(session, "The verified monitor could not be started.");
    }
    return { session: session.token, ready: false, events: [] };
}

export function pollMonitor(event: IpcMainInvokeEvent, token: unknown): MonitorSnapshot {
    const session = sessions.get(event.sender.id);
    if (typeof token !== "string" || !session || session.token !== token)
        return { session: "", ready: false, events: [], error: "The monitor session is no longer available." };
    const snapshot = { session: token, ready: session.ready, events: session.events, error: session.error };
    session.events = [];
    if (session.error) stopSession(session);
    else session.lease?.refresh();
    return snapshot;
}

export function stopMonitor(event: IpcMainInvokeEvent, token: unknown) {
    const session = sessions.get(event.sender.id);
    if (typeof token === "string" && session?.token === token) stopSession(session);
}

process.once("exit", () => {
    for (const session of sessions.values()) {
        session.child?.kill("SIGKILL");
        stopSession(session);
    }
});
