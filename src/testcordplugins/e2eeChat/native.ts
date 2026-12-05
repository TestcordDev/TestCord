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
import { basename, delimiter, join } from "path";

export interface StartOptions { ownerId: string; pythonPath: string; simplexBinary: string; cwtchLibrary: string; torPath: string; }
export type Result = Record<string, unknown>;

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const APPROVED_FILE = join(DATA_DIR, "e2eeChat", "approved-paths.json");

function loadApproved(): Set<string> {
    try {
        if (!existsSync(APPROVED_FILE)) return new Set();
        const parsed = JSON.parse(readFileSync(APPROVED_FILE, "utf8"));
        if (!Array.isArray(parsed)) return new Set();
        return new Set(parsed.filter((p): p is string => typeof p === "string"));
    } catch {
        return new Set();
    }
}

function saveApproved(set: Set<string>) {
    try {
        const dir = join(DATA_DIR, "e2eeChat");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(APPROVED_FILE, JSON.stringify([...set], null, 2), { mode: 0o600 });
    } catch { /* best-effort persistence */ }
}

const approved = loadApproved();

function findOnPath(names: string[]): string[] {
    const pathEnv = process.env.PATH ?? "";
    const found: string[] = [];
    for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
        for (const name of names) {
            const candidate = join(dir, name);
            if (existsSync(candidate)) found.push(candidate);
        }
    }
    return found;
}

function candidatesFor(kind: "python" | "simplex" | "cwtch" | "tor"): string[] {
    const localAppData = process.env.LOCALAPPDATA ?? "";
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";

    if (kind === "python") {
        if (IS_WIN) return findOnPath(["python3.exe", "python.exe", "py.exe"]);
        if (IS_MAC) return ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3", ...findOnPath(["python3"])];
        return ["/usr/bin/python3", "/usr/local/bin/python3", ...findOnPath(["python3"])];
    }
    if (kind === "simplex") {
        if (IS_WIN) {
            return [
                join(programFiles, "SimpleX", "libsimplex.dll"),
                join(localAppData, "Programs", "SimpleX", "libsimplex.dll"),
                ...findOnPath(["simplex-chat.exe", "libsimplex.dll"]),
            ];
        }
        if (IS_MAC) {
            return [
                "/Applications/SimpleX.app/Contents/Resources/libsimplex.dylib",
                "/opt/homebrew/bin/simplex-chat",
                "/usr/local/bin/simplex-chat",
                ...findOnPath(["simplex-chat"]),
            ];
        }
        return ["/opt/simplex/lib/app/resources/libsimplex.so", "/usr/lib/simplex/libsimplex.so", "/usr/local/lib/libsimplex.so", ...findOnPath(["simplex-chat"])];
    }
    if (kind === "cwtch") {
        if (IS_WIN) {
            return [
                join(programFiles, "Cwtch", "libCwtch.dll"),
                join(programFilesX86, "Cwtch", "libCwtch.dll"),
                join(localAppData, "Programs", "Cwtch", "libCwtch.dll"),
            ];
        }
        if (IS_MAC) {
            return [
                "/Applications/Cwtch.app/Contents/Frameworks/libCwtch.dylib",
                "/opt/homebrew/lib/libCwtch.dylib",
                "/usr/local/lib/libCwtch.dylib",
            ];
        }
        return ["/usr/lib/cwtch/libCwtch.so", "/usr/local/lib/libCwtch.so"];
    }
    // tor
    if (IS_WIN) {
        return [
            join(programFiles, "Tor", "tor.exe"),
            join(localAppData, "Tor Browser", "Browser", "TorBrowser", "Tor", "tor.exe"),
            ...findOnPath(["tor.exe"]),
        ];
    }
    if (IS_MAC) return ["/opt/homebrew/bin/tor", "/usr/local/bin/tor", ...findOnPath(["tor"])];
    return ["/usr/bin/tor", "/usr/local/bin/tor", ...findOnPath(["tor"])];
}

const VALID_KINDS = new Set(["python", "simplex", "cwtch", "tor"]);
const DEFAULT_PLACEHOLDERS = new Set(["python3", "python", "python.exe", "simplex-chat", "libsimplex.so", "libsimplex.dll", "libCwtch.so", "libCwtch.dll", "tor", "tor.exe"]);

function checkAccess(path: string, kind: string) {
    const mode = IS_WIN || kind === "cwtch" || kind === "simplex" ? constants.R_OK : constants.X_OK;
    accessSync(path, mode);
}

let child: ChildProcess | undefined;
let session: { owner: string; root: string; options: string; } | undefined;
let pending: Promise<Result> | undefined;
let generation = 0;
let nextId = 0;
let buffer: Buffer = Buffer.alloc(0);
let ready: ((message: Result) => void) | undefined;
const calls = new Map<number, { resolve: (value: Result) => void; timer: ReturnType<typeof setTimeout>; }>();

