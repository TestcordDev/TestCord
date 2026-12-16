/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { execFile } from "child_process";
import { existsSync, readdirSync } from "fs";
import { homedir, userInfo } from "os";
import { posix, win32 } from "path";
import { promisify } from "util";

export const ASAR_FILE = (IS_VESKTOP || IS_EQUIBOP) ? "equibop.asar" : "desktop.asar";

const execFileAsync = promisify(execFile);
let windowsGitDir: string | undefined;
let macShellPath: Promise<string> | undefined;

async function findWindowsGit(currentPath: string) {
    const hasGit = (dir: string) => win32.isAbsolute(dir) && existsSync(win32.join(dir, "git.exe"));
    if (currentPath.split(";").some(dir => hasGit(dir.replace(/^"|"$/g, "")))) return;
    if (windowsGitDir && hasGit(windowsGitDir)) return windowsGitDir;

    const { SystemRoot, ProgramFiles, ProgramW6432, LOCALAPPDATA } = process.env;
    if (SystemRoot) {
        const reg = win32.join(SystemRoot, "System32", "reg.exe");
        for (const hive of ["HKCU", "HKLM"]) {
            const result = await execFileAsync(reg, ["query", `${hive}\\SOFTWARE\\GitForWindows`, "/v", "InstallPath"], {
                timeout: 3000, windowsHide: true
            }).catch(() => undefined);
            const install = result?.stdout.match(/^[ \t]*InstallPath[ \t]+REG_SZ[ \t]+([^\r\n]+)/im)?.[1].trim();
            if (!install) continue;
            const dir = win32.join(install, "cmd");
            if (hasGit(dir)) return windowsGitDir = dir;
        }
    }

    for (const root of [ProgramW6432, ProgramFiles, process.env["ProgramFiles(x86)"], LOCALAPPDATA && win32.join(LOCALAPPDATA, "Programs")]) {
        if (!root) continue;
        const dir = win32.join(root, "Git", "cmd");
        if (hasGit(dir)) return windowsGitDir = dir;
    }
}

function getWindowsPathKey(env: NodeJS.ProcessEnv) {
    return Object.keys(env).sort().find(key => key.toLowerCase() === "path") ?? "Path";
}

function splitWindowsPath(value: string) {
    return value
        .split(";")
        .map(dir => dir.trim().replace(/^"|"$/g, ""))
        .filter(Boolean);
}

function findWindowsBinaryInPath(pathValue: string, binaries: readonly string[]) {
    for (const dir of splitWindowsPath(pathValue)) {
        if (!win32.isAbsolute(dir)) continue;
        for (const bin of binaries) {
            const fullPath = win32.join(dir, bin);
            if (existsSync(fullPath)) return fullPath;
        }
    }
}

function findWindowsToolDir(currentPath: string, binaries: readonly string[], candidates: readonly (string | undefined)[]) {
    if (findWindowsBinaryInPath(currentPath, binaries)) return;
    for (const dir of candidates) {
        if (!dir || !win32.isAbsolute(dir)) continue;
        if (binaries.some(bin => existsSync(win32.join(dir, bin)))) return dir;
    }
}

function findWindowsNodeDir(currentPath: string, env: NodeJS.ProcessEnv) {
    const { ProgramW6432, ProgramFiles, LOCALAPPDATA, APPDATA, USERPROFILE, NVM_SYMLINK, VOLTA_HOME, FNM_DIR } = env;
    return findWindowsToolDir(currentPath, ["node.exe"], [
        NVM_SYMLINK,
        ProgramW6432 && win32.join(ProgramW6432, "nodejs"),
        ProgramFiles && win32.join(ProgramFiles, "nodejs"),
        env["ProgramFiles(x86)"] && win32.join(env["ProgramFiles(x86)"], "nodejs"),
        LOCALAPPDATA && win32.join(LOCALAPPDATA, "Programs", "nodejs"),
        VOLTA_HOME && win32.join(VOLTA_HOME, "bin"),
        USERPROFILE && win32.join(USERPROFILE, ".volta", "bin"),
        FNM_DIR && win32.join(FNM_DIR, "aliases", "default"),
        APPDATA && win32.join(APPDATA, "fnm", "aliases", "default"),
        LOCALAPPDATA && win32.join(LOCALAPPDATA, "mise", "shims"),
        USERPROFILE && win32.join(USERPROFILE, "scoop", "shims")
    ]);
}

