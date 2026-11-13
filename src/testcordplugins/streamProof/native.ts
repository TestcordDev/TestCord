/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { BrowserWindow, IpcMainInvokeEvent } from "electron";

function isStreamProofEnabled(): boolean {
    return RendererSettings.store.plugins?.StreamProof?.enabled === true;
}

async function ensureStreamProofEnabled(): Promise<boolean> {
    if (isStreamProofEnabled()) return true;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    return isStreamProofEnabled();
}

function getWin(event: IpcMainInvokeEvent): BrowserWindow | null {
    try {
        return BrowserWindow.fromWebContents(event.sender);
    } catch {
        return null;
    }
}

export async function setContentProtection(event: IpcMainInvokeEvent, enabled: boolean): Promise<boolean> {
    if (enabled && !await ensureStreamProofEnabled()) {
        return false;
    }

    try {
        const win = getWin(event);
        if (win && !win.isDestroyed()) {
            win.setContentProtection(Boolean(enabled));
            return true;
        }
    } catch (err) {
        console.error("[StreamProof Native] Failed to set content protection:", err);
    }
    return false;
}
