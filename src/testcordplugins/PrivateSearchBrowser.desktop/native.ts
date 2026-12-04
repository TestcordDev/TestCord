/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from "node:crypto";
import { BrowserWindow, Menu, session } from "electron";
import type { Event, IpcMainInvokeEvent, Session, WebContents } from "electron";

import { blockedHost, BROWSERLEAKS_URL, ENGINES, parseOptions, removeHeader, safeUrl } from "./shared";
import type { BrowserOptions, NativeResult } from "./shared";

interface Page {
    owner: WebContents;
    window: BrowserWindow;
    session: Session;
    options: BrowserOptions;
    home: string;
    gesture: number;
    disposing: boolean;
    cleanup: Promise<void> | null;
    unhook(): void;
}
const pages = new Map<WebContents, Page>();
const DISCORD_ORIGINS = new Set([
    "https://discord.com", "https://canary.discord.com", "https://ptb.discord.com", "https://development.discord.com",
    "https://discordapp.com", "https://canary.discordapp.com", "https://ptb.discordapp.com"
]);

function ownerOf(event: IpcMainInvokeEvent): BrowserWindow | null {
    const { sender, senderFrame } = event;
    if (sender.isDestroyed() || !senderFrame || senderFrame !== sender.mainFrame || !DISCORD_ORIGINS.has(senderFrame.origin)) return null;
    const owner = BrowserWindow.fromWebContents(sender);
    return owner && !owner.isDestroyed() && owner.webContents === sender ? owner : null;
}

function focus(page: Page) {
    if (page.disposing || page.window.isDestroyed()) return;
    if (page.window.isMinimized()) page.window.restore();
    page.window.show();
    page.window.focus();
}

async function clearSession(ses: Session) {
    const results = await Promise.allSettled([ses.closeAllConnections(), ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]);
    if (results.some(result => result.status === "rejected")) console.warn("Private Search could not completely clear its temporary session.");
}

function dispose(page: Page): Promise<void> {
    if (page.disposing) return page.cleanup ?? Promise.resolve();
    page.disposing = true;
    if (pages.get(page.owner) === page) pages.delete(page.owner);
    page.unhook();
    if (!page.window.isDestroyed()) page.window.destroy();
    page.session.webRequest.onBeforeRequest(null);
    page.session.webRequest.onBeforeSendHeaders(null);
    page.session.webRequest.onHeadersReceived(null);
    return page.cleanup = clearSession(page.session);
}

function configureSession(ses: Session, options: BrowserOptions, topHost: () => string, setHost: (host: string) => void) {
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    ses.on("will-download", event => event.preventDefault());
    ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
        const url = safeUrl(details.url);
        if (url && options.blockTrackers && blockedHost(url)) return callback({ cancel: true });
        if (details.resourceType === "mainFrame") {
            if (!url) return callback({ cancel: true });
            setHost(new URL(url).hostname);
        } else if (!url && !/^(blob|data):/.test(details.url)) {
            return callback({ cancel: true });
        }
        callback({});
    });
    ses.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
        const headers = { ...details.requestHeaders };
        if (options.hardenFingerprinting) {
            removeHeader(headers, "referer");
            removeHeader(headers, "DNT");
            removeHeader(headers, "Sec-GPC");
            headers.DNT = "1";
            headers["Sec-GPC"] = "1";
            const url = safeUrl(details.url);
            if (!url || new URL(url).hostname !== topHost()) removeHeader(headers, "cookie");
        }
        callback({ requestHeaders: headers });
    });
    ses.webRequest.onHeadersReceived({ urls: ["<all_urls>"] }, (details, callback) => {
        const headers = { ...details.responseHeaders };
        if (options.hardenFingerprinting) {
            removeHeader(headers, "referrer-policy");
            headers["Referrer-Policy"] = ["no-referrer"];
            if (!Object.keys(headers).some(key => key.toLowerCase() === "permissions-policy")) {
                headers["Permissions-Policy"] = ["camera=(), microphone=(), display-capture=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), browsing-topics=()"];
            }
            const url = safeUrl(details.url);
            if (!url || new URL(url).hostname !== topHost()) removeHeader(headers, "set-cookie");
        }
        callback({ responseHeaders: headers });
    });
}

