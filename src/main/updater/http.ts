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
import { fetchBuffer, fetchJson } from "@main/utils/http";
import { IpcEvents } from "@shared/IpcEvents";
import { fetchWithForgeFallback, ForgeConfig, normalizeGitRemoteToUrl, ORDERED_FORGES } from "@shared/repo";
import { VENCORD_USER_AGENT } from "@shared/vencordUserAgent";
import { createHash, randomUUID } from "crypto";
import { ipcMain } from "electron";
import { promises as fs } from "original-fs";

import gitHash from "~git-hash";
import gitRemote from "~git-remote";

import { ASAR_FILE, serializeErrors, UpdateCommit, UpdateOutcome, withUpdateLock } from "./common";

interface ReleaseAsset {
    name: string;
    browser_download_url: string;
    size: number;
    digest?: string;
}

interface Release {
    name: string;
    assets: ReleaseAsset[];
}

interface CompareResult {
    commits?: {
        sha: string;
        author?: { login?: string; };
        commit?: { author?: { name?: string; }; message?: string; };
    }[];
}

let installedHash = gitHash;

async function forgeGet<T>(forge: ForgeConfig, endpoint: string) {
    const headers: Record<string, string> = {
        Accept: "application/json",
        "User-Agent": VENCORD_USER_AGENT
    };

    return fetchJson<T>(forge.apiBase + endpoint, { headers, signal: AbortSignal.timeout(30_000) });
}

function getBranch(branch?: string) {
    const value = branch ?? RendererSettings.store.updaterBranch ?? "main";
    if (!["main", "dev", "dev2"].includes(value)) throw new Error("Please select a valid update branch.");
    return value;
}

async function fetchRelease(forge: ForgeConfig, branch: string) {
    const tag = branch === "main" ? "latest" : branch;
    const release = await forgeGet<Release>(forge, `/releases/tags/${tag}`);
    const hash = release.name?.match(/\b([a-f0-9]{7,40})$/i)?.[1].toLowerCase();
    if (!hash) throw new Error(`The ${branch} release on ${forge.name} is missing its build commit. Please try again once publishing finishes.`);

    const asset = release.assets?.find(asset => asset.name === ASAR_FILE);
    if (!asset?.browser_download_url || !asset.size) throw new Error(`The ${branch} release on ${forge.name} is missing ${ASAR_FILE}. Please try again once publishing finishes.`);

    return { hash, asset, forge };
}

async function calculateGitChanges(_event: unknown, requestedBranch?: string) {
    const branch = getBranch(requestedBranch);
    const release = await fetchWithForgeFallback(forge => fetchRelease(forge, branch));
    if (installedHash.startsWith(release.hash) || release.hash.startsWith(installedHash)) return { changes: [], diverged: false };

    let changes: UpdateCommit[] = [];
    try {
        const data = await forgeGet<CompareResult>(release.forge, `/compare/${installedHash}...${release.hash}`);
        changes = (data.commits ?? []).map(c => ({
            hash: c.sha,
            author: c.author?.login ?? c.commit?.author?.name ?? "Unknown Author",
            message: (c.commit?.message ?? "").split("\n")[0]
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
    const release = await fetchWithForgeFallback(forge => fetchRelease(forge, branch));
    if (!force && (installedHash.startsWith(release.hash) || release.hash.startsWith(installedHash))) return "upToDate";

    let lastErr: unknown;
    let data: Buffer | null = null;
    for (const forge of [release.forge, ...ORDERED_FORGES.filter(forge => forge !== release.forge)]) {
        try {
            const candidate = forge === release.forge ? release : await fetchRelease(forge, branch);
            if (candidate.hash !== release.hash) throw new Error(`The ${forge.name} mirror has not published this update yet.`);

            const { asset } = candidate;
            const downloaded = await fetchBuffer(asset.browser_download_url, { signal: AbortSignal.timeout(120_000) });
            if (downloaded.length !== asset.size || downloaded.length < 16 || downloaded.readUInt32LE(0) !== 4 || downloaded.readUInt32LE(4) > downloaded.length - 8)
                throw new Error(`The update downloaded from ${forge.name} is incomplete or invalid.`);
            if (asset.digest?.startsWith("sha256:") && createHash("sha256").update(downloaded).digest("hex") !== asset.digest.slice(7))
                throw new Error(`The update downloaded from ${forge.name} failed its checksum check.`);

            data = downloaded;
            break;
        } catch (err) {
            lastErr = err;
        }
    }

    if (!data) throw lastErr ?? new Error("Failed to download update");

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
