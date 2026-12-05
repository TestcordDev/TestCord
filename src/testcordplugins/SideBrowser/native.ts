/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BrowserWindow, clipboard, type ContextMenuParams, type Event, type IpcMainInvokeEvent, Menu, type MenuItemConstructorOptions, type Session, session, shell, type WebContents, WebContentsView } from "electron";

import { classifyUrl, discordLinkTarget, HandoffGate, type Rect, sameRect, toViewBounds, viewScale } from "./links";

export type Action = "back" | "forward" | "reload" | "stop";
export interface Handoff { type: "discord" | "download"; url: string; }
export interface PageState {
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    ready: boolean;
    failed: boolean;
    errorDescription: string;
    snapshot: string | null;
    handoffs: Handoff[];
    closeRequested: boolean;
}

interface Page {
    id: number;
    owner: WebContents;
    win: BrowserWindow;
    view: WebContentsView;
    isolated: Session;
    privateMode: boolean;
    gate: HandoffGate;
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
    unhook(): void;
}

const PERSISTENT_PARTITION = "persist:testcord-side-browser";
const EPHEMERAL_PREFIX = "testcord-side-browser-ephemeral-";
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
const DISCORD_ORIGINS = new Set([
    "https://discord.com", "https://canary.discord.com", "https://ptb.discord.com", "https://development.discord.com",
    "https://discordapp.com", "https://canary.discordapp.com", "https://ptb.discordapp.com"
]);

const pages = new Map<WebContents, Page>();
const configuredSessions = new WeakSet<Session>();

function ownerOf(event: IpcMainInvokeEvent): BrowserWindow | null {
    if (event.sender.isDestroyed()) return null;
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !DISCORD_ORIGINS.has(frame.origin)) return null;
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && !win.isDestroyed() && win.webContents === event.sender ? win : null;
}

