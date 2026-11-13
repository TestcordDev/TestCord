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
    submenu?: MenuItem[];
}

function fixture() {
    const listeners = new Map<string, (event: unknown, available: boolean) => void>();
    const Menu = {
        buildFromTemplate(template: MenuItem[]) {
            return {
                items: template,
                getMenuItemById: (id: string) => template.flatMap(item => [item, ...item.submenu ?? []]).find(item => item.id === id)
            };
        }
    };
    const tray = loadModule<typeof TrayMenu>("main/trayMenu.ts", {
        "@shared/IpcEvents": { IpcEvents },
        "@shared/vencordUserAgent": { gitHash: "123456789" },
        "./utils/constants": { SETTINGS_DIR: "settings", THEMES_DIR: "themes" },
        "file://about.html?minify": "",
        electron: {
            Menu,
            ipcMain: { on: (event: string, listener: (event: unknown, available: boolean) => void) => listeners.set(event, listener) }
        }
    });
    tray.patchTrayMenu();
    return {
        Menu,
        setUpdateState(available: boolean) {
            const listener = listeners.get(IpcEvents.SET_TRAY_UPDATE_STATE);
            assert.ok(listener);
            listener({}, available);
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
