/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * fallback for `hostUpdateHook.ts`. scans for a newer squirrel sibling
 * `app-VERSION` directory on quit and re-applies the patch there.
 */

import { app } from "electron";
import EventEmitter from "events";
import { dirname, join } from "path";

import { findStaleSibling, patchResourcesDir } from "./applyHostPatch";

function patchLatest() {
    if (process.env.DISABLE_UPDATER_AUTO_PATCHING) return;

    try {
        const stale = findStaleSibling(dirname(process.execPath));
        if (stale) patchResourcesDir(stale, join(__dirname, "patcher.js"));
    } catch (err) {
        console.error("[Testcord] Failed to repatch latest host update", err);
    }
}

if (process.platform === "win32" || process.platform === "linux") {
    const originalEmit = EventEmitter.prototype.emit;
    EventEmitter.prototype.emit = function (this: EventEmitter, type: string | symbol) {
        if (type === "host-updated") {
            patchLatest();
        }

        switch (arguments.length) {
            case 1: return originalEmit.call(this, type);
            case 2: return originalEmit.call(this, type, arguments[1]);
            case 3: return originalEmit.call(this, type, arguments[1], arguments[2]);
            default: return originalEmit.apply(this, arguments as unknown as [string | symbol, ...any[]]);
        }
    };

    // Try to patch latest on before-quit
    // Discord's Win32 updater will call app.quit() on restart and open new version on will-quit
    app.on("before-quit", patchLatest);
}
