/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcEvents } from "@shared/IpcEvents";
import { gitHash } from "@shared/vencordUserAgent";
import { BrowserWindow, ipcMain, Menu, MenuItem, MenuItemConstructorOptions, shell, WebContents } from "electron";
import aboutHtml from "file://about.html?minify";
import { readFileSync } from "fs";
import { join } from "path";

import { RendererSettings } from "./settings";
import { SETTINGS_DIR, THEMES_DIR } from "./utils/constants";

let cachedUpdateAvailable = false;
let trayUpdateItem: MenuItem | null = null;
let trayRendererContents: WebContents | null = null;

ipcMain.on(IpcEvents.SET_TRAY_UPDATE_STATE, (event, available: boolean) => {
    if (event?.sender && !event.sender.isDestroyed?.()) {
        trayRendererContents = event.sender;
    }
    cachedUpdateAvailable = available;
    if (trayUpdateItem) trayUpdateItem.label = available ? "Update Testcord" : "Check for Updates";
});

function getTargetWebContents(): WebContents | undefined {
    if (trayRendererContents && !trayRendererContents.isDestroyed?.()) {
        return trayRendererContents;
    }
    const windows = BrowserWindow.getAllWindows().filter(w => w !== aboutWindow && !w.isDestroyed?.());
    const discordWindow = windows.find(w => /^https:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\//i.test(w.webContents?.getURL?.() ?? ""));
    return (discordWindow ?? BrowserWindow.getFocusedWindow() ?? windows[0])?.webContents;
}

function sendToRenderer(event: IpcEvents): void {
    getTargetWebContents()?.send(event);
}

const isTrayMenu = (template: MenuItemConstructorOptions[]) =>
    template.at(-1)?.role === "quit";

let aboutWindow: BrowserWindow | null = null;

const ABOUT_ICON_FALLBACK_URL = "https://git.testcord.dev/testcord-devs/testcord/-/raw/main/testcord-icon.svg";
const ABOUT_LEGACY_ICON_FALLBACK_URL = "https://git.testcord.dev/testcord-devs/testcord/-/raw/main/browser/TestCordLogo_Legacy.webp";

function getAboutIconSrc(): string {
    const useLegacy = RendererSettings.plain.useLegacyTestcordIcons === true;
    const fileName = useLegacy ? "TestCordLogo_Legacy.webp" : "TestCordLogo.png";
    const mime = useLegacy ? "image/webp" : "image/png";
    try {
        const bytes = readFileSync(join(__dirname, "assets", fileName));
        return `data:${mime};base64,${bytes.toString("base64")}`;
    } catch {
        return useLegacy ? ABOUT_LEGACY_ICON_FALLBACK_URL : ABOUT_ICON_FALLBACK_URL;
    }
}

function openAboutWindow() {
    if (aboutWindow) {
        aboutWindow.focus();
        return;
    }

    aboutWindow = new BrowserWindow({
        center: true,
        autoHideMenuBar: true,
        height: 525,
        width: 900
    });

    aboutWindow.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: "deny" };
    });

    aboutWindow.webContents.on("will-navigate", (e, url) => {
        e.preventDefault();
        shell.openExternal(url);
    });

    const aboutParams = aboutHtml
        .replaceAll("{{VERSION}}", VERSION)
        .replaceAll("{{GIT_HASH}}", gitHash) // change to gitHashShort if/when its added
        .replaceAll("{{ICON_SRC}}", getAboutIconSrc());
    const base64Html = Buffer.from(aboutParams).toString("base64");
    aboutWindow.loadURL(`data:text/html;base64,${base64Html}`);
    aboutWindow.on("closed", () => {
        aboutWindow = null;
    });
}

function createVencordMenuItems(): MenuItemConstructorOptions[] {
    return [
        { type: "separator" },
        {
            id: "testcord",
            label: "Testcord",
            submenu: [
                {
                    label: "About Testcord",
                    click: () => openAboutWindow()
                },
                {
                    id: "testcord-update",
                    label: cachedUpdateAvailable ? "Update Testcord" : "Check for Updates",
                    click: () => sendToRenderer(IpcEvents.TRAY_CHECK_UPDATES)
                },
                {
                    label: "Repair Testcord",
                    click: () => sendToRenderer(IpcEvents.TRAY_REPAIR)
                },
                { type: "separator" },
                {
                    label: "Open Settings Folder",
                    click: () => shell.openPath(SETTINGS_DIR)
                },
                {
                    label: "Open Themes Folder",
                    click: () => shell.openPath(THEMES_DIR)
                }
            ]
        }
    ];
}

export function patchTrayMenu(): void {
    const originalBuildFromTemplate = Menu.buildFromTemplate;

    Menu.buildFromTemplate = function (template: MenuItemConstructorOptions[]) {
        if (isTrayMenu(template) && !template.some(item => item.id === "testcord")) {
            const separatorIndex = template.findIndex(item => item.type === "separator");
            const insertIndex = separatorIndex !== -1 ? separatorIndex : template.length - 1;
            template.splice(insertIndex, 0, ...createVencordMenuItems());
        }

        const menu = originalBuildFromTemplate.call(this, template);
        if (isTrayMenu(template)) trayUpdateItem = menu.getMenuItemById("testcord-update") ?? null;
        return menu;
    };
}
