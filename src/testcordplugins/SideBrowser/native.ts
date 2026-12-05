/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BrowserWindow, clipboard, type ContextMenuParams, type Event, type IpcMainInvokeEvent, Menu, type MenuItemConstructorOptions, type Session, session, shell, View, type WebContents, WebContentsView } from "electron";

import { classifyUrl, discordLinkTarget, HandoffGate, isAllowedSubframeUrl, isAllowedWebBlobUrl, type Rect, sameRect, toViewBounds, viewScale } from "./links";

export type Action = "back" | "forward" | "reload" | "stop";
export interface Handoff { type: "discord" | "download"; url: string; }
export interface PageInfo {
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    ready: boolean;
    failed: boolean;
    errorDescription: string;
}
export interface PageState extends PageInfo {
    snapshot: string | null;
    handoffs: Handoff[];
    closeRequested: boolean;
}

interface Page {
    id: number;
    owner: WebContents;
    win: BrowserWindow;
    hostView: View;
    view: WebContentsView;
    isolated: Session;
    privateMode: boolean;
    gate: HandoffGate;
    active: boolean;
    shown: boolean;
    requested: string;
    failed: boolean;
    errorDescription: string;
    loading: boolean;
    ready: boolean;
    escapeCloses: boolean;
    closeRequested: boolean;
    lastBounds: Rect | null;
    lastRadius: number;
    readyTimer: ReturnType<typeof setTimeout> | null;
    handoffs: Handoff[];
    syncVersion: number;
}

const MAX_PAGES_PER_WINDOW = 24;
const PERSISTENT_PARTITION = "persist:testcord-side-browser";
const EPHEMERAL_PREFIX = "testcord-side-browser-ephemeral-";
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
const DISCORD_ORIGINS = new Set([
    "https://discord.com", "https://canary.discord.com", "https://ptb.discord.com", "https://development.discord.com",
    "https://discordapp.com", "https://canary.discordapp.com", "https://ptb.discordapp.com"
]);

const pagesByOwner = new WeakMap<WebContents, Map<number, Page>>();
const pagesByContents = new WeakMap<WebContents, Page>();
const configuredSessions = new WeakSet<Session>();
const hostViews = new WeakMap<BrowserWindow, View>();

/**
 * Electron's BrowserWindow uses a WebContentsView directly as win.contentView.
 * Adding another WebContentsView as a child of a WebContentsView triggers Electron
 * z-order/compositing bugs (#43255, #47990) where the parent paints over the child.
 * Wrapping the window's original WebContentsView inside a plain View lets Discord's
 * UI and Side Browser views sit as siblings so child views render cleanly on top.
 */
function ensureHostView(win: BrowserWindow): View | null {
    const existing = hostViews.get(win);
    if (existing) return existing;

    const current = win.contentView;
    if (!current) return null;
    if (!(current instanceof WebContentsView) || typeof View !== "function" || typeof win.setContentView !== "function") {
        return current;
    }

    const root = new View();
    const syncMainBounds = (preferRoot = false) => {
        if (win.isDestroyed() || current.webContents?.isDestroyed?.()) return;
        const rootBounds = typeof root.getBounds === "function" ? root.getBounds() : null;
        const content = win.getContentBounds();
        const source = preferRoot && rootBounds && rootBounds.width > 0 && rootBounds.height > 0
            ? rootBounds
            : content.width > 0 && content.height > 0
                ? content
                : rootBounds;
        if (source && source.width > 0 && source.height > 0) {
            current.setBounds({ x: 0, y: 0, width: source.width, height: source.height });
        }
    };

    win.setContentView(root);
    root.addChildView(current);
    syncMainBounds(false);

    root.on?.("bounds-changed", () => syncMainBounds(true));
    win.on("resize", () => syncMainBounds(false));
    win.on("maximize", () => syncMainBounds(false));
    win.on("unmaximize", () => syncMainBounds(false));
    win.on("restore", () => syncMainBounds(false));
    win.on("enter-full-screen", () => syncMainBounds(false));
    win.on("leave-full-screen", () => syncMainBounds(false));

    hostViews.set(win, root);
    return root;
}

