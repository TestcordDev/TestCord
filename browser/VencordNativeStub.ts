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

/// <reference path="../src/modules.d.ts" />
/// <reference path="../src/globals.d.ts" />

// Be very careful with imports in this file to avoid circular dependency issues.
// Only import pure modules that don't import other parts of Vencord.
import monacoHtmlLocal from "file://monacoWin.html?minify";
import * as DataStore from "@api/DataStore";
import type { Settings } from "@api/Settings";
import { getThemeInfo } from "@main/themes";
import { debounce } from "@shared/debounce";
import { PRIMARY_FORGE } from "@shared/repo";
import { localStorage } from "@utils/localStorage";
import { getStylusWebStoreUrl } from "@utils/web";
import { EXTENSION_BASE_URL, metaReady, RENDERER_CSS_URL } from "@utils/web-metadata";

// listeners for ipc.on
const cssListeners = new Set<(css: string) => void>();
const NOOP = () => { };
const NOOP_ASYNC = async () => { };

const setCssDebounced = debounce((css: string) => VencordNative.quickCss.set(css));

const themeStore = DataStore.createStore("VencordThemes", "VencordThemeData");

let win: Window | null = null;

// probably should make this less cursed at some point
window.VencordNative = {
    themes: {
        uploadTheme: (fileName: string, fileData: string) => DataStore.set(fileName, fileData, themeStore),
        deleteTheme: (fileName: string) => DataStore.del(fileName, themeStore),
        getThemesList: () => DataStore.entries(themeStore).then(entries =>
            entries.map(([name, css]) => getThemeInfo(css, name.toString()))
        ),
        getThemeData: (fileName: string) => DataStore.get(fileName, themeStore),
        getSystemValues: async () => ({}),
        fetchOnlineTheme: async (url: string) => {
            const res = await fetch(url);
            const contentType = res.headers.get("Content-Type") ?? "";
            if (!res.ok) {
                return { ok: false, status: res.status, statusText: res.statusText, contentType, finalUrl: res.url || url };
            }
            return { ok: true, status: res.status, statusText: res.statusText, contentType, finalUrl: res.url || url, css: await res.text() };
        },

        openFolder: async () => Promise.reject("themes:openFolder is not supported on web"),
    },

    native: {
        getVersions: () => ({}),
        supportsWindowsMaterial: () => false,
        openExternal: async (url) => void open(url, "_blank"),
        getRendererCss: async () => {
            if (IS_USERSCRIPT)
                // need to wait for next tick for _vcUserScriptRendererCss to be set
                return Promise.resolve().then(() => window._vcUserScriptRendererCss);

            await metaReady;

            return fetch(RENDERER_CSS_URL)
                .then(res => res.text());
        },
        clearResourceCache: NOOP,
        onRendererCssUpdate: NOOP,
    },

    updater: {
        getRepo: async () => ({ ok: true, value: PRIMARY_FORGE.repoUrl }),
        getUpdates: async () => ({ ok: true, value: { changes: [], diverged: false } }),
        update: async () => ({ ok: true, value: "upToDate" as const }),
        forceUpdate: async () => ({ ok: true, value: "upToDate" as const }),
        rebuild: async () => ({ ok: true, value: true }),
    },

    quickCss: {
        get: () => DataStore.get("VencordQuickCss").then(s => s ?? ""),
        set: async (css: string) => {
            await DataStore.set("VencordQuickCss", css);
            cssListeners.forEach(l => l(css));
        },
        addChangeListener(cb) {
            cssListeners.add(cb);
        },
        addThemeChangeListener: NOOP,
        openFile: NOOP_ASYNC,
        async openEditor() {
            if (IS_USERSCRIPT) {
                const shouldOpenWebStore = confirm("QuickCSS is not supported on the Userscript. You can instead use the Stylus extension.\n\nDo you want to open the Stylus web store page?");
                if (shouldOpenWebStore) {
                    window.open(getStylusWebStoreUrl(), "_blank");
                }
                return;
            }

            const features = `popup,width=${Math.min(window.innerWidth, 1000)},height=${Math.min(window.innerHeight, 1000)}`;

            if (win && !win.closed) win.close();
            win = null;

            const popup = open("about:blank", "VencordQuickCss", features);
            if (!popup) {
                alert("Failed to open QuickCSS popup. Make sure to allow popups!");
                return;
            }
            win = popup;
            popup.addEventListener("pagehide", () => {
                if (win === popup) win = null;
            }, { once: true });

            popup.baseUrl = EXTENSION_BASE_URL;
            popup.setCss = setCssDebounced;
            popup.getCurrentCss = () => VencordNative.quickCss.get();
            popup.getTheme = this.getEditorTheme;

            popup.document.write(monacoHtmlLocal);
        },
        getEditorTheme: () => {
            const { getTheme, Theme } = require("@utils/discord");

            return getTheme() === Theme.Light
                ? "vs-light"
                : "vs-dark";
        }
    },

    settings: {
        get: () => {
            try {
                const settings = JSON.parse(localStorage.getItem("EquicordSettings") || "{}");
                return typeof settings === "string" ? JSON.parse(settings) : settings;
            } catch (e) {
                console.error("Failed to parse settings from localStorage: ", e);
                return {};
            }
        },
        set: async (s: Settings) => localStorage.setItem("EquicordSettings", JSON.stringify(s)),
        getSettingsDir: async () => "LocalStorage",
        openFolder: async () => Promise.reject("settings:openFolder is not supported on web"),
    },

    presets: {
        get: async () => {
            try {
                return JSON.parse(localStorage.getItem("VencordPresets") || "{}");
            } catch {
                return {};
            }
        },
        set: async (data: any) => localStorage.setItem("VencordPresets", JSON.stringify(data)),
    },

    pluginHelpers: {} as any,
    privacy: {} as any,
    csp: {} as any,
    // Desktop-only tray IPC, inert in the browser but needed for the stub to satisfy
    // the native surface type.
    tray: {
        setUpdateState: NOOP,
        onCheckUpdates: NOOP,
        onRepair: NOOP,
    },
};
