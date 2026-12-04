/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Main-process side of Pretty Notifications: the toast window. Notifications matter most while
 * Discord is minimized, in the tray or behind a game, when its page can't show anything, so the
 * toasts live in their own small window: transparent, always on top, out of the taskbar and
 * Alt+Tab, never taking focus unless you click Reply, and letting clicks through everywhere but
 * the cards. It hides when the last card goes and closes a minute later, its renderer process
 * with it; the next toast opens it again.
 */
import { DATA_DIR } from "@main/utils/constants";
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent, screen, type WebContents } from "electron";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

import { type Corner, type Placement, safeImage, type Screen, type ToastAction, type ToastCommand, type ToastMessage, type ToastPayload } from "./shared";
import { CMD_CHANNEL, MSG_CHANNEL, TOAST_HTML, TOAST_PRELOAD } from "./toastPage";

/** 360px cards plus room for their shadow */
const WIDTH = 392;
const MAX_HEIGHT = 760;
const CORNERS: readonly Corner[] = ["bottom-right", "bottom-left", "top-right", "top-left"];
const SCREENS: readonly Screen[] = ["discord", "primary", "cursor"];
/** How long the hidden window waits for another toast before it's closed, its renderer with it */
const IDLE_CLOSE_MS = 60_000;

let owner: WebContents | null = null;
let preloadPath = "";
let win: BrowserWindow | null = null;
let idleClose: ReturnType<typeof setTimeout> | undefined;
let ready = false;
let windowReady: Promise<boolean> = Promise.resolve(false);
let settleReady: ((ok: boolean) => void) | undefined;
let readyTimeout: ReturnType<typeof setTimeout> | undefined;
let queue: ToastCommand[] = [];
let placement: Placement = { corner: "bottom-right", screen: "discord", maxVisible: 3 };

/** Actions waiting for the page side, and the page side's pending nextAction call */
let actions: ToastAction[] = [];
let waiting: ((action: ToastAction | null) => void) | null = null;

function discordWindow(): BrowserWindow | null {
    const main = owner && !owner.isDestroyed() ? BrowserWindow.fromWebContents(owner) : null;
    return main && !main.isDestroyed() ? main : null;
}

function targetDisplay(which: Screen) {
    if (which === "cursor") return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (which === "discord") {
        const main = discordWindow();
        if (main) return screen.getDisplayMatching(main.isMinimized() ? main.getNormalBounds() : main.getBounds());
    }
    return screen.getPrimaryDisplay();
}

function place(w: BrowserWindow) {
    const area = targetDisplay(placement.screen).workArea;
    const height = Math.min(MAX_HEIGHT, area.height);
    const x = placement.corner.endsWith("right") ? area.x + area.width - WIDTH : area.x;
    const y = placement.corner.startsWith("bottom") ? area.y + area.height - height : area.y;
    w.setBounds({ x: Math.round(x), y: Math.round(y), width: WIDTH, height: Math.round(height) });
}

function send(cmd: ToastCommand) {
    if (!win || win.isDestroyed() || !ready) {
        queue.push(cmd);
        if (queue.length > 100) queue.shift();
        return;
    }
    win.webContents.send(CMD_CHANNEL, cmd);
}

function pushAction(action: ToastAction) {
    if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve(action);
    } else {
        actions.push(action);
        // Nobody listening (the page side is reloading): keep a short backlog only
        if (actions.length > 50) actions.shift();
    }
}

function setTyping(active: boolean) {
    if (!win || win.isDestroyed()) return;
    if (active) {
        win.setFocusable(true);
        win.focus();
        win.webContents.focus();
    } else {
        win.setFocusable(false);
    }
}