function ownerOf(event: IpcMainInvokeEvent): BrowserWindow | null {
    if (event.sender.isDestroyed()) return null;
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !DISCORD_ORIGINS.has(frame.origin)) return null;
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && !win.isDestroyed() && win.webContents === event.sender ? win : null;
}

function pageOf(event: IpcMainInvokeEvent, id: unknown): Page | null {
    const win = ownerOf(event);
    if (!win || typeof id !== "number") return null;
    const page = pagesByOwner.get(event.sender)?.get(id);
    if (!page || page.win !== win || page.view.webContents.isDestroyed()) return null;
    return page;
}

function isOpen(page: Page) {
    return pagesByOwner.get(page.owner)?.get(page.id) === page;
}

function currentUrl(page: Page) {
    if (page.failed) return page.requested;
    const link = classifyUrl(page.view.webContents.getURL());
    return link.kind === "web" ? link.href! : page.requested;
}

function ownerZoomFactor(owner: WebContents): number {
    try {
        const wc = owner as WebContents & { getZoomFactor?: () => number; zoomFactor?: number; };
        if (typeof wc.getZoomFactor === "function") {
            const z = wc.getZoomFactor();
            if (Number.isFinite(z) && z > 0) return z;
        }
        const z = wc.zoomFactor;
        if (typeof z === "number" && Number.isFinite(z) && z > 0) return z;
    } catch {
        /* Discord's Electron build throws in WebContents#zoomFactor getter; viewScale uses content.width / viewportWidth. */
    }
    return 1;
}

function canGo(page: Page, direction: "Back" | "Forward") {
    const wc = page.view.webContents as WebContents & {
        canGoBack?: () => boolean;
        canGoForward?: () => boolean;
    };
    const history = wc.navigationHistory;
    if (history && typeof history[`canGo${direction}`] === "function") return history[`canGo${direction}`]();
    const fallback = direction === "Back" ? wc.canGoBack : wc.canGoForward;
    return typeof fallback === "function" ? fallback.call(wc) : false;
}

function pageState(page: Page, snapshot: string | null): PageState {
    const wc = page.view.webContents;
    const { closeRequested } = page;
    page.closeRequested = false;
    return {
        url: currentUrl(page),
        title: page.ready && !page.failed ? wc.getTitle().slice(0, 256) : "",
        canGoBack: canGo(page, "Back"),
        canGoForward: canGo(page, "Forward"),
        loading: (page.loading || wc.isLoadingMainFrame()) && !page.failed,
        ready: page.ready,
        failed: page.failed,
        errorDescription: page.errorDescription,
        snapshot,
        handoffs: page.handoffs.splice(0),
        closeRequested
    };
}

function takeGesture(page: Page) {
    return page.gate.take(page.shown && page.win.isFocused());
}

function handOff(page: Page, event: Handoff) {
    if (!page.handoffs.length || page.handoffs[page.handoffs.length - 1].url !== event.url) {
        if (page.handoffs.length >= 4) page.handoffs.shift();
        page.handoffs.push(event);
    }
}

function clearReadyTimer(page: Page) {
    if (page.readyTimer) {
        clearTimeout(page.readyTimer);
        page.readyTimer = null;
    }
}

function markReady(page: Page) {
    clearReadyTimer(page);
    if (!page.failed) page.ready = true;
}

function setBackgroundThrottling(page: Page, allowed: boolean) {
    const wc = page.view.webContents as WebContents & { setBackgroundThrottling?: (allowed: boolean) => void; };
    if (!wc.isDestroyed() && typeof wc.setBackgroundThrottling === "function") {
        wc.setBackgroundThrottling(allowed);
    }
}

