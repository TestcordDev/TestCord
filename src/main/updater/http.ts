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
import { DATA_DIR } from "@main/utils/constants";
import { checkedFetch, fetchBuffer, fetchJson } from "@main/utils/http";
import { IpcEvents } from "@shared/IpcEvents";
import { normalizeGitRemoteToUrl, resolveDefaultUpdaterBranch, TESTCORD_API_BASE, TESTCORD_REPO_URL } from "@shared/repo";
import { VENCORD_USER_AGENT } from "@shared/vencordUserAgent";
import { execFile } from "child_process";
import { createHash, randomUUID } from "crypto";
import { ipcMain } from "electron";
import { constants, promises as fs, readFileSync, writeFileSync } from "original-fs";
import { join } from "path";
import { promisify } from "util";

import gitBranch from "~git-branch";
import gitHash from "~git-hash";
import gitRemote from "~git-remote";

import { ASAR_FILE, formatWindowsBuildError, getBuildEnv, getPnpmCommand, serializeErrors, UpdateCommit, UpdateOutcome, withUpdateLock } from "./common";

interface GitCommit {
    id: string;
    author_name: string;
    message: string;
}

interface Branch {
    commit: GitCommit;
}

interface CompareResult {
    commits?: GitCommit[];
}

let installedHash = gitHash;

const headers = { Accept: "application/json", "User-Agent": VENCORD_USER_AGENT };
const downloadHeaders = { "User-Agent": VENCORD_USER_AGENT };
const execFileAsync = promisify(execFile);
const RETRYABLE_HTTP_STATUSES = new Set([502, 504, 520, 521, 522, 523, 524]);

async function withCloudflareRetry<T>(action: () => Promise<T>, attempts = 3): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
        try {
            return await action();
        } catch (error) {
            lastError = error;
            const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
            if (attempt === attempts - 1 || !status || !RETRYABLE_HTTP_STATUSES.has(status)) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
        }
    }
    throw lastError;
}

function getBranch(branch?: string) {
    const value = branch ?? RendererSettings.store.updaterBranch ?? resolveDefaultUpdaterBranch(gitBranch);
    if (!["main", "dev", "dev2", "x2b"].includes(value)) throw new Error("Please select a valid update branch.");
    return value;
}

async function fetchBranch(branch: string) {
    let data: Branch;
    try {
        data = await withCloudflareRetry(() =>
            fetchJson<Branch>(`${TESTCORD_API_BASE}/repository/branches/${branch}`, { headers, signal: AbortSignal.timeout(30_000) })
        );
    } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 404)
            throw new Error(`The ${branch} branch does not exist on Testcord GitLab. Please select a different update branch.`);
        throw new Error(`Could not check the ${branch} branch on Testcord GitLab. Please check your connection and try again.\n${error instanceof Error ? error.message : String(error)}`);
    }
    if (!data.commit?.id || !/^[a-f0-9]{40}$/i.test(data.commit.id))
        throw new Error(`The ${branch} branch returned an invalid commit. Please try again.`);
    return data.commit;
}

async function fetchBuild(branch: string, hash: string) {
    const ref = branch === "main" ? "latest" : branch;
    const { origin } = new URL(TESTCORD_REPO_URL);
    const project = "testcord-devs/testcord-builds";
    const base = `${origin}/api/v4/projects/${encodeURIComponent(project)}`;
    let metadata: Response;
    try {
        const build = await withCloudflareRetry(() =>
            fetchJson<Branch>(`${base}/repository/branches/${ref}`, { headers, signal: AbortSignal.timeout(30_000) })
        );
        const sourceHash = build.commit.message.trim().match(/\b([a-f0-9]{7,40})$/i)?.[1].toLowerCase();
        if (!sourceHash || !hash.toLowerCase().startsWith(sourceHash)) return;
        metadata = await withCloudflareRetry(() =>
            checkedFetch(`${base}/repository/files/${ASAR_FILE}?ref=${build.commit.id}`, {
                method: "HEAD", headers, signal: AbortSignal.timeout(30_000)
            })
        );
    } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 404) return;
        throw error;
    }
    const size = Number(metadata.headers.get("x-gitlab-size"));
    const digest = metadata.headers.get("x-gitlab-content-sha256");
    const commit = metadata.headers.get("x-gitlab-commit-id");
    if (!Number.isSafeInteger(size) || size <= 0 || !digest || !/^[a-f0-9]{64}$/i.test(digest) || !commit || !/^[a-f0-9]{40}$/i.test(commit))
        throw new Error("The Testcord build is missing its download verification details. Please try again.");

    return { url: `${origin}/${project}/-/raw/${commit}/${ASAR_FILE}`, size, digest: digest.toLowerCase() };
}

