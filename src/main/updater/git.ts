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

import { RendererSettings } from "@main/settings";
import { IpcEvents } from "@shared/IpcEvents";
import { isOfficialTestcordRepo, normalizeGitRemoteToUrl, ORDERED_FORGES, PRIMARY_FORGE } from "@shared/repo";
import { execFile as cpExecFile } from "child_process";
import { ipcMain } from "electron";
import { existsSync } from "fs";
import { mkdir, rm, writeFile } from "fs/promises";
import { join } from "path";
import { promisify } from "util";

import gitHash from "~git-hash";

import { serializeErrors, UpdateOutcome, withUpdateLock } from "./common";

const ROOT_DIR = existsSync(join(__dirname, "../../scripts/build/build.mjs"))
    ? join(__dirname, "../../")
    : existsSync(join(__dirname, "../scripts/build/build.mjs"))
        ? join(__dirname, "..")
        : __dirname;
const BUILD_PENDING_FILE = join(ROOT_DIR, "dist", ".updater-pending-build");

const execFileRaw = promisify(cpExecFile);

const isFlatpak = process.platform === "linux" && !!process.env.FLATPAK_ID;

if (process.platform === "darwin") process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}`;

let builtCommit = gitHash;

/**
 * git output can be arbitrarily large (a long `git log`, or a `fetch` printing
 * progress), and the default 1MB cap makes execFile reject with ENOBUFS
 * *after* the command already succeeded. that turns a working update into a
 * spurious failure, so give it plenty of headroom.
 */
const EXEC_OPTS = { cwd: ROOT_DIR, maxBuffer: 32 * 1024 * 1024, timeout: 120_000, windowsHide: true };

function execFile(file: string, args: string[], opts: Record<string, unknown> = {}) {
    return execFileRaw(file, args, { ...EXEC_OPTS, ...opts });
}

function git(...args: string[]) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
    if (isFlatpak) return execFile("flatpak-spawn", ["--host", "--env=GIT_TERMINAL_PROMPT=0", "--env=GCM_INTERACTIVE=never", "git", ...args], { env });
    return execFile("git", args, { env });
}

async function getCurrentBranch() {
    const res = await git("rev-parse", "--abbrev-ref", "HEAD");
    return res.stdout.trim();
}

async function getOriginUrl() {
    try {
        const res = await git("remote", "get-url", "origin");
        return res.stdout.trim();
    } catch {
        return "";
    }
}

async function getRepo() {
    try {
        const raw = await getOriginUrl();
        if (!raw) return PRIMARY_FORGE.repoUrl;
        return normalizeGitRemoteToUrl(raw);
    } catch {
        return PRIMARY_FORGE.repoUrl;
    }
}

function extractBranch(branchOrEvent?: unknown, maybeBranch?: string) {
    if (typeof branchOrEvent === "string" && branchOrEvent) return branchOrEvent;
    if (typeof maybeBranch === "string" && maybeBranch) return maybeBranch;
    return RendererSettings.store.updaterBranch ?? "main";
}

/**
 * unit separator, so an author name or commit subject containing the old `/`
 * delimiter can no longer shift the parsed fields.
 */
const FIELD_SEP = "\x1f";

const COMMIT_FORMAT = `--pretty=format:%an${FIELD_SEP}%h${FIELD_SEP}%s`;

function parseCommits(stdout: string, decorate?: (message: string, i: number) => string) {
    const trimmed = stdout.trim();
    if (!trimmed) return [];

    return trimmed.split("\n").map((line, i) => {
        const [author, hash, ...rest] = line.split(FIELD_SEP);
        const message = rest.join(FIELD_SEP);
        return { hash, author, message: decorate?.(message, i) ?? message };
    });
}

/** true when the working tree has uncommitted changes. */
async function isDirty() {
    const res = await git("status", "--porcelain", "--untracked-files=no");
    return res.stdout.trim().length > 0;
}

/**
 * fetch the target branch. throws when the remote is unreachable, so callers
 * can tell "couldn't check" apart from "you're up to date" — conflating those
 * two is what made a failed check silently report a current version.
 */
async function fetchBranch(branch: string) {
    await git("check-ref-format", "--branch", branch);
    const originUrl = await getOriginUrl();
    const isOfficial = !originUrl || isOfficialTestcordRepo(originUrl);
    let firstError: unknown;

    for (const remote of isOfficial ? ORDERED_FORGES.map(forge => forge.gitCloneUrl) : ["origin"]) {
        try {
            await git("fetch", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
            return;
        } catch (err) {
            firstError ??= err;
        }
    }

    throw firstError ?? new Error(`Could not fetch the ${branch} branch.`);
}

async function remoteRefExists(branch: string) {
    try {
        await git("rev-parse", "--verify", `origin/${branch}`);
        return true;
    } catch {
        return false;
    }
}

/**
 * is HEAD an ancestor of the remote ref? when true the local copy is a strict
 * ancestor, so a fast-forward is safe. when false the local copy has commits
 * the remote doesn't, and updating means throwing that work away.
 */
async function canFastForward(branch: string) {
    try {
        await git("merge-base", "--is-ancestor", "HEAD", `origin/${branch}`);
        return true;
    } catch {
        return false;
    }
}

async function calculateGitChanges(branchOrEvent?: unknown, maybeBranch?: string) {
    const branch = extractBranch(branchOrEvent, maybeBranch);

    await fetchBranch(branch);

    if (!await remoteRefExists(branch))
        throw new Error(`The branch "${branch}" does not exist on the remote. Pick a different branch in the updater settings.`);

    const currentBranch = await getCurrentBranch();
    const headCommit = (await git("rev-parse", "HEAD")).stdout.trim();
    const remoteCommit = (await git("rev-parse", `origin/${branch}`)).stdout.trim();

    const needsBuild = existsSync(BUILD_PENDING_FILE) || !headCommit.startsWith(builtCommit);
    const upToDate = currentBranch === branch && headCommit === remoteCommit && !needsBuild;
    if (upToDate) return { changes: [], diverged: false };

    // local commits the remote doesn't have, or uncommitted changes: a plain
    // update would destroy them, so flag it and let the caller ask first.
    const diverged = !(await canFastForward(branch)) || (await isDirty());

    let changes: ReturnType<typeof parseCommits> = [];
    try {
        const res = await git("log", `HEAD..origin/${branch}`, COMMIT_FORMAT);
        changes = parseCommits(res.stdout);
    } catch {
        changes = [];
    }

    // switching branches: show the tip of the target
    // branch so the user can see what they would be moving to.
    if (!changes.length && (currentBranch !== branch || needsBuild)) {
        try {
            const res = await git("log", "-n", "5", `origin/${branch}`, COMMIT_FORMAT);
            changes = parseCommits(res.stdout, (message, i) =>
                i === 0
                    ? currentBranch !== branch
                        ? `Switch to ${branch} branch (current: ${currentBranch}): ${message}`
                        : `Rebuild the downloaded update: ${message}`
                    : message
            );
        } catch {
        }
    }

    return { changes, diverged };
}

async function pull(branchOrEvent?: unknown, maybeBranch?: string): Promise<UpdateOutcome> {
    const branch = extractBranch(branchOrEvent, maybeBranch);

    return withUpdateLock(async () => {
        await fetchBranch(branch);

        if (!await remoteRefExists(branch))
            throw new Error(`The branch "${branch}" does not exist on the remote. Pick a different branch in the updater settings.`);

        const currentBranch = await getCurrentBranch();

        // never silently discard local work. both of these paths used to
        // `reset --hard` / `checkout -f`, destroying commits the user never
        // agreed to lose, and then reported success.
        if (await isDirty() || !await canFastForward(branch)) return "diverged" as const;

        if (currentBranch !== branch) {
            // no -f: the tree is already known to be clean and fast-forwardable
            await git("checkout", "-B", branch, `origin/${branch}`);
            await build();
            return "updated" as const;
        }

        const headBefore = (await git("rev-parse", "HEAD")).stdout.trim();

        // execFile already rejects on a non-zero exit, so success just means
        // "it didn't throw". the old code string-matched git's stdout
        // ("Fast-forward" / "Already up to date"), which returned false on any
        // non-English git and silently skipped the rebuild.
        await git("merge", "--ff-only", `origin/${branch}`);

        const headAfter = (await git("rev-parse", "HEAD")).stdout.trim();
        if (headBefore === headAfter && headAfter.startsWith(builtCommit) && !existsSync(BUILD_PENDING_FILE)) return "upToDate";
        await build();
        return "updated";
    });
}

async function forcePull(branchOrEvent?: unknown, maybeBranch?: string) {
    const branch = extractBranch(branchOrEvent, maybeBranch);

    return withUpdateLock(async () => {
        await fetchBranch(branch);

        if (!await remoteRefExists(branch))
            throw new Error(`The branch "${branch}" does not exist on the remote. Pick a different branch in the updater settings.`);

        await git("checkout", "-f", "-B", branch, `origin/${branch}`);
        await git("reset", "--hard", `origin/${branch}`);
        await git("clean", "-fd");
        await build();
        return "updated" as const;
    });
}

async function build() {
    const head = (await git("rev-parse", "HEAD")).stdout.trim();
    await mkdir(join(ROOT_DIR, "dist"), { recursive: true });
    await writeFile(BUILD_PENDING_FILE, head, { flush: true });
    const pnpm = isFlatpak ? "flatpak-spawn" : process.platform === "win32" ? "cmd.exe" : "pnpm";
    const prefix = isFlatpak ? ["--host", "--env=CI=true", "pnpm"] : process.platform === "win32" ? ["/d", "/s", "/c", "pnpm"] : [];
    const opts = { timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: "true" } };
    await execFile(pnpm, [...prefix, "install", "--frozen-lockfile"], opts);
    await execFile(pnpm, [...prefix, "build", ...(IS_DEV ? ["--dev"] : [])], opts);

    await rm(BUILD_PENDING_FILE, { force: true });
    builtCommit = head;
    return true;
}

ipcMain.handle(IpcEvents.GET_REPO, serializeErrors(getRepo));
ipcMain.handle(IpcEvents.GET_UPDATES, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => calculateGitChanges(event, branch))));
ipcMain.handle(IpcEvents.UPDATE, serializeErrors(pull));
ipcMain.handle(IpcEvents.FORCE_UPDATE, serializeErrors(forcePull));
ipcMain.handle(IpcEvents.BUILD, serializeErrors(() => withUpdateLock(async () => {
    const head = (await git("rev-parse", "HEAD")).stdout.trim();
    return (head.startsWith(builtCommit) && !existsSync(BUILD_PENDING_FILE)) || build();
})));