function onMessage(msg: ToastMessage) {
    if (!msg || typeof msg !== "object" || !win) return;
    switch (msg.type) {
        case "ready":
            ready = true;
            clearTimeout(readyTimeout);
            readyTimeout = undefined;
            settleReady?.(true);
            settleReady = undefined;
            for (const cmd of queue.splice(0)) win.webContents.send(CMD_CHANNEL, cmd);
            break;
        case "pointer":
            win.setIgnoreMouseEvents(!msg.inside, { forward: true });
            break;
        case "typing":
            setTyping(!!msg.active);
            break;
        case "empty":
            setTyping(false);
            win.setIgnoreMouseEvents(true, { forward: true });
            win.hide();
            // The next toast opens a new one
            clearTimeout(idleClose);
            idleClose = setTimeout(() => {
                idleClose = undefined;
                if (win && !win.isDestroyed() && !win.isVisible()) destroyWindow();
            }, IDLE_CLOSE_MS);
            break;
        case "action": {
            const { action } = msg;
            if (!action || typeof action.id !== "string") return;
            if (action.kind === "click") {
                const main = discordWindow();
                if (main) {
                    if (main.isMinimized()) main.restore();
                    main.show();
                    main.focus();
                }
            }
            if (action.kind === "click" || action.kind === "closed") pushAction({ kind: action.kind, id: action.id });
            else if (action.kind === "reply" && typeof action.text === "string") pushAction({ kind: "reply", id: action.id, text: action.text.slice(0, 4000) });
            break;
        }
    }
}

function createWindow(): BrowserWindow {
    ready = false;
    const w = new BrowserWindow({
        width: WIDTH,
        height: 400,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        focusable: false,
        alwaysOnTop: true,
        // Keeps it out of Alt+Tab on Windows; a floating panel on macOS
        type: process.platform === "win32" ? "toolbar" : process.platform === "darwin" ? "panel" : undefined,
        title: "TestCord notifications",
        webPreferences: {
            preload: preloadPath,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            // Its own in-memory session: no cookies, nothing shared with Discord's page
            partition: "pretty-notifications",
            spellcheck: false,
            devTools: !app.isPackaged,
            backgroundThrottling: false,
        },
    });
    windowReady = new Promise(resolve => settleReady = resolve);
    readyTimeout = setTimeout(() => {
        if (win === w && !ready) destroyWindow();
    }, 8000);
    w.setAlwaysOnTop(true, "pop-up-menu");
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
    w.setIgnoreMouseEvents(true, { forward: true });
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", e => e.preventDefault());
    // A scoped sender check works on Electron versions without webContents.ipc, too.
    w.webContents.on("render-process-gone", () => {
        ready = false;
        if (!w.isDestroyed()) w.destroy();
    });
    w.on("closed", () => {
        if (win === w) {
            win = null;
            ready = false;
            clearTimeout(readyTimeout);
            readyTimeout = undefined;
            settleReady?.(false);
            settleReady = undefined;
            windowReady = Promise.resolve(false);
        }
    });
    void w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(TOAST_HTML)).catch(err => {
        console.error("[Pretty Notifications] Couldn't load the toast window", err);
        if (!w.isDestroyed()) w.destroy();
    });
    return w;
}

function ensureWindow(): BrowserWindow {
    if (!win || win.isDestroyed()) win = createWindow();
    return win;
}

function destroyWindow() {
    clearTimeout(idleClose);
    idleClose = undefined;
    clearTimeout(readyTimeout);
    readyTimeout = undefined;
    settleReady?.(false);
    settleReady = undefined;
    windowReady = Promise.resolve(false);
    queue = [];
    ready = false;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
}

function cleanPayload(raw: unknown): ToastPayload | null {
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Record<string, any>;
    const str = (v: unknown, max: number) => typeof v === "string" ? v.slice(0, max) : "";
    if (!str(p.id, 100) || !p.labels || typeof p.labels !== "object") return null;
    const labels = Object.fromEntries(
        ["open", "close", "reply", "placeholder", "send", "sending", "sent", "failed"].map(k => [k, str(p.labels[k], 200)]),
    ) as unknown as ToastPayload["labels"];
    return {
        id: str(p.id, 100),
        avatar: safeImage(p.avatar),
        badge: safeImage(p.badge),
        title: str(p.title, 200),
        context: str(p.context, 200) || undefined,
        body: str(p.body, 1000),
        canReply: p.canReply === true,
        theme: p.theme === "light" ? "light" : "dark",
        duration: Math.min(60_000, Math.max(2000, Number(p.duration) || 6000)),
        labels,
    };
}

function cleanPlacement(raw: unknown): Placement {
    const p = (raw ?? {}) as Record<string, any>;
    return {
        corner: CORNERS.includes(p.corner) ? p.corner : "bottom-right",
        screen: SCREENS.includes(p.screen) ? p.screen : "discord",
        maxVisible: Math.min(6, Math.max(1, Math.round(Number(p.maxVisible) || 3))),
    };
}

const onQuit = () => cleanup();
const onNavigate = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
    if (isMainFrame && !isInPlace) cleanup();
};