async function load(page: Page, rawUrl: string): Promise<NativeResult> {
    const url = safeUrl(rawUrl);
    if (!url || page.disposing || page.window.isDestroyed()) return { success: false, error: "Private Search window was closed." };
    try {
        await page.window.loadURL(url);
        if (page.disposing) return { success: false, error: "Private Search window was closed." };
        focus(page);
        return { success: true };
    } catch (error) {
        if (error instanceof Error && error.message.includes("ERR_ABORTED") && !page.disposing) return { success: true };
        focus(page);
        return { success: false, error: "Private Search could not load the HTTPS page. Use Home or Reload in the window menu to retry." };
    }
}

function setTitle(page: Page) {
    const url = safeUrl(page.window.webContents.getURL());
    const host = url ? new URL(url).host : "Page unavailable";
    page.window.setTitle(`${host} | Private Search (temporary session, not anonymous)`);
}

function wire(page: Page, ownerWindow: BrowserWindow) {
    const { owner, window: win } = page;
    const wc = win.webContents;
    const close = () => { void dispose(page); };
    const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean; }) => {
        if (details.isMainFrame && !details.isSameDocument) close();
    };
    owner.once("destroyed", close);
    owner.on("render-process-gone", close);
    owner.on("did-start-navigation", onNavigation);
    ownerWindow.once("closed", close);
    page.unhook = () => {
        owner.removeListener("destroyed", close);
        owner.removeListener("render-process-gone", close);
        owner.removeListener("did-start-navigation", onNavigation);
        ownerWindow.removeListener("closed", close);
    };
    win.once("closed", close);
    win.on("close", event => { event.preventDefault(); close(); });
    win.once("ready-to-show", () => focus(page));
    const guard = (event: Event, rawUrl: string, main: boolean) => {
        if (!main && (rawUrl === "about:blank" || rawUrl === "about:srcdoc")) return;
        if (!safeUrl(rawUrl)) event.preventDefault();
    };
    wc.on("will-navigate", (event, url) => guard(event, url, true));
    wc.on("will-frame-navigate", event => guard(event, event.url, event.isMainFrame));
    wc.on("will-redirect", (event, url, _inPlace, main) => guard(event, url, main));
    wc.on("will-attach-webview", event => event.preventDefault());
    wc.on("login", event => event.preventDefault());
    wc.on("certificate-error", (event, _url, _error, _certificate, callback) => { event.preventDefault(); callback(false); });
    wc.on("before-mouse-event", (_event, input) => {
        if (input.type === "mouseDown" && (input.button === "left" || input.button === "middle")) page.gesture = Date.now();
    });
    wc.setWindowOpenHandler(details => {
        const url = safeUrl(details.url);
        const gesture = page.gesture > 0 && Date.now() - page.gesture < 1250 && win.isFocused() && wc.isFocused();
        page.gesture = 0;
        if (url && (!page.options.antiPopups || gesture && !blockedHost(url, true))) {
            setImmediate(() => { if (!page.disposing) void load(page, url); });
        }
        return { action: "deny" };
    });
    wc.on("page-title-updated", event => { event.preventDefault(); setTitle(page); });
    wc.on("did-navigate", () => setTitle(page));
    wc.on("did-navigate-in-page", () => setTitle(page));
    wc.on("render-process-gone", close);
    wc.once("destroyed", close);
    const history = wc.navigationHistory;
    const menu = Menu.buildFromTemplate([
        { label: "Browse", submenu: [
            { label: "Back", accelerator: "Alt+Left", click: () => { if (!page.disposing && history.canGoBack()) history.goBack(); } },
            { label: "Forward", accelerator: "Alt+Right", click: () => { if (!page.disposing && history.canGoForward()) history.goForward(); } },
            { label: "Home", accelerator: "CmdOrCtrl+Home", click: () => { void load(page, page.home); } },
            { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => { if (!page.disposing) wc.reload(); } },
            { label: "Stop", accelerator: "Esc", click: () => { if (!page.disposing) wc.stop(); } },
            { type: "separator" },
            { label: "BrowserLeaks Test", click: () => { void load(page, BROWSERLEAKS_URL); } },
            { label: "Close and Clear Session", accelerator: "CmdOrCtrl+W", click: close }
        ] },
        { role: "editMenu" },
        { label: "Session", submenu: [
            { label: "Temporary storage. Downloads and site permissions are disabled.", enabled: false },
            { label: "Your IP and browser fingerprint are still visible to websites.", enabled: false }
        ] }
    ]);
    win.setMenu(menu);
    wc.on("context-menu", () => { if (!page.disposing) menu.popup({ window: win }); });
    wc.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || input.isAutoRepeat) return;
        if (input.key === "Enter" || input.key === " ") page.gesture = Date.now();
        const modifier = process.platform === "darwin" ? input.meta : input.control;
        const key = input.key.toLowerCase();
        if (input.alt && input.key === "ArrowLeft") { event.preventDefault(); if (history.canGoBack()) history.goBack(); }
        else if (input.alt && input.key === "ArrowRight") { event.preventDefault(); if (history.canGoForward()) history.goForward(); }
        else if (modifier && input.key === "Home") { event.preventDefault(); void load(page, page.home); }
        else if (input.key === "F5" || modifier && key === "r") { event.preventDefault(); wc.reload(); }
        else if (input.key === "Escape") { event.preventDefault(); wc.stop(); }
        else if (modifier && (key === "w" || key === "q")) { event.preventDefault(); close(); }
    });
}

