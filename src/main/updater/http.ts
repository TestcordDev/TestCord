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

import { fetchBuffer, fetchJson } from "@main/utils/http";
import { IpcEvents } from "@shared/IpcEvents";
import { fetchWithForgeFallback, ForgeConfig, normalizeGitRemoteToUrl, ORDERED_FORGES } from "@shared/repo";
import { VENCORD_USER_AGENT } from "@shared/vencordUserAgent";
import { ipcMain } from "electron";
import { writeFileSync } from "original-fs";

import gitHash from "~git-hash";
import gitRemote from "~git-remote";

import { ASAR_FILE, serializeErrors, UpdateOutcome } from "./common";

let PendingUpdateUrls: string[] = [];

async function forgeGet<T = any>(forge: ForgeConfig, endpoint: string) {
    const headers: Record<string, string> = {
        Accept: forge.id === "github" ? "application/vnd.github+json" : "application/json",
        "User-Agent": VENCORD_USER_AGENT
    };

    return fetchJson<T>(forge.apiBase + endpoint, { headers });
}

async function apiGetWithFallback<T = any>(endpoint: string) {
    return fetchWithForgeFallback(forge => forgeGet<T>(forge, endpoint));
}

async function calculateGitChanges() {
    const isOutdated = await fetchUpdate();
    if (!isOutdated) return { changes: [], diverged: false };

    const data = await apiGetWithFallback(`/compare/${gitHash}...HEAD`);

    return {
        diverged: false,
        changes: (data.commits ?? []).map((c: any) => ({
            hash: c.sha,
            author: c.author?.login ?? c.commit?.author?.name ?? "Unknown Author",
            message: (c.commit?.message ?? "").split("\n")[0]
        }))
    };
}

async function fetchUpdate() {
    const data = await apiGetWithFallback("/releases/latest");

    const releaseTitle: string = data.name || data.tag_name || "";
    const hash = releaseTitle.slice(releaseTitle.lastIndexOf(" ") + 1);
    if (hash === gitHash)
        return false;

    const assets: any[] = Array.isArray(data.assets) ? data.assets : [];
    const asset = assets.find(a => a.name === ASAR_FILE);
    if (!asset?.browser_download_url) return false;

    const urls = [
        asset.browser_download_url,
        ...ORDERED_FORGES.map(f => `${f.releaseDownloadBase}${ASAR_FILE}`)
    ];
    PendingUpdateUrls = [...new Set(urls)];

    return true;
}

async function applyUpdate() {
    if (!PendingUpdateUrls.length) return true;

    let lastErr: unknown;
    let data: Buffer | null = null;
    for (const url of PendingUpdateUrls) {
        try {
            data = await fetchBuffer(url);
            break;
        } catch (err) {
            lastErr = err;
        }
    }

    if (!data) throw lastErr ?? new Error("Failed to download update");

    writeFileSync(__dirname, data, { flush: true });

    PendingUpdateUrls = [];

    return true;
}

ipcMain.handle(IpcEvents.GET_REPO, serializeErrors(() => normalizeGitRemoteToUrl(gitRemote)));
ipcMain.handle(IpcEvents.GET_UPDATES, serializeErrors(calculateGitChanges));
// there is no git tree to diverge from in standalone builds
ipcMain.handle(IpcEvents.UPDATE, serializeErrors(async (): Promise<UpdateOutcome> => (await fetchUpdate() ? "updated" : "upToDate")));
ipcMain.handle(IpcEvents.FORCE_UPDATE, serializeErrors(async (): Promise<UpdateOutcome> => (await fetchUpdate() ? "updated" : "upToDate")));
ipcMain.handle(IpcEvents.BUILD, serializeErrors(applyUpdate));
