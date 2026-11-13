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

import "./updater";
import "./ipcPlugins";
import "./settings";

import { debounce } from "@shared/debounce";
import { IpcEvents } from "@shared/IpcEvents";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, systemPreferences, type WebContents } from "electron";
import { FSWatcher, mkdirSync, readFileSync, watch } from "fs";
import { open, readdir, readFile, unlink, writeFile } from "fs/promises";
import { release } from "os";
import { join } from "path";

import { registerCspIpcHandlers } from "./csp/manager";
import { registerPrivacyIpcHandlers } from "./privacy/ipc";
import { getThemeInfo, stripBOM, UserThemeHeader } from "./themes";
import { ALLOWED_PROTOCOLS, QUICK_CSS_PATH, SETTINGS_DIR, THEMES_DIR } from "./utils/constants";
import { ensureSafePath } from "./utils/ensureSafePath";
import { makeLinksOpenExternally } from "./utils/externalLinks";

const RENDERER_CSS_PATH = join(__dirname, "renderer.css");

mkdirSync(THEMES_DIR, { recursive: true });

registerCspIpcHandlers();
registerPrivacyIpcHandlers();

function readCss() {
    return readFile(QUICK_CSS_PATH, "utf-8").catch(() => "");
}

async function listThemes(): Promise<UserThemeHeader[]> {
    const files = await readdir(THEMES_DIR).catch(() => []);

    const themeInfo: UserThemeHeader[] = [];

    for (const fileName of files) {
        if (!fileName.endsWith(".css")) continue;

        const data = await getThemeData(fileName).then(stripBOM).catch(() => null);
        if (data == null) continue;

        themeInfo.push(getThemeInfo(data, fileName));
    }

    return themeInfo;
}

function getThemeData(fileName: string) {
    fileName = fileName.replace(/\?v=\d+$/, "");
    const safePath = ensureSafePath(THEMES_DIR, fileName);
    if (!safePath) return Promise.reject(`Unsafe path ${fileName}`);
    return readFile(safePath, "utf-8");
}

ipcMain.handle(IpcEvents.OPEN_QUICKCSS, () => shell.openPath(QUICK_CSS_PATH));

ipcMain.handle(IpcEvents.OPEN_EXTERNAL, (_, url) => {
    try {
        var { protocol } = new URL(url);
    } catch {
        throw "Malformed URL";
    }
    if (!ALLOWED_PROTOCOLS.includes(protocol))
        throw "Disallowed protocol.";

    shell.openExternal(url)
        .catch(err => console.error("[Vencord] Failed to open external link", url, err));
});

const SAFE_THEME_FILE_RE = /^[^\\/]+\.css$/i;

ipcMain.handle(IpcEvents.GET_QUICK_CSS, () => readCss());
ipcMain.handle(IpcEvents.SET_QUICK_CSS, (_, css) =>
    writeFile(QUICK_CSS_PATH, css, "utf-8")
);

ipcMain.handle(IpcEvents.GET_THEMES_LIST, () => listThemes());
ipcMain.handle(IpcEvents.GET_THEME_DATA, (_, fileName) => getThemeData(fileName));
ipcMain.handle(IpcEvents.UPLOAD_THEME, (_, fileName, fileData) => {
    if (typeof fileName !== "string" || !SAFE_THEME_FILE_RE.test(fileName) || typeof fileData !== "string") {
        return Promise.reject(`Unsafe path ${fileName}`);
    }
    const safePath = ensureSafePath(THEMES_DIR, fileName);
    if (!safePath) return Promise.reject(`Unsafe path ${fileName}`);
    return writeFile(safePath, fileData, "utf-8");
});
ipcMain.handle(IpcEvents.DELETE_THEME, (_, fileName) => {
    if (typeof fileName !== "string" || !SAFE_THEME_FILE_RE.test(fileName)) {
        return Promise.reject(`Unsafe path ${fileName}`);
    }
    const safePath = ensureSafePath(THEMES_DIR, fileName);
    if (!safePath) return Promise.reject(`Unsafe path ${fileName}`);
    return unlink(safePath);
});
ipcMain.handle(IpcEvents.GET_THEME_SYSTEM_VALUES, () => {
    let accentColor = systemPreferences.getAccentColor?.() ?? "";

    if (accentColor.length && accentColor[0] !== "#") {
        accentColor = `#${accentColor}`;
    }

    return {
        "os-accent-color": accentColor
    };
});

ipcMain.handle(IpcEvents.OPEN_THEMES_FOLDER, () => shell.openPath(THEMES_DIR));
ipcMain.handle(IpcEvents.OPEN_SETTINGS_FOLDER, () => shell.openPath(SETTINGS_DIR));

const watcherSubscribers = new Set<WebContents>();
let fsWatchers = [] as FSWatcher[];
let watchersStarting = false;
let watcherGeneration = 0;

function broadcastToWatchers(channel: string, data: unknown) {
    for (const wc of watcherSubscribers) {
        if (wc.isDestroyed()) {
            watcherSubscribers.delete(wc);
        } else {
            wc.postMessage(channel, data);
        }
    }
}

