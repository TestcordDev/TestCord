/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { ChildProcess, spawn } from "child_process";
import { randomBytes } from "crypto";
import { app, dialog, IpcMainInvokeEvent, safeStorage } from "electron";
import cwtchSource from "file://./sidecar/cwtch.py?trim=false";
import serverSource from "file://./sidecar/server.py?trim=false";
import simplexSource from "file://./sidecar/simplex.py?trim=false";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export interface StartOptions { ownerId: string; pythonPath: string; simplexBinary: string; cwtchLibrary: string; torPath: string; }
export type Result = Record<string, unknown>;
const approved = new Set<string>();
const kinds = {
    python: ["/usr/bin/python3", "/usr/local/bin/python3"],
    simplex: ["/opt/simplex/lib/app/resources/libsimplex.so", "/usr/lib/simplex/libsimplex.so", "/usr/local/lib/libsimplex.so"],
    cwtch: ["/usr/lib/cwtch/libCwtch.so", "/usr/local/lib/libCwtch.so"],
    tor: ["/usr/bin/tor", "/usr/local/bin/tor"],
};
let child: ChildProcess | undefined;
let session: { owner: string; root: string; options: string; } | undefined;
let pending: Promise<Result> | undefined;
let generation = 0;
let nextId = 0;
let buffer: Buffer = Buffer.alloc(0);
let ready: ((message: Result) => void) | undefined;
const calls = new Map<number, { resolve: (value: Result) => void; timer: ReturnType<typeof setTimeout>; }>();

function pathFor(kind: keyof typeof kinds, requested: string): string {
    const env = process.env[`TESTCORD_E2EE_${kind.toUpperCase()}`];
    const candidates = [...kinds[kind], ...(env ? [env] : [])];
    const selected = requested && !["python3", "simplex-chat", "libsimplex.so", "tor"].includes(requested) ? requested : candidates.find(existsSync);
    if (!selected || !existsSync(selected)) throw new Error(`${kind} is not installed. Use Choose file to select its executable or library.`);
    const canonical = realpathSync(selected);
    if (!approved.has(canonical) && !candidates.some(p => existsSync(p) && realpathSync(p) === canonical)) throw new Error("Custom program paths must be approved with the native file chooser.");
    if (!lstatSync(canonical).isFile()) throw new Error("The selected path is not a regular file.");
    accessSync(canonical, ["cwtch", "simplex"].includes(kind) ? constants.R_OK : constants.X_OK);
    return canonical;
}
function failCalls(error: string) {
    for (const call of calls.values()) { clearTimeout(call.timer); call.resolve({ error }); }
    calls.clear();
}
function consume(chunk: Buffer, proc: ChildProcess) {
    if (child !== proc) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
        const length = buffer.readUInt32BE();
        if (length > 8 * 1024 * 1024) { proc.kill(); failCalls("Provider response exceeded its limit."); return; }
        if (buffer.length < length + 4) return;
        let msg: Result;
        try { msg = JSON.parse(buffer.subarray(4, length + 4).toString()); }
        catch { proc.kill(); failCalls("Invalid provider response."); return; }
        buffer = buffer.subarray(length + 4);
        if (msg.ready) { ready?.(msg); continue; }
        if (typeof msg.id !== "number") continue;
        const call = calls.get(msg.id);
        if (!call) continue;
        clearTimeout(call.timer); calls.delete(msg.id);
        call.resolve(msg.result && typeof msg.result === "object" ? msg.result as Result : { error: "Provider operation failed." });
    }
}
async function stopCurrentProcess() {
    const proc = child;
    child = undefined; session = undefined; buffer = Buffer.alloc(0);
    ready?.({}); ready = undefined;
    failCalls("Provider process stopped. Check history before retrying an uncertain send.");
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise<void>(resolve => {
        const timer = setTimeout(() => { proc.kill("SIGKILL"); resolve(); }, 10_000);
        proc.once("exit", () => { clearTimeout(timer); resolve(); });
        proc.stdin?.end();
        proc.kill("SIGTERM");
    });
}
async function stopProcess() {
    generation++;
    await stopCurrentProcess();
}
app.once("before-quit", () => { void stopProcess(); });

