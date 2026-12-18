/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { app, BrowserWindow, type IpcMainInvokeEvent, screen } from "electron";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";

import {
    type BootConfig, type BootEvent, type BootState, type BootStrings, initialState, parseReport, reduce,
    sanitizeConfig, sanitizeStrings, splashCss, splashScript, view, windowSize,
} from "./boot";

const SHOW_WAIT_MS = 400;
const CONFIG_DIR = join(app.getPath("userData"), "..", "TestCord", "boot-sequence");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

const savedFile = () => CONFIG_FILE;

function readSaved(): { config: BootConfig; strings: BootStrings; } {
    let raw: any;
    try {
        raw = JSON.parse(readFileSync(savedFile(), "utf8"));
    } catch { }
    return { config: sanitizeConfig(raw?.config), strings: sanitizeStrings(raw?.strings) };
}

/** Discord's version, from the file Discord itself reads it from */
function discordVersion(): string | null {
    try {
        const info = JSON.parse(readFileSync(join(process.resourcesPath, "build_info.json"), "utf8"));
        return typeof info.version === "string" ? info.version.slice(0, 24) : null;
    } catch {
        return null;
    }
}

const processStart = () => Date.now() - process.uptime() * 1000;

interface Session {
    win: BrowserWindow;
    state: BootState;
    config: BootConfig;
    strings: BootStrings;
    ready: boolean;
    pending: boolean;
    cleanup: (() => void)[];
}

let session: Session | undefined;

function send(s: Session, code: string) {
    if (s.win.isDestroyed()) return;
    s.win.webContents.executeJavaScript(code).catch(() => { });
}

function schedule(s: Session) {
    if (!s.ready || s.pending) return;
    s.pending = true;
    setImmediate(() => {
        s.pending = false;
        if (session !== s) return;
        send(s, `window.__testcordBoot && window.__testcordBoot.render(${JSON.stringify(view(s.state, s.strings, s.config))})`);
    });
}

function feed(event: BootEvent) {
    const s = session;
    if (!s) return;
    s.state = reduce(s.state, event);
    schedule(s);
}

function place(win: BrowserWindow, size: { width: number; height: number; }) {
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setBounds({
        x: Math.round(area.x + (area.width - size.width) / 2),
        y: Math.round(area.y + (area.height - size.height) / 2),
        width: size.width,
        height: size.height,
    });
}

/** Turns Discord's splash into the boot screen. Any failure leaves Discord's own splash as it was. */
function dress(win: BrowserWindow) {
    const { config, strings } = readSaved();
    const s: Session = { win, state: initialState(discordVersion()), config, strings, ready: false, pending: false, cleanup: [] };
    session = s;
    const wc = win.webContents;

    let release: () => void = () => { };
    const ready = new Promise<void>(resolve => {
        release = resolve;
        setTimeout(resolve, SHOW_WAIT_MS);
    });
    try {
        win.setBackgroundColor("#0b0b0c");
        place(win, windowSize(config));
        for (const method of ["show", "showInactive"] as const) {
            const original = win[method].bind(win);
            win[method] = () => void ready.then(() => !win.isDestroyed() && original());
        }
    } catch (err) {
        console.error("[Boot Sequence] couldn't size the splash", err);
    }

    wc.once("dom-ready", () => {
        if (win.isDestroyed()) return release();
        Promise.all([wc.insertCSS(splashCss(config)), wc.executeJavaScript(splashScript(processStart()))])
            .then(() => {
                s.ready = true;
                return wc.executeJavaScript(`window.__testcordBoot && window.__testcordBoot.render(${JSON.stringify(view(s.state, s.strings, s.config))})`);
            })
            .catch(err => console.error("[Boot Sequence] couldn't dress the splash", err))
            .finally(release);
    });

    win.once("closed", () => {
        if (session === s) session = undefined;
        for (const fn of s.cleanup.splice(0)) {
            try { fn(); } catch { }
        }
    });
}

/** Reads the page's reports while the splash is up */
function listen(win: BrowserWindow) {
    const s = session;
    if (!s) return;
    const wc = win.webContents;
    const onMessage = (...args: any[]) => {
        const message = typeof args[0]?.message === "string" ? args[0].message : args[2];
        if (typeof message !== "string" || !message.startsWith("[testcord-boot]")) return;
        const event = parseReport(message);
        if (event) feed(event);
    };
    wc.on("console-message", onMessage);
    s.cleanup.push(() => !wc.isDestroyed() && wc.removeListener("console-message", onMessage));
}