function pageOf(event: IpcMainInvokeEvent, id: unknown): Page | null {
    const win = ownerOf(event);
    const page = pages.get(event.sender);
    if (!page || !win || page.id !== id || page.win !== win || page.view.webContents.isDestroyed()) return null;
    return page;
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

function load(page: Page, url: string, resetReady = false) {
    const link = classifyUrl(url);
    if (link.kind !== "web") return;
    clearReadyTimer(page);
    page.requested = link.href!;
    page.failed = false;
    page.errorDescription = "";
    page.loading = true;
    page.closeRequested = false;
    if (resetReady) page.ready = false;

    // Show progressive browser rendering even if a slow page takes long to finish loading subresources.
    page.readyTimer = setTimeout(() => {
        page.readyTimer = null;
        if (pages.get(page.owner) === page && !page.failed) page.ready = true;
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
    if (pages.get(page.owner) !== page) return;
    pages.delete(page.owner);
    hide(page);
    page.unhook();
    if (!page.win.isDestroyed()) {
        try { page.win.contentView.removeChildView(page.view); } catch { /* Already detached. */ }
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
        const url = item.getURL();
        const link = classifyUrl(url);
        if (link.kind === "web") {
            void launchExternal(link.href);
            for (const page of pages.values()) {
                if (page.view.webContents === webContents) {
                    handOff(page, { type: "download", url: link.href! });
                    break;
                }
            }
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

function guard(page: Page, event: Event & { url: string; isMainFrame: boolean; }) {
    const link = classifyUrl(event.url);
    if (link.kind === "web") return;
    event.preventDefault();
    if (event.isMainFrame && link.kind === "discord" && takeGesture(page)) {
        handOff(page, { type: "discord", url: link.href! });
    }
}

function wire(page: Page) {
    const { owner, win, view } = page;
    const wc = view.webContents;
    const closePage = () => { void dispose(page); };
    const hidePage = () => hide(page);
    const onOwnerNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean; }) => {
        if (details.isMainFrame && !details.isSameDocument) closePage();
    };
    const onAppCommand = (_event: Event, cmd: string) => {
        if (!page.shown || !win.isFocused() || !wc.isFocused()) return;
        if (cmd === "browser-backward") navigate(page, "back");
        else if (cmd === "browser-forward") navigate(page, "forward");
    };

    owner.on("did-start-navigation", onOwnerNavigation);
    owner.on("render-process-gone", closePage);
    win.on("closed", closePage);
    win.on("minimize", hidePage);
    win.on("hide", hidePage);
    win.on("app-command", onAppCommand);

    page.unhook = () => {
        if (!owner.isDestroyed()) {
            owner.removeListener("did-start-navigation", onOwnerNavigation);
            owner.removeListener("render-process-gone", closePage);
        }
        if (!win.isDestroyed()) {
            win.removeListener("closed", closePage);
            win.removeListener("minimize", hidePage);
            win.removeListener("hide", hidePage);
            win.removeListener("app-command", onAppCommand);
        }
    };

    wc.on("will-frame-navigate", details => {
        if (!(details.isSameDocument && details.url.startsWith("about:"))) {
            guard(page, { ...details, preventDefault: () => details.preventDefault() });
        }
    });
    wc.on("will-redirect", details => {
        guard(page, { ...details, preventDefault: () => details.preventDefault() });
    });

    wc.setWindowOpenHandler(({ url }) => {
        const target = classifyUrl(url);
        if (target.kind !== "refused" && (takeGesture(page) || (page.shown && page.win.isFocused()))) {
            if (target.kind === "discord") {
                handOff(page, { type: "discord", url: target.href! });
            } else {
                setImmediate(() => { if (pages.get(owner) === page) load(page, target.href!, false); });
            }
        }
        return { action: "deny" };
    });

    wc.on("did-start-loading", () => {
        if (pages.get(owner) === page) page.loading = true;
    });
    wc.on("did-navigate", () => {
        if (pages.get(owner) === page) markReady(page);
    });
    wc.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
        if (isMainFrame && pages.get(owner) === page) markReady(page);
    });
    wc.on("dom-ready", () => {
        if (pages.get(owner) === page) markReady(page);
    });
    wc.on("did-finish-load", () => {
        if (pages.get(owner) === page) {
            page.loading = false;
            page.failed = false;
            page.errorDescription = "";
            markReady(page);
        }
    });
    wc.on("did-stop-loading", () => {
        if (pages.get(owner) === page) page.loading = false;
    });
    wc.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
        // Ignore ERR_ABORTED (-3) which happens on normal redirects or user-cancelled loads.
        if (!isMainFrame || code === -3 || pages.get(owner) !== page) return;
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
    if (!win || target.kind !== "web" || !Number.isSafeInteger(id) || (id as number) < 1) return false;
    if (!win.contentView) return false;

    const isPrivate = privateMode === true;
    const previous = pages.get(event.sender);
    if (previous && previous.id === id && previous.privateMode === isPrivate && !previous.view.webContents.isDestroyed()) {
        load(previous, target.href!, false);
        return true;
    }
    if (previous) void dispose(previous);

    const ses = getSession(id as number, isPrivate);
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
            autoplayPolicy: "document-user-activation-required"
        }
    });

    const page: Page = {
        id: id as number,
        owner: event.sender,
        win,
        view,
        isolated: ses,
        privateMode: isPrivate,
        gate: new HandoffGate(),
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
        unhook: () => { }
    };
    pages.set(event.sender, page);

    try {
        view.setBackgroundColor("#111214");
        view.setVisible(false);
        wire(page);
        win.contentView.addChildView(view);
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
    const frame = page.shown && !visible ? await snapshotOf(page) : null;
    if (visible !== page.shown) {
        page.shown = visible;
        page.view.setVisible(visible);
        if (visible && page.escapeCloses && page.win.isFocused()) {
            page.view.webContents.focus();
        } else if (!visible && !page.owner.isDestroyed() && page.view.webContents.isFocused()) {
            page.owner.focus();
        }
    }

    return pageState(page, frame);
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