function load(page: Page, url: string, resetReady = false) {
    const link = classifyUrl(url);
    if (link.kind !== "web") return;
    clearReadyTimer(page);
    setBackgroundThrottling(page, false);
    page.requested = link.href!;
    page.failed = false;
    page.errorDescription = "";
    page.loading = true;
    page.closeRequested = false;
    if (resetReady) page.ready = false;

    // Show progressive browser rendering even if a slow page takes long to finish loading subresources.
    page.readyTimer = setTimeout(() => {
        page.readyTimer = null;
        if (isOpen(page) && !page.failed) page.ready = true;
    }, 1000);

    void page.view.webContents.loadURL(link.href!).catch(() => {
        /* did-fail-load handles real navigation failures. */
    });
}

function navigate(page: Page, action: unknown) {
    const wc = page.view.webContents as WebContents & {
        goBack?: () => void;
        goForward?: () => void;
    };
    const history = wc.navigationHistory;
    if (action === "back" && canGo(page, "Back")) {
        page.failed = false;
        page.errorDescription = "";
        if (history && typeof history.goBack === "function") history.goBack();
        else wc.goBack?.();
    } else if (action === "forward" && canGo(page, "Forward")) {
        page.failed = false;
        page.errorDescription = "";
        if (history && typeof history.goForward === "function") history.goForward();
        else wc.goForward?.();
    } else if (action === "reload") {
        if (page.failed) load(page, page.requested, true);
        else {
            page.failed = false;
            page.errorDescription = "";
            page.loading = true;
            wc.reload();
        }
    } else if (action === "stop") {
        page.loading = false;
        wc.stop();
    }
}

function hide(page: Page) {
    page.syncVersion++;
    if (!page.shown) return;
    page.shown = false;
    page.gate.clearGesture();
    if (!page.view.webContents.isDestroyed()) page.view.setVisible(false);
    if (!page.owner.isDestroyed() && !page.view.webContents.isDestroyed() && page.view.webContents.isFocused()) {
        page.owner.focus();
    }
}

async function dispose(page: Page) {
    clearReadyTimer(page);
    const pages = pagesByOwner.get(page.owner);
    if (pages?.get(page.id) !== page) return;
    pages.delete(page.id);
    pagesByContents.delete(page.view.webContents);
    hide(page);
    if (!page.win.isDestroyed()) {
        try { page.hostView.removeChildView(page.view); } catch { /* Already detached. */ }
    }
    if (!page.view.webContents.isDestroyed()) {
        page.view.webContents.close({ waitForBeforeUnload: false });
    }
    if (page.privateMode) {
        const tasks: Array<Promise<unknown>> = [
            page.isolated.clearStorageData(),
            page.isolated.clearCache()
        ];
        if (typeof page.isolated.clearAuthCache === "function") tasks.push(page.isolated.clearAuthCache());
        await Promise.allSettled(tasks);
    }
}

async function snapshotOf(page: Page) {
    if (!page.shown || page.view.webContents.isDestroyed()) return null;
    try {
        const image = await Promise.race([
            page.view.webContents.capturePage(),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 200))
        ]);
        return image && !image.isEmpty() ? `data:image/jpeg;base64,${image.toJPEG(85).toString("base64")}` : null;
    } catch { return null; }
}

async function launchExternal(url: unknown) {
    const link = classifyUrl(url);
    if (link.kind === "refused") return false;
    try { await shell.openExternal(link.href!); return true; } catch { return false; }
}

function configureSession(ses: Session) {
    if (configuredSessions.has(ses)) return ses;
    configuredSessions.add(ses);

    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
    ses.setDevicePermissionHandler(() => false);
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|discord)\/\S+/gi, ""));

    ses.on("will-download", (event, item, webContents) => {
        event.preventDefault();
        const page = pagesByContents.get(webContents);
        if (!page?.active) return;
        const url = item.getURL();
        const link = classifyUrl(url);
        if (link.kind === "web") {
            void launchExternal(link.href);
            handOff(page, { type: "download", url: link.href! });
        }
    });

    return ses;
}