function onWindow(_: unknown, win: BrowserWindow) {
    try {
        const wc = win.webContents;
        if (session && !session.win.isDestroyed()) listen(win);

        // Discord tells its splash how updating goes; heard on the way, before the page has it.
        const original = wc.send;
        wc.send = function (this: typeof wc, channel: string, ...rest: any[]) {
            if (channel === "DISCORD_SPLASH_UPDATE_STATE" && session?.win === win) {
                try { feed({ t: "discord", state: rest[0] ?? {} }); } catch { }
            }
            return original.call(this, channel, ...rest);
        };

        let seen = false;
        const check = (...args: any[]) => {
            const url = args[0]?.url ?? args[1];
            if (seen || typeof url !== "string") return;
            seen = true;
            wc.removeListener("did-start-navigation", check);
            if (!/\/splash\/index\.html(?:[?#].*)?$/i.test(url.replace(/\\/g, "/"))) {
                delete (wc as any).send;
                return;
            }
            dress(win);
        };
        wc.on("did-start-navigation", check);
    } catch (err) {
        console.error("[Boot Sequence]", err);
    }
}

function isEnabled() {
    return RendererSettings.store.plugins?.BootSequence?.enabled === true;
}

// Registered at load: Discord creates its splash right after app ready
if (isEnabled()) {
    app.on("browser-window-created", onWindow);
}

let lastSavedJson: string | null = null;

export function save(_: unknown, raw: unknown) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const data = { config: sanitizeConfig(r.config), strings: sanitizeStrings(r.strings) };
    const json = JSON.stringify(data);
    try {
        if (lastSavedJson === null) {
            try { lastSavedJson = readFileSync(savedFile(), "utf8"); } catch { lastSavedJson = ""; }
        }
        if (lastSavedJson === json) return true;
        mkdirSync(CONFIG_DIR, { recursive: true });
        const tmp = `${savedFile()}.tmp`;
        writeFileSync(tmp, json);
        renameSync(tmp, savedFile());
        lastSavedJson = json;
        return true;
    } catch {
        return false;
    }
}

export function report(_: IpcMainInvokeEvent, raw: unknown) {
    if (!raw || typeof raw !== "object") return false;
    const value = raw as Record<string, any>;
    if (value.t === "discord") {
        feed({ t: "discord", state: value.state ?? {} });
        return true;
    }
    if (value.t === "hello") {
        const plugins = Array.isArray(value.plugins)
            ? value.plugins.filter((p): p is { id: string; name: string; } => typeof p?.id === "string" && typeof p?.name === "string")
            : [];
        feed({ t: "hello", evi: typeof value.evi === "string" ? value.evi.slice(0, 24) : "TestCord", themes: [], safe: value.safe === true, plugins });
        return true;
    }
    if (value.t === "plugin" && typeof value.id === "string") {
        feed({ t: "plugin", id: value.id.slice(0, 64), ok: value.ok !== false });
        return true;
    }
    if (value.t === "plugins" && Array.isArray(value.results)) {
        const results: { id: string; ok: boolean; }[] = [];
        for (const entry of value.results) {
            if (typeof entry?.id === "string") {
                results.push({ id: entry.id.slice(0, 64), ok: entry.ok !== false });
            }
        }
        if (results.length > 0) feed({ t: "plugins", results });
        return true;
    }
    return false;
}

let previewWindow: BrowserWindow | undefined;

export async function preview(_: IpcMainInvokeEvent, raw: unknown) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
    const config = sanitizeConfig(r.config);
    const strings = sanitizeStrings(r.strings);
    const hello = parseReport(`[testcord-boot] ${JSON.stringify({ t: "hello", evi: r.evi, themes: r.themes, plugins: r.plugins })}`);
    if (hello?.t !== "hello") return false;

    if (previewWindow && !previewWindow.isDestroyed()) previewWindow.close();
    const win = previewWindow = new BrowserWindow({
        ...windowSize(config),
        frame: false,
        resizable: false,
        skipTaskbar: true,
        show: false,
        parent: BrowserWindow.getFocusedWindow() ?? undefined,
        backgroundColor: "#0b0b0c",
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const close = () => !win.isDestroyed() && win.close();
    win.once("closed", () => {
        if (previewWindow === win) previewWindow = undefined;
    });
    win.on("blur", close);
    try {
        await win.loadURL("data:text/html;charset=utf-8,<!DOCTYPE html><html><head><meta charset=utf-8><title>Boot Sequence</title></head><body></body></html>");
        if (win.isDestroyed()) return false;
        await win.webContents.insertCSS(splashCss(config));
        await win.webContents.executeJavaScript(splashScript(Date.now()));
        await win.webContents.executeJavaScript("document.addEventListener(\"click\", () => window.close())");

        let state = reduce(initialState(discordVersion()), hello);
        for (const p of hello.plugins) state = reduce(state, { t: "plugin", id: p.id, ok: true });
        await win.webContents.executeJavaScript(`window.__testcordBoot.render(${JSON.stringify(view(state, strings, config))})`);
        if (win.isDestroyed()) return false;
        win.show();
        setTimeout(close, 2500);
        return true;
    } catch (err) {
        close();
        throw err;
    }
}