function pathFor(kind: "python" | "simplex" | "cwtch" | "tor", requested: string): string {
    const env = process.env[`TESTCORD_E2EE_${kind.toUpperCase()}`];
    const candidates = [...candidatesFor(kind), ...(env ? [env] : [])];
    const selected = requested && !DEFAULT_PLACEHOLDERS.has(requested) ? requested : candidates.find(existsSync);
    if (!selected || !existsSync(selected)) throw new Error(`${kind} is not installed. Use Choose file to select its executable or library.`);
    const canonical = realpathSync(selected);
    if (!approved.has(canonical) && !candidates.some(p => existsSync(p) && realpathSync(p) === canonical)) throw new Error("Custom program paths must be approved with the native file chooser.");
    if (!lstatSync(canonical).isFile()) throw new Error("The selected path is not a regular file.");
    checkAccess(canonical, kind);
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
        const timer = setTimeout(() => { try { proc.kill(IS_WIN ? undefined : "SIGKILL"); } catch { } resolve(); }, 10_000);
        proc.once("exit", () => { clearTimeout(timer); resolve(); });
        proc.stdin?.end();
        try { proc.kill(IS_WIN ? undefined : "SIGTERM"); } catch { clearTimeout(timer); resolve(); }
    });
}
async function stopProcess() {
    generation++;
    await stopCurrentProcess();
}
app.once("before-quit", () => { void stopProcess(); });

export async function choosePath(_: IpcMainInvokeEvent, kind: string): Promise<Result> {
    if (!VALID_KINDS.has(kind)) return { error: "Unknown provider program." };
    const result = await dialog.showOpenDialog({ title: `Select trusted ${kind} program`, properties: ["openFile"] });
    if (result.canceled || !result.filePaths[0]) return {};
    const path = realpathSync(result.filePaths[0]);
    if (!lstatSync(path).isFile()) return { error: "Select a regular executable or shared library." };
    checkAccess(path, kind);
    approved.add(path);
    saveApproved(approved);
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
        const env: NodeJS.ProcessEnv = IS_WIN
            ? {
                PATH: process.env.PATH ?? "",
                SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
                TEMP: process.env.TEMP ?? "",
                TMP: process.env.TMP ?? "",
                USERPROFILE: process.env.USERPROFILE ?? homedir(),
                APPDATA: process.env.APPDATA ?? "",
                LOCALAPPDATA: process.env.LOCALAPPDATA ?? "",
                PYTHONDONTWRITEBYTECODE: "1",
                PYTHONUTF8: "1"
            }
            : {
                PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
                HOME: homedir(),
                PYTHONDONTWRITEBYTECODE: "1"
            };
        for (const [kind, value] of [["simplex", opts.simplexBinary], ["cwtch", opts.cwtchLibrary], ["tor", opts.torPath]] as const) {
            try { env[kind === "simplex" ? "SIMPLEX_BIN" : kind === "cwtch" ? "CWTCH_LIB" : "CWTCH_TOR"] = pathFor(kind, value); } catch { /* unavailable providers stay unavailable */ }
        }
        const root = join(DATA_DIR, "e2eeChat", opts.ownerId);
        if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error("Private-chat directory must not be a symlink.");
        mkdirSync(root, { recursive: true, mode: 0o700 });
        if (!IS_WIN) chmodSync(root, 0o700);
        for (const [name, source] of [["server.py", serverSource], ["simplex.py", simplexSource], ["cwtch.py", cwtchSource]]) {
            const path = join(root, name);
            if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("Provider program must not be a symlink.");
            writeFileSync(path, source, { mode: 0o600 });
            if (!IS_WIN) chmodSync(path, 0o600);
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
    const candidates = IS_WIN
        ? [
            join(process.env.APPDATA ?? "", "Telegram Desktop", "Telegram.exe"),
            join(process.env.LOCALAPPDATA ?? "", "Programs", "Telegram Desktop", "Telegram.exe"),
            join(process.env.ProgramFiles ?? "C:\\Program Files", "Telegram Desktop", "Telegram.exe"),
        ]
        : IS_MAC
            ? ["/Applications/Telegram.app", "/Applications/Telegram Desktop.app"]
            : [
                "/usr/bin/Telegram",
                "/usr/bin/telegram-desktop",
                "/usr/bin/ayugram-desktop",
                "/usr/bin/kotatogram-desktop",
                "/usr/bin/64gram-desktop",
                "/var/lib/flatpak/exports/bin/org.telegram.desktop",
                join(homedir(), ".local/share/flatpak/exports/bin/org.telegram.desktop"),
            ];
    return candidates.filter(existsSync).map(path => ({ name: basename(path), path, supported: false }));
}
