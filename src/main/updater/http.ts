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
import { checkedFetch, fetchBuffer, fetchJson } from "@main/utils/http";
import { IpcEvents } from "@shared/IpcEvents";
import { normalizeGitRemoteToUrl, TESTCORD_API_BASE, TESTCORD_REPO_URL } from "@shared/repo";
import { VENCORD_USER_AGENT } from "@shared/vencordUserAgent";
import { createHash, randomUUID } from "crypto";
import { ipcMain } from "electron";
import { promises as fs } from "original-fs";

import gitHash from "~git-hash";
import gitRemote from "~git-remote";

import { ASAR_FILE, serializeErrors, UpdateCommit, UpdateOutcome, withUpdateLock } from "./common";

interface Release {
    name: string;
    assets: { links: { name: string; url: string; direct_asset_url?: string; }[]; };
}

interface CompareResult {
    commits?: {
        id: string;
        author_name: string;
        message: string;
    }[];
}

let installedHash = gitHash;

const headers = { Accept: "application/json", "User-Agent": VENCORD_USER_AGENT };

function getBranch(branch?: string) {
    const value = branch ?? RendererSettings.store.updaterBranch ?? "main";
    if (!["main", "dev", "dev2"].includes(value)) throw new Error("Please select a valid update branch.");
    return value;
}

async function fetchRelease(branch: string) {
    const tag = branch === "main" ? "latest" : branch;
    let release: Release;
    try {
        release = await fetchJson<Release>(`${TESTCORD_API_BASE}/releases/${tag}`, { headers, signal: AbortSignal.timeout(30_000) });
    } catch (error) {
        throw new Error(`Could not check the ${branch} release on Testcord GitLab. Please check your connection or select a published branch.\n${error instanceof Error ? error.message : String(error)}`);
    }
    const hash = release.name?.match(/\b([a-f0-9]{7,40})$/i)?.[1].toLowerCase();
    if (!hash) throw new Error(`The ${branch} release on Testcord GitLab is missing its build commit. Please try again once publishing finishes.`);

    const link = release.assets?.links?.find(asset => asset.name === ASAR_FILE);
    if (!link) throw new Error(`The ${branch} release on Testcord GitLab is missing ${ASAR_FILE}. Please try again once publishing finishes.`);
    const url = new URL(link.direct_asset_url ?? link.url);
    const path = url.pathname.match(/^\/([^?#]+)\/-\/raw\/([^/]+)\/(.+)$/);
    if (url.origin !== new URL(TESTCORD_REPO_URL).origin || !path)
        throw new Error("The Testcord update has an invalid download link.");

    const [, project, ref, file] = path;
    const metadata = await checkedFetch(`${url.origin}/api/v4/projects/${encodeURIComponent(project)}/repository/files/${encodeURIComponent(file)}?ref=${encodeURIComponent(ref)}`, {
        method: "HEAD", headers, signal: AbortSignal.timeout(30_000)
    });
    const size = Number(metadata.headers.get("x-gitlab-size"));
    const digest = metadata.headers.get("x-gitlab-content-sha256");
    const commit = metadata.headers.get("x-gitlab-commit-id");
    if (!Number.isSafeInteger(size) || size <= 0 || !digest || !/^[a-f0-9]{64}$/i.test(digest) || !commit || !/^[a-f0-9]{40}$/i.test(commit))
        throw new Error("The Testcord update is missing its download verification details. Please try again once publishing finishes.");

    url.pathname = `/${project}/-/raw/${commit}/${file}`;
    url.search = "";
    return { hash, asset: { browser_download_url: url.toString(), size, digest } };
}

async function calculateGitChanges(_event: unknown, requestedBranch?: string) {
    const branch = getBranch(requestedBranch);
    const release = await fetchRelease(branch);
    if (installedHash.startsWith(release.hash) || release.hash.startsWith(installedHash)) return { changes: [], diverged: false };

    let changes: UpdateCommit[] = [];
    try {
        const data = await fetchJson<CompareResult>(`${TESTCORD_API_BASE}/repository/compare?from=${installedHash}&to=${release.hash}&straight=true`, {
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
    if (!changes.length) changes.push({ hash: release.hash, author: "Testcord", message: `Update ${branch} to ${release.hash.slice(0, 7)}.` });

    return {
        diverged: false,
        changes
    };
}

async function applyUpdate(_event: unknown, requestedBranch?: string, force = false): Promise<UpdateOutcome> {
    const branch = getBranch(requestedBranch);
    const release = await fetchRelease(branch);
    if (!force && (installedHash.startsWith(release.hash) || release.hash.startsWith(installedHash))) return "upToDate";

    const { asset } = release;
    const data = await fetchBuffer(asset.browser_download_url, { signal: AbortSignal.timeout(120_000) });
    if (data.length !== asset.size || data.length < 16 || data.readUInt32LE(0) !== 4 || data.readUInt32LE(4) > data.length - 8)
        throw new Error("The update downloaded from Testcord GitLab is incomplete or invalid.");
    if (createHash("sha256").update(data).digest("hex") !== asset.digest)
        throw new Error("The update downloaded from Testcord GitLab failed its checksum check.");

    const temporaryFile = `${__dirname}.${randomUUID()}.tmp`;
    try {
        const { mode } = await fs.stat(__dirname);
        await fs.writeFile(temporaryFile, data, { mode, flag: "wx", flush: true });
        await fs.rename(temporaryFile, __dirname);
    } finally {
        await fs.rm(temporaryFile, { force: true });
    }

    installedHash = release.hash;
    return "updated";
}

ipcMain.handle(IpcEvents.GET_REPO, serializeErrors(() => normalizeGitRemoteToUrl(gitRemote)));
ipcMain.handle(IpcEvents.GET_UPDATES, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => calculateGitChanges(event, branch))));
// there is no git tree to diverge from in standalone builds
ipcMain.handle(IpcEvents.UPDATE, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => applyUpdate(event, branch))));
ipcMain.handle(IpcEvents.FORCE_UPDATE, serializeErrors((event: unknown, branch?: string) => withUpdateLock(() => applyUpdate(event, branch, true))));
ipcMain.handle(IpcEvents.BUILD, serializeErrors(() => true));
