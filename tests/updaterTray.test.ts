/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import type * as TrayMenu from "../src/main/trayMenu.ts";
import { IpcEvents } from "../src/shared/IpcEvents.ts";
import { loadModule } from "./updaterHarness.ts";

interface MenuItem {
    id?: string;
    label?: string;
    role?: string;
    type?: string;
    click?: () => void;
    submenu?: MenuItem[];
}

interface MockWebContents {
    send: (channel: string) => void;
    isDestroyed: () => boolean;
    getURL: () => string;
}

interface MockWindow {
    webContents: MockWebContents;
}

function fixture(windows: MockWindow[] = [], focused: MockWindow | null = null, options: {
    useLegacyTestcordIcons?: boolean;
    aboutHtml?: string;
    loadedUrls?: string[];
    readFileSync?: (path: string) => Buffer;
} = {}) {
    const listeners = new Map<string, (event: { sender?: MockWebContents; }, available: boolean) => void>();
    const settingsState = { useLegacyTestcordIcons: options.useLegacyTestcordIcons ?? false };
    const loadedUrls = options.loadedUrls ?? [];
    const Menu = {
        buildFromTemplate(template: MenuItem[]) {
            return {
                items: template,
                getMenuItemById: (id: string) => template.flatMap(item => [item, ...item.submenu ?? []]).find(item => item.id === id)
            };
        }
    };
    class MockBrowserWindow {
        static getFocusedWindow = () => focused;
        static getAllWindows = () => windows;
        private closeHandler?: () => void;
        webContents = {
            setWindowOpenHandler() { },
            on() { }
        };
        focus() { }
        loadURL(url: string) {
            loadedUrls.push(url);
        }
        on(event: string, handler: () => void) {
            if (event === "closed") this.closeHandler = handler;
        }
        close() {
            this.closeHandler?.();
        }
    }
    const createdWindows: MockBrowserWindow[] = [];
    const BrowserWindow = new Proxy(MockBrowserWindow, {
        construct(target, args) {
            const instance = new target();
            createdWindows.push(instance);
            return instance;
        }
    });
    const tray = loadModule<typeof TrayMenu>("main/trayMenu.ts", {
        "@shared/IpcEvents": { IpcEvents },
        "@shared/vencordUserAgent": { gitHash: "123456789" },
        "./settings": { RendererSettings: { plain: settingsState } },
        "./utils/constants": { SETTINGS_DIR: "settings", THEMES_DIR: "themes" },
        "file://about.html?minify": options.aboutHtml ?? "",
        ...(options.readFileSync ? { fs: { readFileSync: options.readFileSync } } : {}),
        electron: {
            BrowserWindow,
            Menu,
            ipcMain: { on: (event: string, listener: (event: { sender?: MockWebContents; }, available: boolean) => void) => listeners.set(event, listener) }
        }
    }, { VERSION: "1.0.0", __dirname: "/mock" });
    tray.patchTrayMenu();
    return {
        Menu,
        settingsState,
        loadedUrls,
        createdWindows,
        setUpdateState(available: boolean, sender?: MockWebContents) {
            const listener = listeners.get(IpcEvents.SET_TRAY_UPDATE_STATE);
            assert.ok(listener);
            listener(sender ? { sender } : {}, available);
        }
    };
}

test("the existing tray menu reflects update state without being rebuilt", () => {
    const f = fixture();
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const updateItem = menu.items.find(item => item.id === "testcord")?.submenu?.[1];
    assert.ok(updateItem);
    assert.equal(updateItem.label, "Check for Updates");
    f.setUpdateState(true);
    assert.equal(updateItem.label, "Update Testcord");
    f.setUpdateState(false);
    assert.equal(updateItem.label, "Check for Updates");
});

test("a rebuilt tray menu uses the current update state", () => {
    const f = fixture();
    f.setUpdateState(true);
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const updateItem = menu.items.find(item => item.id === "testcord")?.submenu?.[1];
    assert.ok(updateItem);
    assert.equal(updateItem.label, "Update Testcord");
    f.setUpdateState(false);
    assert.equal(updateItem.label, "Check for Updates");
});