function stopFileWatchers() {
    watcherGeneration++;
    for (const w of fsWatchers) w.close();
    fsWatchers = [];
    watchersStarting = false;
}

function ensureFileWatchers() {
    if (fsWatchers.length > 0 || watchersStarting) return;
    watchersStarting = true;
    const generation = watcherGeneration;

    const themesWatcher = watch(THEMES_DIR, { persistent: false }, debounce(() => {
        broadcastToWatchers(IpcEvents.THEME_UPDATE, void 0);
    }));
    fsWatchers.push(themesWatcher);

    if (IS_DEV) {
        try {
            const rendererCssWatcher = watch(RENDERER_CSS_PATH, { persistent: false }, async () => {
                broadcastToWatchers(IpcEvents.RENDERER_CSS_UPDATE, await readFile(RENDERER_CSS_PATH, "utf-8"));
            });
            fsWatchers.push(rendererCssWatcher);
        } catch { }
    }

    open(QUICK_CSS_PATH, "a+").then(fd => {
        fd.close();
        if (generation !== watcherGeneration || watcherSubscribers.size === 0) return;
        const quickCssWatcher = watch(QUICK_CSS_PATH, { persistent: false }, debounce(async () => {
            broadcastToWatchers(IpcEvents.QUICK_CSS_UPDATE, await readCss());
        }, 50));
        fsWatchers.push(quickCssWatcher);
    }).catch(() => { }).finally(() => {
        if (generation === watcherGeneration) watchersStarting = false;
    });
}

ipcMain.handle(IpcEvents.INIT_FILE_WATCHERS, ({ sender }) => {
    if (sender.isDestroyed()) return;
    if (!watcherSubscribers.has(sender)) {
        watcherSubscribers.add(sender);
        sender.once("destroyed", () => {
            watcherSubscribers.delete(sender);
            if (watcherSubscribers.size === 0) {
                stopFileWatchers();
            }
        });
    }
    ensureFileWatchers();
});

ipcMain.on(IpcEvents.GET_MONACO_THEME, e => {
    e.returnValue = nativeTheme.shouldUseDarkColors ? "vs-dark" : "vs-light";
});

let monacoWin: BrowserWindow | null = null;

ipcMain.handle(IpcEvents.OPEN_MONACO_EDITOR, async () => {
    if (monacoWin && !monacoWin.isDestroyed()) {
        monacoWin.show();
        monacoWin.focus();
        return;
    }

    monacoWin = new BrowserWindow({
        title: "Testcord QuickCSS Editor",
        autoHideMenuBar: true,
        darkTheme: true,
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e1e" : "white",
        webPreferences: {
            preload: join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
    });

    monacoWin.once("closed", () => { monacoWin = null; });

    // Intercept quit shortcuts so they don't quit the main application
    monacoWin.webContents.on("before-input-event", (e, input) => {
        if (input.type !== "keyDown") return;

        const key = input.key.toLowerCase();
        const isQuit = (input.control && !input.alt && !input.shift && key === "q")
            || (input.alt && !input.control && !input.shift && key === "f4");

        if (isQuit) {
            e.preventDefault();
            monacoWin?.close();
        }
    });

    makeLinksOpenExternally(monacoWin);
    monacoWin.webContents.on("will-navigate", e => e.preventDefault());

    await monacoWin.loadURL(DESKTOP_MONACO_EDITOR_URL);
});

let isConfirmingQuit = false;
let quitApproved = false;

app.on("before-quit", async event => {
    if (quitApproved) return;
    if (monacoWin && !monacoWin.isDestroyed() && !monacoWin.isVisible()) {
        event.preventDefault();
        if (isConfirmingQuit) return;
        isConfirmingQuit = true;
        try {
            const result = await dialog.showMessageBox({
                type: "question",
                buttons: ["Cancel", "Close Anyway"],
                defaultId: 0,
                cancelId: 0,
                title: "QuickCSS Editor Open",
                message: "QuickCSS editor is still open in the background.",
                detail: "Do you want to close Discord anyway? This will also close the QuickCSS editor."
            });

            if (result.response === 1) {
                quitApproved = true;
                app.exit();
            }
        } finally {
            isConfirmingQuit = false;
        }
    }
});

ipcMain.handle(IpcEvents.GET_RENDERER_CSS, () => readFile(RENDERER_CSS_PATH, "utf-8"));

if (IS_DISCORD_DESKTOP) {
    let rendererJsCache: string | undefined;
    ipcMain.on(IpcEvents.PRELOAD_GET_RENDERER_JS, e => {
        rendererJsCache ??= readFileSync(join(__dirname, "renderer.js"), "utf-8");
        e.returnValue = rendererJsCache;
    });
}

const SUPPORTS_WINDOWS_MATERIAL = process.platform === "win32" && Number(release().split(".")[2]) >= 22621;

ipcMain.on(IpcEvents.SUPPORTS_WINDOWS_MATERIAL, e => {
    e.returnValue = SUPPORTS_WINDOWS_MATERIAL;
});