async function open(event: IpcMainInvokeEvent, rawOptions: unknown, test: boolean): Promise<NativeResult> {
    const ownerWindow = ownerOf(event);
    if (!ownerWindow) return { success: false, error: "Private Search must be opened from the main Discord window." };
    const options = parseOptions(rawOptions);
    if (!options) return { success: false, error: "Invalid or unsupported Private Search options." };
    const home = ENGINES[options.searchEngine].url;
    const url = test ? BROWSERLEAKS_URL : home;
    const previous = pages.get(event.sender);
    if (previous) {
        if (!previous.disposing && !previous.window.isDestroyed() && JSON.stringify(previous.options) === JSON.stringify(options)) return load(previous, url);
        void dispose(previous);
    }
    let page: Page | undefined;
    let ses: Session | undefined;
    try {
        ses = session.fromPartition(`testcord-private-search-${randomUUID()}`, { cache: false });
        let topHost = new URL(url).hostname;
        configureSession(ses, options, () => topHost, host => { topHost = host; });
        const win = new BrowserWindow({
            width: 1180, height: 760, minWidth: 760, minHeight: 480,
            title: "Private Search (temporary session, not anonymous)",
            backgroundColor: "#111318", show: false,
            webPreferences: {
                session: ses, preload: undefined, sandbox: true, contextIsolation: true,
                nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
                webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
                disableDialogs: true, navigateOnDragDrop: false, devTools: false, spellcheck: false,
                safeDialogs: true, autoplayPolicy: "document-user-activation-required"
            }
        });
        page = { owner: event.sender, window: win, session: ses, options, home, gesture: 0, disposing: false, cleanup: null, unhook() {} };
        pages.set(event.sender, page);
        wire(page, ownerWindow);
        if (options.hardenFingerprinting) win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
        return await load(page, url);
    } catch {
        if (page) await dispose(page);
        else if (ses) await clearSession(ses);
        return { success: false, error: "Could not create the isolated Private Search window." };
    }
}

export function openSearchEngine(event: IpcMainInvokeEvent, options: unknown): Promise<NativeResult> {
    return open(event, options, false);
}

export function openBrowserLeaks(event: IpcMainInvokeEvent, options: unknown): Promise<NativeResult> {
    return open(event, options, true);
}

export async function close(event: IpcMainInvokeEvent): Promise<void> {
    if (!ownerOf(event)) return;
    const page = pages.get(event.sender);
    if (page) await dispose(page);
}