async function buildFromSource(branch: string, hash: string) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const directory = await fs.mkdtemp(join(DATA_DIR, "updater-"));
    const isFlatpak = process.platform === "linux" && !!process.env.FLATPAK_ID;
    const env = {
        ...await getBuildEnv(),
        CI: "true", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never",
        TESTCORD_HASH: hash, TESTCORD_BRANCH: branch, TESTCORD_REMOTE: TESTCORD_REPO_URL
    };
    const run = (file: string, args: string[], timeout = 120_000) => execFileAsync(
        isFlatpak ? "flatpak-spawn" : file,
        isFlatpak ? ["--host", "--env=CI=true", "--env=GIT_TERMINAL_PROMPT=0", "--env=GCM_INTERACTIVE=never", `--env=TESTCORD_HASH=${hash}`, `--env=TESTCORD_BRANCH=${branch}`, `--env=TESTCORD_REMOTE=${TESTCORD_REPO_URL}`, file, ...args] : args,
        { cwd: directory, env, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }
    );
    try {
        await run("git", ["init"]);
        await run("git", ["fetch", "--depth=1", "--no-tags", `${TESTCORD_REPO_URL}.git`, hash]);
        await run("git", ["checkout", "--detach", "FETCH_HEAD"]);
        const { file: pnpm, prefix } = getPnpmCommand(env);
        await run(pnpm, [...prefix, "install", "--frozen-lockfile"], 15 * 60_000);
        await run(pnpm, [...prefix, "buildStandalone", ...(IS_DEV ? ["--dev"] : [])], 15 * 60_000);
        return await fs.readFile(join(directory, "dist", ASAR_FILE));
    } catch (error) {
        const detail = formatWindowsBuildError(error, env) ?? error;
        throw new Error(`No prebuilt ${branch} update was available for commit ${hash.slice(0, 9)}, and building from source failed. Wait for CI to finish publishing the build, or make sure Git, Node.js 22 or newer, and pnpm are installed.\n${detail instanceof Error ? detail.message : String(detail)}`);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
}

async function calculateGitChanges(_event: unknown, requestedBranch?: string) {
    const branch = getBranch(requestedBranch);
    const commit = await fetchBranch(branch);
    if (installedHash.startsWith(commit.id) || commit.id.startsWith(installedHash)) return { changes: [], diverged: false };

    let changes: UpdateCommit[] = [];
    try {
        const data = await fetchJson<CompareResult>(`${TESTCORD_API_BASE}/repository/compare?from=${installedHash}&to=${commit.id}&straight=true`, {
            headers, signal: AbortSignal.timeout(30_000)
        });
        changes = (data.commits ?? []).map(c => ({
            hash: c.id,
            author: c.author_name,
            message: c.message.split("\n")[0]
        }));
    } catch {
        changes = [];
    }
    if (!changes.length) changes.push({ hash: commit.id, author: commit.author_name, message: commit.message.split("\n")[0] });

    return {
        diverged: false,
        changes
    };
}

async function applyUpdate(_event: unknown, requestedBranch?: string, force = false): Promise<UpdateOutcome> {
    const branch = getBranch(requestedBranch);
    const commit = await fetchBranch(branch);
    if (!force && (installedHash.startsWith(commit.id) || commit.id.startsWith(installedHash))) return "upToDate";

    const targetStat = await fs.stat(__dirname);
    if (!targetStat.isFile())
        throw new Error("Automatic updates are only supported for packaged Testcord .asar installs or Git checkouts. Please update using the Testcord installer.");

    const asset = await fetchBuild(branch, commit.id);
    const data = asset
        ? await withCloudflareRetry(() => fetchBuffer(asset.url, { headers: downloadHeaders, signal: AbortSignal.timeout(120_000) }))
        : await buildFromSource(branch, commit.id);
    if ((asset && data.length !== asset.size) || data.length < 16 || data.readUInt32LE(0) !== 4 || data.readUInt32LE(4) > data.length - 8)
        throw new Error("The Testcord update is incomplete or invalid.");
    if (asset && createHash("sha256").update(data).digest("hex") !== asset.digest)
        throw new Error("The update downloaded from Testcord GitLab failed its checksum check.");

    const temporaryFile = `${__dirname}.${randomUUID()}.tmp`;
    try {
        await fs.writeFile(temporaryFile, data, { mode: targetStat.mode, flag: "wx", flush: true });
        try {
            await fs.rename(temporaryFile, __dirname);
        } catch (error) {
            if (process.platform !== "win32" || !(error instanceof Error) || !("code" in error) || !["EPERM", "EACCES", "EBUSY"].includes(String(error.code)))
                throw error;

            const backupFile = `${temporaryFile}.bak`;
            await fs.copyFile(__dirname, backupFile, constants.COPYFILE_EXCL);
            try {
                writeFileSync(__dirname, data, { flush: true });
            } catch (writeError) {
                try {
                    writeFileSync(__dirname, readFileSync(backupFile), { flush: true });
                } catch {
                    throw new Error(`Testcord could not be updated or restored. Your previous installation is saved at ${backupFile}. Close Discord before restoring this backup.`);
                }
                await fs.rm(backupFile, { force: true });
                throw writeError;
            }
            await fs.rm(backupFile, { force: true });
        }
    } finally {
        await fs.rm(temporaryFile, { force: true });
    }

    installedHash = commit.id;
    return "updated";
}

ipcMain.handle(IpcEvents.GET_REPO, serializeErrors(() => normalizeGitRemoteToUrl(gitRemote)));
ipcMain.handle(IpcEvents.GET_UPDATES, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => calculateGitChanges(event, branch))));
// there is no git tree to diverge from in standalone builds
ipcMain.handle(IpcEvents.UPDATE, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => applyUpdate(event, branch))));
ipcMain.handle(IpcEvents.FORCE_UPDATE, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => applyUpdate(event, branch, true))));
ipcMain.handle(IpcEvents.BUILD, serializeErrors(() => true));