function cleanup() {
    destroyWindow();
    actions = [];
    waiting?.(null);
    waiting = null;
    app.removeListener("before-quit", onQuit);
    ipcMain.removeListener(MSG_CHANNEL, onToastMessage);
    if (owner && !owner.isDestroyed()) {
        owner.removeListener("destroyed", cleanup);
        owner.removeListener("render-process-gone", cleanup);
        owner.removeListener("did-start-navigation", onNavigate);
    }
    owner = null;
    preloadPath = "";
}

function onToastMessage(event: Electron.IpcMainEvent, msg: ToastMessage) {
    if (win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) onMessage(msg);
}

function isOwner(event: IpcMainInvokeEvent): boolean {
    return owner !== null && !owner.isDestroyed() && event.sender === owner && event.senderFrame === owner.mainFrame;
}

/** Initialize explicitly: TestCord native modules do not have Evi's automatic lifecycle hooks. */
export function start(event: IpcMainInvokeEvent): boolean {
    const url = event.senderFrame?.url ?? event.sender.getURL();
    if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com(?:\/|$)/.test(url) || event.senderFrame !== event.sender.mainFrame) return false;
    cleanup();
    try {
        const dataDir = join(DATA_DIR, "PrettyNotifications");
        mkdirSync(dataDir, { recursive: true });
        preloadPath = join(dataDir, "toast-preload.js");
        writeFileSync(preloadPath, TOAST_PRELOAD);
    } catch (err) {
        preloadPath = "";
        console.error("[Pretty Notifications] Couldn't write the toast window's preload", err);
        return false;
    }
    owner = event.sender;
    owner.once("destroyed", cleanup);
    owner.once("render-process-gone", cleanup);
    owner.on("did-start-navigation", onNavigate);
    app.on("before-quit", onQuit);
    ipcMain.on(MSG_CHANNEL, onToastMessage);
    return true;
}

export function stop(event: IpcMainInvokeEvent) {
    if (isOwner(event)) cleanup();
}

/** Shows a toast, or updates the one with the same id. Resolves false if the window never loaded, so the caller can fall back. */
export async function show(event: IpcMainInvokeEvent, raw: unknown, rawPlacement: unknown): Promise<boolean> {
    const toast = cleanPayload(raw);
    if (!toast || !isOwner(event) || !preloadPath) return false;
    const next = cleanPlacement(rawPlacement);
    clearTimeout(idleClose);
    idleClose = undefined;
    const w = ensureWindow();
    const moved = next.corner !== placement.corner || next.screen !== placement.screen || !w.isVisible();
    placement = next;
    if (moved) place(w);
    send({ type: "show", toast, corner: placement.corner, maxVisible: placement.maxVisible });
    if (!w.isVisible()) w.showInactive();
    w.setAlwaysOnTop(true, "pop-up-menu");
    const ok = ready || await windowReady;
    if (!ok) {
        // The window failed to load; drop the queued toast so it doesn't replay if a later one works
        queue = [];
        if (win === w) destroyWindow();
    }
    return ok;
}

// With no window there's no toast to dismiss or answer: queued, these would replay on the next one
export function dismiss(event: IpcMainInvokeEvent, id: unknown) {
    if (isOwner(event) && typeof id === "string" && win && !win.isDestroyed()) send({ type: "dismiss", id });
}

export function clear(event: IpcMainInvokeEvent) {
    if (isOwner(event) && win && !win.isDestroyed()) send({ type: "clear" });
}

export function replyResult(event: IpcMainInvokeEvent, id: unknown, ok: unknown) {
    if (isOwner(event) && typeof id === "string" && win && !win.isDestroyed()) send({ type: "replyResult", id, ok: ok === true });
}

/** The renderer loop waits for a click, reply or close; null means stop waiting. */
export function nextAction(event: IpcMainInvokeEvent): Promise<ToastAction | null> {
    if (!isOwner(event)) return Promise.resolve(null);
    // A newer page-side loop (after a reload) takes over from an older one
    waiting?.(null);
    waiting = null;
    const next = actions.shift();
    if (next) return Promise.resolve(next);
    return new Promise(resolve => waiting = resolve);
}

export function cancelWait(event: IpcMainInvokeEvent) {
    if (!isOwner(event)) return;
    waiting?.(null);
    waiting = null;
}