function getSession(id: number, privateMode: boolean): Session {
    const ses = privateMode
        ? session.fromPartition(`${EPHEMERAL_PREFIX}${id}`, { cache: false })
        : session.fromPartition(PERSISTENT_PARTITION);
    return configureSession(ses);
}

function popupMenu(page: Page, params: ContextMenuParams) {
    if (!page.shown || !page.win.isFocused()) return;
    const items: MenuItemConstructorOptions[] = [];
    const link = classifyUrl(params.linkURL);
    if (link.kind !== "refused") {
        items.push(
            { label: "Open Link in Browser", click: () => void launchExternal(link.href) },
            { label: "Copy Link", click: () => clipboard.writeText(link.href!) },
            { type: "separator" }
        );
    }
    if (params.isEditable) {
        items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" });
    } else if (params.selectionText.trim()) {
        items.push({ role: "copy" }, { type: "separator" });
    }
    items.push(
        { label: "Back", enabled: canGo(page, "Back"), click: () => navigate(page, "back") },
        { label: "Forward", enabled: canGo(page, "Forward"), click: () => navigate(page, "forward") },
        { label: "Reload", click: () => navigate(page, "reload") }
    );
    const current = classifyUrl(currentUrl(page));
    if (current.kind === "web") {
        items.push(
            { type: "separator" },
            { label: "Copy Page URL", click: () => clipboard.writeText(current.href!) },
            { label: "Open in Browser", click: () => void launchExternal(current.href) }
        );
    }
    Menu.buildFromTemplate(items).popup({ window: page.win });
}

function guard(page: Page, event: Pick<Event, "preventDefault"> & { url: string; isMainFrame: boolean; }) {
    if (!event.isMainFrame && isAllowedSubframeUrl(event.url)) return;
    if (event.isMainFrame && isAllowedWebBlobUrl(event.url)) return;
    const link = classifyUrl(event.url);
    if (link.kind === "web") return;
    event.preventDefault();
    if (event.isMainFrame && link.kind === "discord" && takeGesture(page)) {
        handOff(page, { type: "discord", url: link.href! });
    }
}

function getOwnerPages(owner: WebContents, win: BrowserWindow) {
    const existing = pagesByOwner.get(owner);
    if (existing) return existing;

    const pages = new Map<number, Page>();
    pagesByOwner.set(owner, pages);

    const closeAll = () => { for (const page of pages.values()) void dispose(page); };
    const hideAll = () => { for (const page of pages.values()) hide(page); };
    owner.on("did-start-navigation", details => {
        if (details.isMainFrame && !details.isSameDocument) closeAll();
    });
    owner.on("render-process-gone", closeAll);
    win.on("closed", closeAll);
    win.on("minimize", hideAll);
    win.on("hide", hideAll);
    win.on("app-command", (_event, cmd) => {
        if (!win.isFocused()) return;
        const page = [...pages.values()].find(page => page.shown && page.view.webContents.isFocused());
        if (!page) return;
        if (cmd === "browser-backward") navigate(page, "back");
        else if (cmd === "browser-forward") navigate(page, "forward");
    });
    return pages;
}

