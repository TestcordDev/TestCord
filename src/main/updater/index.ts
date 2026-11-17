/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcEvents } from "@shared/IpcEvents";
import { normalizeGitRemoteToUrl } from "@shared/repo";
import { ipcMain } from "electron";
import { existsSync } from "fs";
import { join } from "path";

import gitRemote from "~git-remote";

import { serializeErrors } from "./common";

if (!IS_UPDATER_DISABLED) {
    const hasSource = [join(__dirname, "../.."), join(__dirname, "..")].some(root =>
        existsSync(join(root, ".git")) && existsSync(join(root, "scripts/build/build.mjs"))
    );
    require(IS_STANDALONE && !hasSource ? "./http" : "./git");
} else {
    ipcMain.handle(IpcEvents.GET_REPO, serializeErrors(() => normalizeGitRemoteToUrl(gitRemote)));
    ipcMain.handle(IpcEvents.GET_UPDATES, serializeErrors(() => ({ changes: [], diverged: false })));
    ipcMain.handle(IpcEvents.UPDATE, serializeErrors(() => "upToDate" as const));
    ipcMain.handle(IpcEvents.FORCE_UPDATE, serializeErrors(() => "upToDate" as const));
    ipcMain.handle(IpcEvents.BUILD, serializeErrors(() => false));
}
