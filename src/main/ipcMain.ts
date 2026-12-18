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
import { normalizeOnlineThemeUrl, type OnlineThemeFetchResult } from "@shared/themeLinks";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, systemPreferences } from "electron";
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
import { readCappedText, safeFetch } from "./utils/safeFetch";

const RENDERER_CSS_PATH = join(__dirname, "renderer.css");
const THEME_HEADER_CHUNK_BYTES = 8192;

mkdirSync(THEMES_DIR, { recursive: true });

registerCspIpcHandlers();
registerPrivacyIpcHandlers();

function readCss() {
    return readFile(QUICK_CSS_PATH, "utf-8").catch(() => "");
}

async function readThemeHeaderData(fileName: string): Promise<string | null> {
    const safePath = ensureSafePath(THEMES_DIR, fileName);
    if (!safePath) return null;

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
        handle = await open(safePath, "r");
        const buf = Buffer.allocUnsafe(THEME_HEADER_CHUNK_BYTES);
        const { bytesRead } = await handle.read(buf, 0, THEME_HEADER_CHUNK_BYTES, 0);
        const chunk = stripBOM(buf.toString("utf-8", 0, bytesRead));
        if (bytesRead < THEME_HEADER_CHUNK_BYTES) return chunk;
        const start = chunk.indexOf("/**");
        if (start !== -1 && chunk.indexOf("*/", start + 3) !== -1) {
            return chunk;
        }
    } finally {
        await handle?.close().catch(() => { });
    }

    return readFile(safePath, "utf-8").then(stripBOM);
}