function wire(page: Page) {
    const wc = page.view.webContents;
    const closePage = () => { void dispose(page); };

    wc.on("will-frame-navigate", details => {
        if (!(details.isSameDocument && details.url.startsWith("about:"))) {
            guard(page, details);
        }
    });
    wc.on("will-redirect", details => {
        guard(page, details);
    });

    wc.setWindowOpenHandler(({ url }) => {
        const target = classifyUrl(url);
        if (target.kind !== "refused" && (takeGesture(page) || (page.shown && page.win.isFocused()))) {
            if (target.kind === "discord") {
                handOff(page, { type: "discord", url: target.href! });
            } else {
                setImmediate(() => { if (isOpen(page)) load(page, target.href!, false); });
            }
        }
        return { action: "deny" };
    });

    wc.on("did-start-loading", () => {
        if (isOpen(page)) page.loading = true;
    });
    wc.on("did-navigate", () => {
        if (isOpen(page)) {
            page.failed = false;
            page.errorDescription = "";
            markReady(page);
        }
    });
    wc.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
        if (isMainFrame && isOpen(page)) markReady(page);
    });
    wc.on("dom-ready", () => {
        if (isOpen(page)) markReady(page);
    });
    wc.on("did-finish-load", () => {
        if (isOpen(page)) {
            page.loading = false;
            page.failed = false;
            page.errorDescription = "";
            markReady(page);
        }
    });
    wc.on("did-stop-loading", () => {
        if (isOpen(page)) page.loading = false;
    });
    wc.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
        // Ignore ERR_ABORTED (-3) which happens on normal redirects or user-cancelled loads.
        if (!isMainFrame || code === -3 || !isOpen(page)) return;
        clearReadyTimer(page);
        page.failed = true;
        page.loading = false;
        page.ready = false;
        page.errorDescription = description || `Error ${code}`;
        page.requested = classifyUrl(url).kind === "web" ? url : page.requested;
    });

    wc.on("render-process-gone", closePage);
    wc.on("destroyed", closePage);
    wc.on("context-menu", (_event, params) => popupMenu(page, params));
    wc.on("input-event", (_event, input) => {
        if (["mouseDown", "rawKeyDown", "keyDown", "gestureTap"].includes(input.type)) page.gate.gesture();
    });
    wc.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || input.isAutoRepeat) return;
        const mod = process.platform === "darwin" ? input.meta : input.control;
        if (input.key === "Escape" && page.escapeCloses) {
            event.preventDefault();
            page.closeRequested = true;
        } else if (input.alt && input.key === "ArrowLeft") {
            event.preventDefault();
            navigate(page, "back");
        } else if (input.alt && input.key === "ArrowRight") {
            event.preventDefault();
            navigate(page, "forward");
        } else if (input.key === "F5" || (mod && input.key.toLowerCase() === "r")) {
            event.preventDefault();
            navigate(page, "reload");
        } else if (input.key === "Enter" || input.key === " ") {
            page.gate.gesture();
        }
    });
}