test("unrelated menus do not disconnect the tray update item", () => {
    const f = fixture();
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const updateItem = menu.items.find(item => item.id === "testcord")?.submenu?.[1];
    assert.ok(updateItem);
    f.Menu.buildFromTemplate([{ label: "Context menu" }]);
    f.setUpdateState(true);
    assert.equal(updateItem.label, "Update Testcord");
});

test("tray update and repair actions target the registered renderer even when another window is focused", () => {
    const sentToDiscord: string[] = [];
    const sentToAbout: string[] = [];
    const aboutWindow: MockWindow = {
        webContents: {
            send: channel => sentToAbout.push(channel),
            isDestroyed: () => false,
            getURL: () => "data:text/html,about"
        }
    };
    const discordWindow: MockWindow = {
        webContents: {
            send: channel => sentToDiscord.push(channel),
            isDestroyed: () => false,
            getURL: () => "https://discord.com/channels/@me"
        }
    };
    const f = fixture([aboutWindow, discordWindow], aboutWindow);
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const submenu = menu.items.find(item => item.id === "testcord")?.submenu;
    assert.ok(submenu);
    const updateItem = submenu[1];
    const repairItem = submenu[2];

    f.setUpdateState(false, discordWindow.webContents);
    updateItem.click?.();
    repairItem.click?.();

    assert.deepEqual(sentToDiscord, [IpcEvents.TRAY_CHECK_UPDATES, IpcEvents.TRAY_REPAIR]);
    assert.deepEqual(sentToAbout, []);
});

test("tray actions fall back to the Discord window when no renderer sender is tracked", () => {
    const sentToDiscord: string[] = [];
    const sentToOther: string[] = [];
    const otherWindow: MockWindow = {
        webContents: {
            send: channel => sentToOther.push(channel),
            isDestroyed: () => false,
            getURL: () => "data:text/html,editor"
        }
    };
    const discordWindow: MockWindow = {
        webContents: {
            send: channel => sentToDiscord.push(channel),
            isDestroyed: () => false,
            getURL: () => "https://canary.discord.com/channels/@me"
        }
    };
    const f = fixture([otherWindow, discordWindow], otherWindow);
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const updateItem = menu.items.find(item => item.id === "testcord")?.submenu?.[1];
    assert.ok(updateItem);

    updateItem.click?.();
    assert.deepEqual(sentToDiscord, [IpcEvents.TRAY_CHECK_UPDATES]);
    assert.deepEqual(sentToOther, []);
});

test("about window icon switches between new and legacy assets based on useLegacyTestcordIcons", () => {
    const readPaths: string[] = [];
    const f = fixture([], null, {
        aboutHtml: "<img src=\"{{ICON_SRC}}\" />",
        readFileSync(path: string) {
            readPaths.push(path.replace(/\\/g, "/"));
            return Buffer.from(path.endsWith(".webp") ? "LEGACY_WEBP" : "NEW_PNG");
        }
    });
    const menu = f.Menu.buildFromTemplate([{ role: "quit" }]);
    const aboutItem = menu.items.find(item => item.id === "testcord")?.submenu?.[0];
    assert.ok(aboutItem);

    aboutItem.click?.();
    const firstHtml = Buffer.from(f.loadedUrls[0].replace(/^data:text\/html;base64,/, ""), "base64").toString("utf8");
    assert.ok(firstHtml.includes(`data:image/png;base64,${Buffer.from("NEW_PNG").toString("base64")}`));
    assert.ok(readPaths[0].endsWith("/assets/TestCordLogo.png"));
    f.createdWindows[0].close();

    f.settingsState.useLegacyTestcordIcons = true;
    aboutItem.click?.();
    const secondHtml = Buffer.from(f.loadedUrls[1].replace(/^data:text\/html;base64,/, ""), "base64").toString("utf8");
    assert.ok(secondHtml.includes(`data:image/webp;base64,${Buffer.from("LEGACY_WEBP").toString("base64")}`));
    assert.ok(readPaths[1].endsWith("/assets/TestCordLogo_Legacy.webp"));
});
