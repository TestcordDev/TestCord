/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * Adapted from Evi's Side Browser (BleedDev/evi), 2026.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BrowserWindow, clipboard, Menu, session, shell, WebContentsView } from "electron";
import type { ContextMenuParams, Event, IpcMainInvokeEvent, MenuItemConstructorOptions, Session, WebContents } from "electron";

import { classifyUrl, discordLinkTarget, HandoffGate, toViewBounds } from "./links";

export type Action = "back" | "forward" | "reload" | "stop";
export interface Handoff { type: "discord" | "download"; url: string; }
export interface PageState {
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    loaded: boolean;
    failed: boolean;
    snapshot: string | null;
    handoffs: Handoff[];
}

interface Page {
    id: number;
    owner: WebContents;
    win: BrowserWindow;
    view: WebContentsView;
    isolated: Session;
    gate: HandoffGate;
    shown: boolean;
    requested: string;
    failed: boolean;
    loaded: boolean;
    handoffs: Handoff[];
    unhook(): void;
}

const PARTITION_PREFIX = "testcord-side-browser-";
const DISCORD_ORIGINS = new Set([
    "https://discord.com", "https://canary.discord.com", "https://ptb.discord.com", "https://development.discord.com",
    "https://discordapp.com", "https://canary.discordapp.com", "https://ptb.discordapp.com"
]);
const pages = new Map<WebContents, Page>();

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
function canGo(page: Page, direction: "Back" | "Forward") {
    const wc = page.view.webContents;
    const history = wc.navigationHistory;
    if (history) return history[`canGo${direction}`]();
    return direction === "Back" ? wc.canGoBack() : wc.canGoForward();
}
function pageState(page: Page, snapshot: string | null): PageState {
    const wc = page.view.webContents;
    return {
        url: currentUrl(page), title: page.loaded && !page.failed ? wc.getTitle().slice(0, 256) : "",
        canGoBack: canGo(page, "Back"), canGoForward: canGo(page, "Forward"),
        loading: wc.isLoadingMainFrame() && !page.failed, loaded: page.loaded, failed: page.failed,
        snapshot, handoffs: page.handoffs.splice(0)
    };
}
function takeGesture(page: Page) {
    return page.gate.take(page.shown && page.win.isFocused() && page.view.webContents.isFocused());
}
function handOff(page: Page, event: Handoff) {
    if (!page.handoffs.length || page.handoffs[page.handoffs.length - 1].url !== event.url) {
        if (page.handoffs.length >= 4) page.handoffs.shift();
        page.handoffs.push(event);
    }
}
function load(page: Page, url: string) {
    const link = classifyUrl(url);
    if (link.kind !== "web") return;
    page.requested = link.href!;
    page.failed = false;
    page.loaded = false;
    void page.view.webContents.loadURL(link.href!).catch(() => { /* did-fail-load reports real failures. */ });
}
function navigate(page: Page, action: unknown) {
    const wc = page.view.webContents;
    const history = wc.navigationHistory;
    if (action === "back" && canGo(page, "Back")) { page.failed = false; history ? history.goBack() : wc.goBack(); }
    else if (action === "forward" && canGo(page, "Forward")) { page.failed = false; history ? history.goForward() : wc.goForward(); }
    else if (action === "reload") { if (page.failed) load(page, page.requested); else wc.reload(); }
    else if (action === "stop") wc.stop();
}
function hide(page: Page) {
    if (!page.shown) return;
    page.shown = false;
    page.gate.clearGesture();
    if (!page.view.webContents.isDestroyed()) page.view.setVisible(false);
    if (!page.owner.isDestroyed() && page.view.webContents.isFocused()) page.owner.focus();
}
async function dispose(page: Page) {
    if (pages.get(page.owner) !== page) return;
    pages.delete(page.owner);
    hide(page);
    page.unhook();
    if (!page.win.isDestroyed()) page.win.contentView.removeChildView(page.view);
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close({ waitForBeforeUnload: false });
    await Promise.all([page.isolated.clearStorageData(), page.isolated.clearCache()]).catch(() => { });
}
async function snapshotOf(page: Page) {
    if (!page.shown || page.view.webContents.isDestroyed()) return null;
    try {
        const image = await Promise.race([
            page.view.webContents.capturePage(),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 250))
        ]);
        return image && !image.isEmpty() ? `data:image/jpeg;base64,${image.toJPEG(85).toString("base64")}` : null;
    } catch { return null; }
}
async function launchExternal(url: unknown) {
    const link = classifyUrl(url);
    if (link.kind === "refused") return false;
    try { await shell.openExternal(link.href!); return true; } catch { return false; }
}
function isolatedSession(id: number) {
    const ses = session.fromPartition(`${PARTITION_PREFIX}${id}`, { cache: false });
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setDevicePermissionHandler(() => false);
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|discord)\/\S+/gi, ""));
    return ses;
}
function popupMenu(page: Page, params: ContextMenuParams) {
    if (!page.shown || !page.win.isFocused()) return;
    const items: MenuItemConstructorOptions[] = [];
    const link = classifyUrl(params.linkURL);
    if (link.kind !== "refused") items.push(
        { label: "Open Link in Browser", click: () => void launchExternal(link.href) },
        { label: "Copy Link", click: () => clipboard.writeText(link.href!) },
        { type: "separator" }
    );
    if (params.isEditable) items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" });
    else if (params.selectionText.trim()) items.push({ role: "copy" }, { type: "separator" });
    items.push(
        { label: "Back", enabled: canGo(page, "Back"), click: () => navigate(page, "back") },
        { label: "Forward", enabled: canGo(page, "Forward"), click: () => navigate(page, "forward") },
        { label: "Reload", click: () => navigate(page, "reload") }
    );
    const current = classifyUrl(currentUrl(page));
    if (current.kind === "web") items.push({ type: "separator" }, { label: "Open in Browser", click: () => void launchExternal(current.href) });
    Menu.buildFromTemplate(items).popup({ window: page.win });
}
function guard(page: Page, event: Event & { url: string; isMainFrame: boolean; }) {
    const link = classifyUrl(event.url);
    if (link.kind === "web") return;
    event.preventDefault();
    if (event.isMainFrame && link.kind === "discord" && takeGesture(page)) handOff(page, { type: "discord", url: link.href! });
}
function wire(page: Page) {
    const { owner, win, view } = page;
    const wc = view.webContents;
    const closePage = () => { void dispose(page); };
    const hidePage = () => hide(page);
    const onOwnerNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean; }) => {
        if (details.isMainFrame && !details.isSameDocument) closePage();
    };
    owner.on("did-start-navigation", onOwnerNavigation);
    owner.on("render-process-gone", closePage);
    win.on("closed", closePage);
    win.on("minimize", hidePage);
    win.on("hide", hidePage);
    page.unhook = () => {
        if (!owner.isDestroyed()) {
            owner.removeListener("did-start-navigation", onOwnerNavigation);
            owner.removeListener("render-process-gone", closePage);
        }
        if (!win.isDestroyed()) {
            win.removeListener("closed", closePage);
            win.removeListener("minimize", hidePage);
            win.removeListener("hide", hidePage);
        }
    };

    wc.on("will-frame-navigate", (details) => { if (!(details.isSameDocument && details.url.startsWith("about:"))) guard(page, { ...details, preventDefault: () => details.preventDefault() }); });
    wc.on("will-redirect", (details) => guard(page, { ...details, preventDefault: () => details.preventDefault() }));
    wc.setWindowOpenHandler(({ url }) => {
        const target = classifyUrl(url);
        if (target.kind !== "refused" && takeGesture(page)) {
            if (target.kind === "discord") handOff(page, { type: "discord", url: target.href! });
            else setImmediate(() => { if (pages.get(owner) === page) load(page, target.href!); });
        }
        return { action: "deny" };
    });
    wc.on("did-start-loading", () => { if (pages.get(owner) === page) page.loaded = false; });
    wc.on("did-finish-load", () => { if (pages.get(owner) === page) { page.loaded = true; page.failed = false; } });
    wc.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
        if (!isMainFrame || code === -3 || pages.get(owner) !== page) return;
        page.failed = true;
        page.loaded = false;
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
        if (input.alt && input.key === "ArrowLeft") { event.preventDefault(); navigate(page, "back"); }
        else if (input.alt && input.key === "ArrowRight") { event.preventDefault(); navigate(page, "forward"); }
        else if (input.key === "F5" || mod && input.key.toLowerCase() === "r") { event.preventDefault(); navigate(page, "reload"); }
        else if (input.key === "Enter" || input.key === " ") page.gate.gesture();
    });
}