export function open(event: IpcMainInvokeEvent, id: unknown, url: unknown, privateMode: unknown): boolean {
    const win = ownerOf(event);
    const target = classifyUrl(url);
    if (!win || target.kind !== "web" || typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return false;
    const hostView = ensureHostView(win);
    if (!hostView) return false;

    const isPrivate = privateMode === true;
    const pages = getOwnerPages(event.sender, win);
    const previous = pages.get(id);
    if (previous && previous.privateMode === isPrivate && !previous.view.webContents.isDestroyed()) {
        previous.active = true;
        load(previous, target.href!, false);
        return true;
    }
    if (previous) void dispose(previous);
    if (pages.size >= MAX_PAGES_PER_WINDOW) return false;

    const ses = getSession(id, isPrivate);
    const view = new WebContentsView({
        webPreferences: {
            session: ses,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            nodeIntegrationInWorker: false,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
            disableDialogs: true,
            navigateOnDragDrop: false,
            devTools: false,
            backgroundThrottling: false,
            autoplayPolicy: "document-user-activation-required"
        }
    });

    const page: Page = {
        id,
        owner: event.sender,
        win,
        hostView,
        view,
        isolated: ses,
        privateMode: isPrivate,
        gate: new HandoffGate(),
        active: true,
        shown: false,
        requested: target.href!,
        failed: false,
        errorDescription: "",
        loading: true,
        ready: false,
        escapeCloses: false,
        closeRequested: false,
        lastBounds: null,
        lastRadius: -1,
        readyTimer: null,
        handoffs: [],
        syncVersion: 0
    };
    pages.set(id, page);
    pagesByContents.set(view.webContents, page);

    try {
        view.setBackgroundColor("#111214");
        view.setVisible(false);
        wire(page);
        hostView.addChildView(view);
        load(page, target.href!, true);
        return true;
    } catch (error) {
        void dispose(page);
        throw error;
    }
}

/** Positions, rounds, and shows/hides the native view; returns live page state and a snapshot when hiding. */
export async function sync(
    event: IpcMainInvokeEvent,
    id: unknown,
    bounds: unknown,
    wantsVisible: unknown,
    borderRadius: unknown = 0,
    escapeCloses: unknown = false
): Promise<PageState | null> {
    const page = pageOf(event, id);
    if (!page) return null;

    const version = ++page.syncVersion;
    page.active = true;
    page.escapeCloses = escapeCloses === true;

    const content = page.win.getContentBounds();
    const zoom = ownerZoomFactor(page.owner);
    const rect = toViewBounds(bounds, content, zoom);
    if (rect && !sameRect(rect, page.lastBounds)) {
        page.lastBounds = rect;
        page.view.setBounds(rect);
    }

    const scale = viewScale(bounds, content, zoom);
    const rawRadius = typeof borderRadius === "number" && Number.isFinite(borderRadius) ? borderRadius : 0;
    const radius = Math.max(0, Math.min(32, Math.round(rawRadius * scale)));
    if (radius !== page.lastRadius) {
        page.lastRadius = radius;
        if (typeof page.view.setBorderRadius === "function") {
            page.view.setBorderRadius(radius);
        }
    }

    const visible = wantsVisible === true && !!rect && !page.failed && page.ready && page.win.isVisible() && !page.win.isMinimized();
    if (!visible) {
        const frame = page.shown && rect ? await snapshotOf(page) : null;
        if (version !== page.syncVersion) return null;
        hide(page);
        return pageState(page, frame);
    }

    if (!page.shown) {
        for (const other of pagesByOwner.get(page.owner)?.values() ?? []) {
            if (other !== page) {
                other.active = false;
                if (other.shown) hide(other);
            }
        }
        page.shown = true;
        const siblings = (page.hostView as View & { children?: View[]; }).children;
        if (Array.isArray(siblings) && siblings[siblings.length - 1] !== page.view) {
            page.hostView.addChildView(page.view);
        }
        page.view.setVisible(true);
        setBackgroundThrottling(page, false);
        if (page.escapeCloses && page.win.isFocused()) page.view.webContents.focus();
    }

    return pageState(page, null);
}

export function hideView(event: IpcMainInvokeEvent, id: unknown) {
    const page = pageOf(event, id);
    if (page) {
        page.active = false;
        page.closeRequested = false;
        page.escapeCloses = false;
        hide(page);
    }
}

export function go(event: IpcMainInvokeEvent, id: unknown, action: Action) {
    const page = pageOf(event, id);
    if (page) navigate(page, action);
}

export async function close(event: IpcMainInvokeEvent, id: unknown) {
    const page = pageOf(event, id);
    if (page) await dispose(page);
}

export async function clearData(event: IpcMainInvokeEvent): Promise<boolean> {
    if (!ownerOf(event)) return false;
    const ses = session.fromPartition(PERSISTENT_PARTITION);
    const tasks: Array<Promise<unknown>> = [
        ses.clearStorageData(),
        ses.clearCache()
    ];
    if (typeof ses.clearAuthCache === "function") tasks.push(ses.clearAuthCache());
    const results = await Promise.allSettled(tasks);
    return results.every(r => r.status === "fulfilled");
}

export function openExternal(event: IpcMainInvokeEvent, id: unknown, url: unknown) {
    return pageOf(event, id) ? launchExternal(url) : Promise.resolve(false);
}

export function openDiscordAuth(event: IpcMainInvokeEvent, id: unknown, url: unknown) {
    const page = pageOf(event, id);
    const link = classifyUrl(url);
    return page && link.kind === "discord" && discordLinkTarget(link.href!) === "browser"
        ? launchExternal(link.href)
        : Promise.resolve(false);
}
