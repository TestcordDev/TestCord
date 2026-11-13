/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { DATA_DIR } from "@main/utils/constants";
import { app, session } from "electron";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import { join } from "path";

const PRELOAD_FILENAME = "vc-blockKrisp-preload.js";
const PRELOAD_SRC = [
    "try{",
    "var od=process.dlopen;",
    "if(od){",
    "process.dlopen=function(t,f){",
    "if(f&&(f.includes('discord_krisp')||f.includes('krisp')))return;",
    "return od.apply(this,arguments)",
    "}",
    "}",
    "}catch(e){}"
].join("");

function isEnabled() {
    return RendererSettings.store.plugins?.BlockKrisp?.enabled === true;
}

let syncChain: Promise<void> = Promise.resolve();

function sync() {
    syncChain = syncChain.then(async () => {
        try {
            const { defaultSession } = session;
            if (!defaultSession) return;

            const preloadPath = join(DATA_DIR, PRELOAD_FILENAME);
            const others = defaultSession.getPreloads().filter(p => !p.endsWith(PRELOAD_FILENAME));

            if (!isEnabled()) {
                defaultSession.setPreloads(others);
                await unlink(preloadPath).catch(() => { });
                return;
            }

            await mkdir(DATA_DIR, { recursive: true });
            const existing = await readFile(preloadPath, "utf-8").catch(() => null);
            if (existing !== PRELOAD_SRC) {
                await writeFile(preloadPath, PRELOAD_SRC, "utf-8");
            }

            const currentOthers = defaultSession.getPreloads().filter(p => !p.endsWith(PRELOAD_FILENAME));
            defaultSession.setPreloads([...currentOthers, preloadPath]);
        } catch (e) {
            console.error("[vc-blockKrisp] Failed to sync Krisp-blocking preload:", e);
        }
    });
}

app.on("browser-window-created", sync);
RendererSettings.addChangeListener("plugins.BlockKrisp.enabled" as any, sync);
if (app.isReady()) {
    sync();
} else {
    void app.whenReady().then(sync);
}