async function listThemes(): Promise<UserThemeHeader[]> {
    const files = await readdir(THEMES_DIR).catch(() => []);
    const cssFiles = files.filter(fileName => fileName.endsWith(".css"));

    const results = await Promise.all(cssFiles.map(async fileName => {
        const data = await readThemeHeaderData(fileName).catch(() => null);
        if (data == null) return null;
        return getThemeInfo(data, fileName);
    }));

    return results.filter((info): info is UserThemeHeader => info !== null);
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

ipcMain.handle(IpcEvents.GET_QUICK_CSS, () => readCss());
ipcMain.handle(IpcEvents.SET_QUICK_CSS, (_, css) =>
    writeFile(QUICK_CSS_PATH, css)
);

ipcMain.handle(IpcEvents.GET_THEMES_LIST, () => listThemes());
ipcMain.handle(IpcEvents.GET_THEME_DATA, (_, fileName) => getThemeData(fileName));
ipcMain.handle(IpcEvents.UPLOAD_THEME, (_, fileName, fileData) => {
    const safePath = ensureSafePath(THEMES_DIR, fileName);
    if (!safePath) return Promise.reject(`Unsafe path ${fileName}`);
    return writeFile(safePath, fileData);
});
ipcMain.handle(IpcEvents.DELETE_THEME, (_, fileName) => {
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

ipcMain.handle(IpcEvents.FETCH_ONLINE_THEME, async (_, rawUrl: string): Promise<OnlineThemeFetchResult> => {
    const targetUrl = normalizeOnlineThemeUrl(rawUrl);
    try {
        const res = await safeFetch(targetUrl, {
            signal: AbortSignal.timeout(10_000),
            headers: {
                Accept: "text/css, text/plain;q=0.9, */*;q=0.1",
            },
        });

        const contentType = res.headers.get("content-type") ?? "";
        const finalUrl = res.url || targetUrl;
        if (!res.ok) {
            await res.body?.cancel().catch(() => { });
            return {
                ok: false,
                status: res.status,
                statusText: res.statusText,
                contentType,
                finalUrl,
            };
        }

        const css = await readCappedText(res, 8 * 1024 * 1024);
        return {
            ok: true,
            status: res.status,
            statusText: res.statusText,
            contentType,
            finalUrl,
            css,
        };
    } catch (err) {
        return {
            ok: false,
            status: 0,
            statusText: err instanceof Error ? err.message : String(err),
            contentType: "",
            finalUrl: targetUrl,
        };
    }
});

ipcMain.handle(IpcEvents.OPEN_THEMES_FOLDER, () => shell.openPath(THEMES_DIR));
ipcMain.handle(IpcEvents.OPEN_SETTINGS_FOLDER, () => shell.openPath(SETTINGS_DIR));

let fsWatchers = [] as FSWatcher[];
let watcherGeneration = 0;
let disposeWatchers: (() => void) | null = null;

ipcMain.handle(IpcEvents.INIT_FILE_WATCHERS, ({ sender }) => {
    disposeWatchers?.();
    disposeWatchers = null;

    const generation = ++watcherGeneration;
    let disposed = false;

    fsWatchers.forEach(w => w.close());
    fsWatchers = [];

    let quickCssWatcher: FSWatcher | undefined;
    let rendererCssWatcher: FSWatcher | undefined;

    open(QUICK_CSS_PATH, "a+").then(fd => {
        fd.close().catch(() => { });
        if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;

        quickCssWatcher = watch(QUICK_CSS_PATH, { persistent: false }, debounce(async () => {
            if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;
            const css = await readCss();
            if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;
            sender.postMessage(IpcEvents.QUICK_CSS_UPDATE, css);
        }, 50));
        fsWatchers.push(quickCssWatcher);
    }).catch(() => { });

    const themesWatcher = watch(THEMES_DIR, { persistent: false }, debounce(() => {
        if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;
        sender.postMessage(IpcEvents.THEME_UPDATE, void 0);
    }));

    if (IS_DEV) {
        rendererCssWatcher = watch(RENDERER_CSS_PATH, { persistent: false }, async () => {
            if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;
            const css = await readFile(RENDERER_CSS_PATH, "utf-8");
            if (disposed || generation !== watcherGeneration || sender.isDestroyed()) return;
            sender.postMessage(IpcEvents.RENDERER_CSS_UPDATE, css);
        });
    }

    fsWatchers = [themesWatcher, rendererCssWatcher].filter(Boolean) as FSWatcher[];

    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        if (!sender.isDestroyed()) {
            sender.removeListener("destroyed", cleanup);
        }
        quickCssWatcher?.close();
        themesWatcher.close();
        rendererCssWatcher?.close();
        if (generation === watcherGeneration) {
            fsWatchers = [];
            disposeWatchers = null;
        }
    };

    disposeWatchers = cleanup;
    sender.once("destroyed", cleanup);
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
    monacoWin.on("page-title-updated", e => e.preventDefault());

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

app.on("before-quit", async event => {
    if (monacoWin && !monacoWin.isDestroyed() && !monacoWin.isVisible()) {
        const result = await dialog.showMessageBox({
            type: "question",
            buttons: ["Cancel", "Close Anyway"],
            defaultId: 0,
            title: "QuickCSS Editor Open",
            message: "QuickCSS editor is still open in the background.",
            detail: "Do you want to close Discord anyway? This will also close the QuickCSS editor."
        });

        if (result.response === 1) {
            app.exit();
        }
    }
});

const RENDERER_CACHE_TTL_MS = 15_000;

let rendererCssCache: string | undefined;
let rendererCssEvictTimer: ReturnType<typeof setTimeout> | null = null;
ipcMain.handle(IpcEvents.GET_RENDERER_CSS, async () => {
    if (IS_DEV) return readFile(RENDERER_CSS_PATH, "utf-8");
    rendererCssCache ??= await readFile(RENDERER_CSS_PATH, "utf-8");
    if (rendererCssEvictTimer) clearTimeout(rendererCssEvictTimer);
    rendererCssEvictTimer = setTimeout(() => {
        rendererCssCache = undefined;
        rendererCssEvictTimer = null;
    }, RENDERER_CACHE_TTL_MS);
    rendererCssEvictTimer.unref?.();
    return rendererCssCache;
});

if (IS_DISCORD_DESKTOP) {
    let rendererJsCache: string | undefined;
    let rendererJsEvictTimer: ReturnType<typeof setTimeout> | null = null;
    ipcMain.on(IpcEvents.PRELOAD_GET_RENDERER_JS, e => {
        rendererJsCache ??= readFileSync(join(__dirname, "renderer.js"), "utf-8");
        e.returnValue = rendererJsCache;
        if (rendererJsEvictTimer) clearTimeout(rendererJsEvictTimer);
        rendererJsEvictTimer = setTimeout(() => {
            rendererJsCache = undefined;
            rendererJsEvictTimer = null;
            try {
                // Reclaim the ~11 MB renderer.js string and startup parsing garbage in main once idle
                const v8 = require("v8") as typeof import("v8");
                const vm = require("vm") as typeof import("vm");
                v8.setFlagsFromString("--expose_gc");
                const gc = vm.runInNewContext("gc");
                if (typeof gc === "function") gc();
            } catch { }
        }, RENDERER_CACHE_TTL_MS);
        rendererJsEvictTimer.unref?.();
    });
}

const SUPPORTS_WINDOWS_MATERIAL = process.platform === "win32" && Number(release().split(".")[2]) >= 22621;

ipcMain.on(IpcEvents.SUPPORTS_WINDOWS_MATERIAL, e => {
    e.returnValue = SUPPORTS_WINDOWS_MATERIAL;
});