function findWindowsPnpmDir(currentPath: string, env: NodeJS.ProcessEnv) {
    const { PNPM_HOME, LOCALAPPDATA, APPDATA, USERPROFILE, NVM_SYMLINK, ProgramW6432, ProgramFiles, VOLTA_HOME, FNM_DIR } = env;
    return findWindowsToolDir(currentPath, ["pnpm.exe", "pnpm.cmd"], [
        PNPM_HOME,
        LOCALAPPDATA && win32.join(LOCALAPPDATA, "pnpm"),
        APPDATA && win32.join(APPDATA, "npm"),
        VOLTA_HOME && win32.join(VOLTA_HOME, "bin"),
        USERPROFILE && win32.join(USERPROFILE, ".volta", "bin"),
        NVM_SYMLINK,
        ProgramW6432 && win32.join(ProgramW6432, "nodejs"),
        ProgramFiles && win32.join(ProgramFiles, "nodejs"),
        env["ProgramFiles(x86)"] && win32.join(env["ProgramFiles(x86)"], "nodejs"),
        LOCALAPPDATA && win32.join(LOCALAPPDATA, "Programs", "nodejs"),
        FNM_DIR && win32.join(FNM_DIR, "aliases", "default"),
        APPDATA && win32.join(APPDATA, "fnm", "aliases", "default"),
        LOCALAPPDATA && win32.join(LOCALAPPDATA, "mise", "shims"),
        USERPROFILE && win32.join(USERPROFILE, "scoop", "shims")
    ]);
}

export async function getBuildEnv() {
    const env = { ...process.env };
    if (process.platform === "win32") {
        const pathKey = getWindowsPathKey(env);
        const currentPath = env[pathKey] ?? "";
        let effectivePath = currentPath;
        const seen = new Set(splitWindowsPath(currentPath).map(dir => dir.toLowerCase()));
        const addDir = (dir?: string) => {
            if (!dir) return;
            const key = dir.toLowerCase();
            if (seen.has(key)) return;
            seen.add(key);
            effectivePath = effectivePath ? `${effectivePath};${dir}` : dir;
        };

        addDir(await findWindowsGit(effectivePath));
        addDir(findWindowsNodeDir(effectivePath, env));
        addDir(findWindowsPnpmDir(effectivePath, env));

        if (effectivePath !== currentPath) env[pathKey] = effectivePath;
    } else if (process.platform === "darwin") {
        env.PATH = await getMacBuildEnvPath(env);
    }
    return env;
}

export function getPnpmCommand(env: NodeJS.ProcessEnv, isFlatpak = false, flatpakEnvArgs: readonly string[] = []) {
    if (isFlatpak) {
        return { file: "flatpak-spawn", prefix: ["--host", ...flatpakEnvArgs, "pnpm"] };
    }
    if (process.platform === "win32") {
        const pnpmBin = findWindowsBinaryInPath(env[getWindowsPathKey(env)] ?? "", ["pnpm.exe", "pnpm.cmd"]);
        if (pnpmBin?.toLowerCase().endsWith(".exe")) return { file: pnpmBin, prefix: [] as string[] };
        return { file: "cmd.exe", prefix: ["/d", "/s", "/c", "pnpm"] };
    }
    return { file: "pnpm", prefix: [] as string[] };
}

export function formatWindowsBuildError(error: unknown, env: NodeJS.ProcessEnv): Error | undefined {
    if (process.platform !== "win32" || !(error instanceof Error)) return;
    const err = error as Error & { code?: string | number; cmd?: string; stderr?: string; };
    const text = `${err.stderr ?? ""}\n${err.message}`;
    const fromCmd = (typeof err.cmd === "string" && /cmd\.exe/i.test(err.cmd)) || /cmd\.exe/i.test(err.message);
    const hasMojibake = text.includes("\uFFFD");
    if (!fromCmd && !hasMojibake) return;

    const pathValue = env[getWindowsPathKey(env)] ?? "";
    const missingTool = fromCmd && (err.code === 1 || err.code === 9009 || hasMojibake || /is not recognized/i.test(text));
    if (missingTool) {
        if (!findWindowsBinaryInPath(pathValue, ["pnpm.exe", "pnpm.cmd"])) {
            return new Error("pnpm was not found on PATH. Install pnpm (or enable Corepack), then fully quit and reopen Discord.");
        }
        if (!findWindowsBinaryInPath(pathValue, ["node.exe"])) {
            return new Error("Node.js was not found on PATH. Install Node.js 22 or newer, then fully quit and reopen Discord.");
        }
    }
    if (hasMojibake) {
        return new Error(`Command failed with exit code ${err.code ?? "unknown"} (output could not be decoded from the Windows console code page).`);
    }
}

