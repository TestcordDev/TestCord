/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BrowserWindow } from "electron";

function getWin(event: Electron.IpcMainInvokeEvent) {
    return BrowserWindow.fromWebContents(event.sender);
}

export function closeWindow(event: Electron.IpcMainInvokeEvent) {
    getWin(event)?.close();
}

export function minimizeWindow(event: Electron.IpcMainInvokeEvent) {
    getWin(event)?.minimize();
}

export function maximizeWindow(event: Electron.IpcMainInvokeEvent) {
    const win = getWin(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
}

export function isMaximized(event: Electron.IpcMainInvokeEvent): boolean {
    return getWin(event)?.isMaximized() ?? false;
}