export async function choosePath(_: IpcMainInvokeEvent, kind: string): Promise<Result> {
    if (!(kind in kinds)) return { error: "Unknown provider program." };
    const result = await dialog.showOpenDialog({ title: `Select trusted ${kind} program`, properties: ["openFile"] });
    if (result.canceled || !result.filePaths[0]) return {};
    const path = realpathSync(result.filePaths[0]);
    if (!lstatSync(path).isFile()) return { error: "Select a regular executable or shared library." };
    accessSync(path, ["cwtch", "simplex"].includes(kind) ? constants.R_OK : constants.X_OK);
    approved.add(path);
    return { path };
}
export function detect(_: IpcMainInvokeEvent, provider: string, opts: Pick<StartOptions, "simplexBinary" | "cwtchLibrary">): Result {
    try {
        if (provider === "simplex") pathFor("simplex", opts.simplexBinary);
        else if (provider === "cwtch") pathFor("cwtch", opts.cwtchLibrary);
        else return { detected: false };
        return { detected: true };
    } catch (error) { return { detected: false, detail: String(error) }; }
}
export async function start(_: IpcMainInvokeEvent, opts: StartOptions): Promise<Result> {
    if (!opts || !/^\d{17,20}$/.test(opts.ownerId)) return { error: "Sign into Discord first." };
    const epoch = generation;
    const key = JSON.stringify([opts.pythonPath, opts.simplexBinary, opts.cwtchLibrary, opts.torPath]);
    if (session?.owner === opts.ownerId && session.options === key && child?.exitCode === null) return { ok: true };
    while (pending) {
        await pending;
        if (epoch !== generation) return { error: "Provider start was cancelled." };
        if (session?.owner === opts.ownerId && session.options === key) return { ok: true };
    }
    pending = (async () => {
        await stopCurrentProcess();
        if (epoch !== generation) return { error: "Provider start was cancelled." };
        const python = pathFor("python", opts.pythonPath);
        const env: NodeJS.ProcessEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: homedir(), PYTHONDONTWRITEBYTECODE: "1" };
        for (const [kind, value] of [["simplex", opts.simplexBinary], ["cwtch", opts.cwtchLibrary], ["tor", opts.torPath]] as const) {
            try { env[kind === "simplex" ? "SIMPLEX_BIN" : kind === "cwtch" ? "CWTCH_LIB" : "CWTCH_TOR"] = pathFor(kind, value); } catch { /* unavailable providers stay unavailable */ }
        }
        const root = join(DATA_DIR, "e2eeChat", opts.ownerId);
        if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error("Private-chat directory must not be a symlink.");
        mkdirSync(root, { recursive: true, mode: 0o700 }); chmodSync(root, 0o700);
        for (const [name, source] of [["server.py", serverSource], ["simplex.py", simplexSource], ["cwtch.py", cwtchSource]]) {
            const path = join(root, name);
            if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("Provider program must not be a symlink.");
            writeFileSync(path, source, { mode: 0o600 }); chmodSync(path, 0o600);
        }
        const proc = spawn(python, ["-u", join(root, "server.py"), "--stdio", "--owner", opts.ownerId, "--root", root], { cwd: root, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
        child = proc;
        const initialized = new Promise<boolean>(resolve => {
            const timer = setTimeout(() => resolve(false), 15_000);
            ready = message => { clearTimeout(timer); resolve(message.ready === true && message.ownerId === opts.ownerId); };
            proc.once("error", () => { clearTimeout(timer); resolve(false); });
            proc.once("exit", () => { clearTimeout(timer); resolve(false); });
        });
        proc.stdout?.on("data", chunk => consume(chunk, proc));
        proc.stdin?.on("error", () => failCalls("Provider input closed."));
        proc.once("exit", () => { if (child === proc) { child = undefined; session = undefined; failCalls("Provider exited. Check history before retrying."); } });
        if (!await initialized || epoch !== generation) { proc.kill(); return { error: "Provider process failed to initialize." }; }
        ready = undefined;
        session = { owner: opts.ownerId, root, options: key };
        return { ok: true };
    })().catch(error => ({ error: String(error) })).finally(() => { pending = undefined; });
    return pending;
}
function password(provider: string): string {
    if (!session) throw new Error("No active provider account.");
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === "basic_text") throw new Error("Private-chat providers require an OS keyring; unencrypted key storage is refused.");
    const path = join(session.root, `${provider}.secret`);
    if (existsSync(path)) return safeStorage.decryptString(readFileSync(path));
    const value = randomBytes(32).toString("hex");
    writeFileSync(path, safeStorage.encryptString(value), { mode: 0o600, flag: "wx" });
    return value;
}
export async function call(_: IpcMainInvokeEvent, action: string, payload: Result = {}): Promise<Result> {
    if (!session || payload.ownerId !== session.owner || !child) return { error: "Connect the provider for this Discord account first." };
    if (!["detect", "status", "contacts", "address", "connect", "disconnect", "open", "send", "history", "poll_all"].includes(action)) return { error: "Unsupported provider action." };
    if (action !== "poll_all" && !["simplex", "cwtch"].includes(String(payload.provider))) return { error: "Unsupported provider." };
    if (action === "send" && (typeof payload.text !== "string" || !payload.text.trim() || Buffer.byteLength(payload.text) > 10_000)) return { error: "Message must contain 1 to 10000 UTF-8 bytes." };
    const options = { name: String((payload.options as Result | undefined)?.name ?? "Testcord user") };
    let body = { ...payload, action, options };
    if (action === "connect") {
        try { body = { ...body, options: { ...options, password: password(String(payload.provider)) } } as typeof body; }
        catch (error) { return { connected: false, detail: String(error) }; }
    }
    const id = ++nextId;
    return new Promise(resolve => {
        const proc = child;
        const timer = setTimeout(() => { calls.delete(id); resolve({ error: "Provider timed out. Check history before retrying a send." }); }, 180_000);
        calls.set(id, { resolve, timer });
        const bytes = Buffer.from(JSON.stringify({ ...body, id }));
        if (bytes.length > 128 * 1024) { clearTimeout(timer); calls.delete(id); resolve({ error: "Provider request too large." }); return; }
        const header = Buffer.alloc(4); header.writeUInt32BE(bytes.length);
        proc?.stdin?.write(Buffer.concat([header, bytes]));
    });
}
export async function stop(_: IpcMainInvokeEvent): Promise<void> { await stopProcess(); }
export function telegramClients(_: IpcMainInvokeEvent): { name: string; path: string; supported: false; }[] {
    return ["/usr/bin/Telegram", "/usr/bin/telegram-desktop", "/usr/bin/ayugram-desktop", "/usr/bin/kotatogram-desktop", "/usr/bin/64gram-desktop", "/var/lib/flatpak/exports/bin/org.telegram.desktop", join(homedir(), ".local/share/flatpak/exports/bin/org.telegram.desktop")].filter(existsSync).map(path => ({ name: path.split("/").pop() ?? path, path, supported: false }));
}