async function readMacShellPath(home: string, shell?: string) {
    const loginShell = shell && posix.isAbsolute(shell) ? shell : userInfo().shell || "/bin/zsh";
    const { stdout } = await execFileAsync(loginShell, ["-ilc", String.raw`/bin/sh -c 'printf "\000%s\000" "$PATH"'`], {
        cwd: home,
        timeout: 5000
    });
    return stdout.split("\0")[1] ?? "";
}

/**
 * Resolve an augmented PATH for spawning git/node/pnpm in GUI-launched apps.
 * On macOS, apps launched from Finder/Dock do not inherit shell init PATHs
 * (Homebrew, nvm, fnm, volta, asdf, mise, standalone pnpm).
 */
async function getMacBuildEnvPath(env: NodeJS.ProcessEnv) {
    const { isAbsolute, join } = posix;
    const home = homedir();
    const loginPath = await (macShellPath ??= readMacShellPath(home, env.SHELL).catch(() => ""));
    const systemPaths = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
    const existing = [...(env.PATH ?? "").split(":"), ...loginPath.split(":")].filter(isAbsolute);
    const preferred = existing.filter(dir => !systemPaths.includes(dir));
    const candidates = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        ...(home ? [
            join(home, "Library", "pnpm"),
            join(home, ".local", "share", "pnpm"),
            join(home, ".volta", "bin"),
            join(home, ".fnm", "current", "bin"),
            join(home, ".asdf", "shims"),
            join(home, ".local", "share", "mise", "shims"),
            join(home, ".local", "bin"),
        ] : [])
    ];

    if (home) {
        const nvmVersions = join(home, ".nvm", "versions", "node");
        try {
            if (existsSync(nvmVersions)) {
                const latest = readdirSync(nvmVersions)
                    .filter(v => v.startsWith("v"))
                    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
                if (latest) candidates.push(join(nvmVersions, latest, "bin"));
            }
        } catch {
            // ignore unreadable nvm directory
        }
    }

    const fallbacks = candidates.filter(dir => dir.startsWith("/opt/homebrew") || dir.startsWith("/usr/local") || existsSync(dir));
    return [...new Set([...preferred, ...fallbacks, ...existing, ...systemPaths])].join(":");
}

/**
 * outcome of an update attempt.
 *
 * - `updated`: the update has been built and installed, ready for a restart.
 * - `upToDate`: already on the remote commit, nothing to pull.
 * - `diverged`: the local copy has commits the remote doesn't (or the working
 *   tree is dirty in a way that blocks switching branches). updating would
 *   destroy local work, so the caller must ask the user first.
 */
export type UpdateOutcome = "updated" | "upToDate" | "diverged";

/** a single commit, as shown in the updater's changelog list */
export interface UpdateCommit {
    hash: string;
    author: string;
    message: string;
}

/**
 * result of an update check.
 *
 * `diverged` means the local copy has commits or uncommitted changes the
 * remote doesn't, so a plain update would destroy them.
 */
export interface UpdateCheckResult {
    changes: UpdateCommit[];
    diverged: boolean;
}

let updateQueue: Promise<unknown> = Promise.resolve();

/**
 * serialise every git/build operation.
 *
 * these all mutate the same working tree and the same `dist/` output, and they
 * are triggered from five independent places (startup check, a 30 minute
 * interval, the updater tab, the tray menu, and the crash handler). running
 * them concurrently produces `index.lock` contention, and worse, a `git reset`
 * landing in the middle of an esbuild run so the client compiles a
 * half-updated tree straight into the asar it is running from.
 */
export function withUpdateLock<T>(action: () => Promise<T>): Promise<T> {
    const result = updateQueue.then(action);
    updateQueue = result.catch(() => undefined);
    return result;
}

export function serializeErrors(func: (...args: any[]) => any) {
    return async function () {
        try {
            return {
                ok: true,
                value: await func(...arguments)
            };
        } catch (e: any) {
            return {
                ok: false,
                error: e instanceof Error ? {
                    // prototypes get lost, so turn error into plain object
                    ...e,
                    message: e.message,
                    name: e.name,
                    stack: e.stack
                } : e
            };
        }
    };
}