export function open(event: IpcMainInvokeEvent, id: unknown, url: unknown): boolean {
    const win = ownerOf(event);
    const target = classifyUrl(url);
    if (!win || target.kind !== "web" || !Number.isSafeInteger(id) || (id as number) < 1) return false;
    if (!win.contentView) return false;
    const previous = pages.get(event.sender);
    if (previous?.id === id && previous) { load(previous, target.href!); return true; }
    if (previous) void dispose(previous);
    const view = new WebContentsView({ webPreferences: {
        session: isolatedSession(id as number), sandbox: true, contextIsolation: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
        disableDialogs: true, navigateOnDragDrop: false, devTools: false,
        autoplayPolicy: "document-user-activation-required"
    } });
    const page: Page = {
        id: id as number, owner: event.sender, win, view, isolated: view.webContents.session,
        gate: new HandoffGate(), shown: false, requested: target.href!, failed: false, loaded: false,
        handoffs: [], unhook: () => { }
    };
    pages.set(event.sender, page);
    try {
        view.setVisible(false);
        wire(page);
        win.contentView.addChildView(view);
        load(page, target.href!);
        return true;
    } catch (error) {
        void dispose(page);
        throw error;
    }
}

/** Positions and shows/hides the native view; returns the new page state and a frame for when it hides. */
export async function sync(event: IpcMainInvokeEvent, id: unknown, bounds: unknown, wantsVisible: unknown): Promise<PageState | null> {
    const page = pageOf(event, id);
    if (!page) return null;
    const rect = toViewBounds(bounds, page.win.getContentBounds(), page.owner.getZoomFactor());
    if (rect) page.view.setBounds(rect);
    const visible = wantsVisible === true && !!rect && !page.failed && page.loaded && page.win.isVisible() && !page.win.isMinimized();
    const frame = page.shown && !visible ? await snapshotOf(page) : null;
    if (visible !== page.shown) { page.shown = visible; page.view.setVisible(visible); }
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
