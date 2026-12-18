/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import ErrorBoundary from "@components/ErrorBoundary";
import { ChevronSmallLeftIcon, ChevronSmallRightIcon, CopyIcon, OpenExternalIcon, WebsiteIcon } from "@components/Icons";
import { closeTab, getActiveTab, getActiveWebTab, getTabs, openWebTab, removeWebTabs, subscribe as subscribeTabs, updateWebTab } from "@testcordplugins/chromeTabs/util/store";
import type { WebTabPage } from "@testcordplugins/chromeTabs/util/types";
import { copyToClipboard } from "@utils/clipboard";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { PluginNative } from "@utils/types";
import { filters, find } from "@webpack";
import { createRoot, React, showToast, Toasts } from "@webpack/common";

import { clampWidth, classifyUrl, discordLinkTarget, displayHost, type Gesture, type Mode, MODES, opensInPanel, type PanelBounds, parseSiteRules, type Rect, resolveDefaultView, samplePoints, type SiteRules, type ViewMode } from "./links";
import type { Action, PageInfo, PageState } from "./native";
import { settings } from "./settings";

type NativeApi = PluginNative<typeof import("./native")>;
const Native = IS_DISCORD_DESKTOP && typeof VencordNative !== "undefined"
    ? ((VencordNative.pluginHelpers["Side Browser"] ?? (VencordNative.pluginHelpers as Record<string, unknown>).SideBrowser) as NativeApi | undefined) ?? null
    : null;

type Phase = "closed" | "open" | "closing";
type PanelState = PageInfo & { phase: Phase; viewMode: ViewMode; };
const CLOSED: PanelState = {
    phase: "closed",
    viewMode: "glance",
    url: "",
    title: "",
    canGoBack: false,
    canGoForward: false,
    loading: false,
    ready: false,
    failed: false,
    errorDescription: ""
};

const GLANCE_RADIUS = 14;
const logger = new Logger("Side Browser");

let mode: Mode = "all";
let rules: SiteRules = { open: [], never: [] };
let panel: PanelState = CLOSED;
let panelId = 0;
let nextPageId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
let hosts = 0;
const viewMounts = new Map<number, symbol>();
const browserTabIds = new Set<number>();
let unsubscribeTabs: (() => void) | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
let portalContainer: HTMLDivElement | null = null;
let portalRoot: ReturnType<typeof createRoot> | null = null;

const middleClicks = new WeakSet<Event>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
function notify() {
    for (const listener of [...listeners]) listener();
}
function publish(next: PanelState) {
    panel = next;
    notify();
}
function defaultViewMode(): ViewMode {
    const resolved = resolveDefaultView(settings.store.defaultView, false);
    return resolved === "tab" ? "glance" : resolved;
}
function refreshRules() {
    mode = MODES.includes(settings.store.mode as Mode) ? settings.store.mode as Mode : "all";
    rules = parseSiteRules(settings.store.sites);
}
function gesture(event: any): Gesture {
    const native = event?.nativeEvent ?? event;
    return middleClicks.has(native) ? "middle" : native?.ctrlKey || native?.metaKey ? "modified" : "click";
}
function wantsPanel(url: unknown, event: unknown, props: any): url is string {
    if (!Native || typeof url !== "string" || typeof props?.onConfirm === "function") return false;
    refreshRules();
    return opensInPanel(url, { mode, rules, gesture: gesture(event) });
}
function hideNativeView(id: number) {
    if (Native && id) void Native.hideView(id).catch(error => logger.error("Couldn't hide browser view", error));
}
function closeNativeView(id: number) {
    if (Native && id) void Native.close(id).catch(error => logger.error("Couldn't close browser view", error));
}
function discardPanel() {
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
    }
    if (panelId) {
        closeNativeView(panelId);
        panelId = 0;
    }
    if (panel.phase !== "closed") publish(CLOSED);
}
function openInChromeTab(href: string): boolean {
    if (!Native || !canOpenChromeTab()) return false;
    const activeWebId = getActiveWebTab()?.web?.pageId;
    if (activeWebId) hideNativeView(activeWebId);
    discardPanel();

    const id = ++nextPageId;
    const page: WebTabPage = {
        pageId: id,
        url: href,
        title: "",
        canGoBack: false,
        canGoForward: false,
        loading: true,
        ready: false,
        failed: false,
        errorDescription: ""
    };

    browserTabIds.add(id);
    if (!openWebTab(page)) {
        browserTabIds.delete(id);
        return false;
    }

    const onFailure = () => {
        if (!browserTabIds.has(id)) return;
        browserTabIds.delete(id);
        closeNativeView(id);
        const tab = getTabs().find(t => t.web?.pageId === id);
        if (tab) closeTab(tab.id);
        showToast("Side Browser couldn't open that page.", Toasts.Type.FAILURE);
    };

    void Native.open(id, href, !!settings.store.privateMode).then(ok => {
        if (!ok) onFailure();
    }).catch(error => {
        logger.error("Couldn't open page", error);
        onFailure();
    });
    return true;
}
function openInPanel(rawUrl: unknown): boolean {
    const link = classifyUrl(rawUrl);
    if (!Native || link.kind !== "web") return false;
    if (resolveDefaultView(settings.store.defaultView, canOpenChromeTab()) === "tab") {
        if (openInChromeTab(link.href!)) return true;
    }
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
    }
    const id = panelId ||= ++nextPageId;
    const previous = panel;
    const isReusingOpen = previous.phase === "open";
    const nextViewMode = isReusingOpen ? previous.viewMode : defaultViewMode();
    const sameUrl = previous.url === link.href;
    const activeWebId = getActiveWebTab()?.web?.pageId;
    if (activeWebId) hideNativeView(activeWebId);

    mountPortal();
    publish({
        ...previous,
        phase: "open",
        viewMode: nextViewMode,
        url: link.href!,
        title: sameUrl ? previous.title : "",
        canGoBack: isReusingOpen && previous.canGoBack,
        canGoForward: isReusingOpen && previous.canGoForward,
        loading: true,
        ready: isReusingOpen && previous.ready && !previous.failed,
        failed: false,
        errorDescription: ""
    });

    const onFailure = () => {
        if (panelId !== id || panel.phase !== "open") return;
        closeNativeView(id);
        panelId = 0;
        publish(CLOSED);
        showToast("Side Browser couldn't open that page.", Toasts.Type.FAILURE);
    };
    void Native.open(id, link.href!, !!settings.store.privateMode).then(ok => {
        if (!ok) onFailure();
    }).catch(error => {
        logger.error("Couldn't open page", error);
        onFailure();
    });
    return true;
}
function setViewMode(nextMode: ViewMode) {
    if (panel.phase !== "open" || panel.viewMode === nextMode) return;
    publish({ ...panel, viewMode: nextMode });
}
function closePanel() {
    if (panel.phase !== "open") return;
    const closingId = panelId;
    publish({ ...panel, phase: "closing" });
    hideNativeView(closingId);
    closeTimer = setTimeout(() => {
        closeTimer = undefined;
        if (panel.phase !== "closing") return;
        closeNativeView(closingId);
        panelId = 0;
        publish(CLOSED);
    }, 150);
}
function canOpenChromeTab() {
    return isPluginEnabled("ChromeTabs") && !!getActiveTab();
}
function moveToChromeTab() {
    if (panel.phase !== "open" || (!panel.ready && !panel.failed) || !canOpenChromeTab()) return;
    const { phase, viewMode, ...page } = panel;
    const id = panelId;
    if (!openWebTab({ pageId: id, ...page })) return;
    browserTabIds.add(id);
    hideNativeView(id);
    panelId = 0;
    publish(CLOSED);
}
function reconcileWebTabs() {
    const tabs = getTabs();
    for (const id of browserTabIds) {
        if (tabs.some(tab => tab.web?.pageId === id)) continue;
        browserTabIds.delete(id);
        closeNativeView(id);
    }
}
function openExternal(id: number, url: string) {
    if (Native && id && url) void Native.openExternal(id, url);
}
function openExternalAndClose() {
    openExternal(panelId, panel.url);
    closePanel();
}
function goAction(action: Action, id = panelId) {
    if (Native && id) void Native.go(id, action);
}
function copyCurrentUrl(url: string) {
    if (!url) return;
    void copyToClipboard(url).then(
        () => showToast("Link copied.", Toasts.Type.SUCCESS),
        () => showToast("Couldn't copy the link.", Toasts.Type.FAILURE)
    );
}
export async function clearBrowserData(): Promise<boolean> {
    if (!Native) return false;
    try {
        return await Native.clearData();
    } catch (error) {
        console.error("[Side Browser] Couldn't clear browsing data", error);
        return false;
    }
}

const discordLinkFilter = filters.byCode("skipExtensionCheck", "APP_DIRECTORY_PROFILE");
let discordLinks: ((url: string, options?: object) => (() => void) | undefined) | undefined;
function handleHandoffs(id: number, handoffs: PageState["handoffs"], escapeCloses: boolean) {
    if (!Native) return;
    for (const handoff of handoffs) {
        if (handoff.type === "download") {
            showToast("Download opened in your browser.", Toasts.Type.MESSAGE);
            continue;
        }
        const link = classifyUrl(handoff.url);
        if (link.kind !== "discord") continue;
        if (discordLinkTarget(link.href!) === "browser") {
            void Native.openDiscordAuth(id, link.href!);
            continue;
        }
        try {
            discordLinks ??= find(discordLinkFilter) as typeof discordLinks;
            const confirm = discordLinks?.(link.href!, { analyticsLocations: [] });
            if (confirm) {
                confirm();
                if (escapeCloses) closePanel();
            } else {
                void Native.openExternal(id, link.href!);
            }
        } catch (error) {
            console.error("[Side Browser] Discord couldn't handle the page link", error);
            void Native.openExternal(id, link.href!);
        }
    }
}

function onAuxClick(event: MouseEvent) {
    if (event.button !== 1 || !Native) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.target !== "_blank" || anchor.closest(".tc-side-browser") || anchor.closest(".tc-side-browser-glance")) return;
    refreshRules();
    if (!opensInPanel(anchor.href, { mode, rules, gesture: "middle" })) return;
    event.preventDefault();
    event.stopPropagation();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, view: window, button: 0 });
    middleClicks.add(click);
    anchor.dispatchEvent(click);
}

const IGNORED_OVERLAY_SELECTOR = "#vc-notification-container, .vc-notification-root, .vc-notification, [class*=\"chatToasts_\"], [class*=\"toast_\"]";

/**
 * Checks whether any interactive Discord UI (modals, context menus, popouts, settings)
 * is visually stacked on top of our view container. Uses elementFromPoint so invisible
 * pointer-events:none containers never cause false positives, and ignores corner toasts.
 */
function isCoveredByOverlay(body: HTMLElement, rect: Rect): boolean {
    for (const [x, y] of samplePoints(rect, 5, 5, 16)) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || body.contains(hit)) continue;
        if (hit.closest(IGNORED_OVERLAY_SELECTOR)) continue;
        return true;
    }
    return false;
}

interface SyncOptions {
    bodyRef: React.RefObject<HTMLDivElement | null>;
    shotRef: React.RefObject<HTMLImageElement | null>;
    id: number;
    surface: ViewMode | "tab";
    state: PageInfo;
    borderRadius: number;
    suspended?: boolean;
    onCoveredChange?: (covered: boolean) => void;
}

function useNativeViewSync({ bodyRef, shotRef, id, surface, state, borderRadius, suspended = false, onCoveredChange }: SyncOptions) {
    const latest = React.useRef({ state, onCoveredChange });
    latest.current = { state, onCoveredChange };

    React.useLayoutEffect(() => {
        const element = bodyRef.current;
        const image = shotRef.current;
        if (!Native || !element || !image) return;

        const token = Symbol();
        viewMounts.set(id, token);
        const escapeCloses = surface === "glance";
        let disposed = false;
        let frame = 0;
        let inFlight = false;
        let pending = false;

        const isCurrent = () => viewMounts.get(id) === token && (surface === "tab"
            ? panel.phase === "closed" && getActiveWebTab()?.web?.pageId === id
            : panel.phase === "open" && panelId === id && panel.viewMode === surface);

        const doSync = () => {
            if (disposed || !element.isConnected || !isCurrent()) return;
            if (inFlight) {
                pending = true;
                return;
            }
            const rect = element.getBoundingClientRect();
            const bounds: PanelBounds = {
                x: rect.left,
                y: rect.top,
                width: rect.width,
                height: rect.height,
                viewportWidth: window.innerWidth
            };
            const screenVisible = document.visibilityState === "visible" && bounds.width > 1 && bounds.height > 1;
            const covered = screenVisible ? isCoveredByOverlay(element, bounds) : true;
            latest.current.onCoveredChange?.(covered);
            const wantsVisible = screenVisible && !covered && !suspended;

            inFlight = true;
            pending = false;
            void Native.sync(id, bounds, wantsVisible, borderRadius, escapeCloses).then(result => {
                if (!result || disposed || !isCurrent()) return;
                if (result.closeRequested && escapeCloses) {
                    closePanel();
                    return;
                }
                const { snapshot, handoffs, closeRequested, ...page } = result;
                const prev = surface === "tab" ? latest.current.state : panel;
                const changed = prev.url !== page.url
                    || prev.title !== page.title
                    || prev.canGoBack !== page.canGoBack
                    || prev.canGoForward !== page.canGoForward
                    || prev.loading !== page.loading
                    || prev.ready !== page.ready
                    || prev.failed !== page.failed
                    || prev.errorDescription !== page.errorDescription;
                if (changed) {
                    if (surface === "tab") updateWebTab({ pageId: id, ...page });
                    else publish({ ...panel, ...page });
                }
                if (handoffs.length) handleHandoffs(id, handoffs, escapeCloses);
                if (snapshot) {
                    image.src = snapshot;
                    void image.decode().then(
                        () => { if (!disposed) image.hidden = wantsVisible; },
                        () => { image.hidden = true; }
                    );
                } else if (wantsVisible && result.ready && !result.failed) {
                    image.hidden = true;
                    image.removeAttribute("src");
                }
            }).catch(error => {
                if (!disposed) logger.error("Couldn't sync view", error);
            }).finally(() => {
                inFlight = false;
                if (pending && !disposed) schedule();
            });
        };

        const schedule = () => {
            if (!frame && !disposed) {
                frame = requestAnimationFrame(() => {
                    frame = 0;
                    doSync();
                });
            }
        };

        const resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(element);
        window.addEventListener("resize", schedule);
        document.addEventListener("visibilitychange", schedule);

        // Fast poll in Glance mode or while loading (for instant ready/Esc updates), lighter poll when idle in Sidebar.
        const pollMs = escapeCloses ? 120 : 250;
        const timer = setInterval(schedule, pollMs);
        schedule();

        return () => {
            disposed = true;
            cancelAnimationFrame(frame);
            clearInterval(timer);
            resizeObserver.disconnect();
            window.removeEventListener("resize", schedule);
            document.removeEventListener("visibilitychange", schedule);
            if (viewMounts.get(id) === token) {
                viewMounts.delete(id);
                hideNativeView(id);
            }
        };
    }, [bodyRef, shotRef, id, surface, borderRadius, suspended]);
}

function CloseSvg() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M18 6L6 18M6 6l12 12" />
        </svg>
    );
}

function ExpandExternalSvg() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
        </svg>
    );
}

function DockSidebarSvg() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <path d="M14 4v16" />
        </svg>
    );
}

function PopoutGlanceSvg() {
    return (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="5" width="16" height="14" rx="2.5" />
            <path d="M9 10h6v4H9z" />
        </svg>
    );
}

function ReloadSvg() {
    return (
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
        </svg>
    );
}

function IconButton({ label, disabled, onClick, className, children }: React.PropsWithChildren<{
    label: string;
    disabled?: boolean;
    onClick(): void;
    className?: string;
}>) {
    return (
        <button
            type="button"
            className={className ?? "tc-side-browser-button"}
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function PageOverlayState({ state, host, onReload, onExternal }: { state: PageInfo; host: string; onReload(): void; onExternal(): void; }) {
    if (state.ready && !state.failed) return null;
    return (
        <div className="tc-side-browser-message">
            {state.failed ? (
                <>
                    <p className="tc-side-browser-message-title">This page couldn&apos;t be loaded.</p>
                    {host && <span className="tc-side-browser-message-sub">{host}{state.errorDescription ? ` • ${state.errorDescription}` : ""}</span>}
                    <div className="tc-side-browser-message-actions">
                        <button type="button" className="tc-side-browser-action-btn tc-side-browser-action-primary" onClick={onReload}>Reload</button>
                        <button type="button" className="tc-side-browser-action-btn" onClick={onExternal}>Open in Browser</button>
                    </div>
                </>
            ) : (
                <>
                    <div className="tc-side-browser-spinner" aria-hidden="true" />
                    <p className="tc-side-browser-message-title">Loading {host || "page"}…</p>
                </>
            )}
        </div>
    );
}

function OpenInChromeTab({ state, className }: { state: PageInfo; className?: string; }) {
    const available = React.useSyncExternalStore(subscribeTabs, canOpenChromeTab);
    if (!available) return null;
    return (
        <IconButton className={className} label="Open in Chrome Tab" disabled={!state.ready && !state.failed} onClick={moveToChromeTab}>
            <WebsiteIcon height={16} width={16} />
        </IconButton>
    );
}

function GlanceOverlay({ state }: { state: PanelState; }) {
    const bodyRef = React.useRef<HTMLDivElement>(null);
    const shotRef = React.useRef<HTMLImageElement>(null);
    const [hidden, setHidden] = React.useState(false);
    const host = displayHost(state.url);

    useNativeViewSync({
        bodyRef,
        shotRef,
        id: panelId,
        surface: "glance",
        state,
        borderRadius: GLANCE_RADIUS,
        onCoveredChange: setHidden
    });

    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                closePanel();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, []);

    return (
        <div
            className="tc-side-browser-glance"
            data-closing={state.phase === "closing" ? "" : undefined}
            role="dialog"
            aria-modal="true"
            aria-label={state.title || host || "Glance Browser"}
            onMouseDown={event => {
                if (event.target === event.currentTarget) closePanel();
            }}
        >
            <div className="tc-side-browser-glance-stage">
                <div className="tc-side-browser-glance-frame">
                    {state.loading && <div className="tc-side-browser-progress tc-side-browser-progress-top" aria-hidden="true" />}
                    <div ref={bodyRef} className="tc-side-browser-body tc-side-browser-body-glance">
                        {hidden && <div className="tc-side-browser-covered" aria-hidden="true" />}
                        <img ref={shotRef} className="tc-side-browser-snapshot" alt="" hidden />
                        <PageOverlayState state={state} host={host} onReload={() => goAction("reload")} onExternal={openExternalAndClose} />
                    </div>
                </div>
                <div className="tc-side-browser-glance-actions" role="toolbar" aria-label="Glance controls">
                    <IconButton className="tc-side-browser-glance-btn" label="Close (Esc)" onClick={closePanel}>
                        <CloseSvg />
                    </IconButton>
                    <IconButton className="tc-side-browser-glance-btn" label="Open in Browser" disabled={!state.url} onClick={openExternalAndClose}>
                        <ExpandExternalSvg />
                    </IconButton>
                    <IconButton className="tc-side-browser-glance-btn" label="Open in Sidebar" onClick={() => setViewMode("sidebar")}>
                        <DockSidebarSvg />
                    </IconButton>
                    <OpenInChromeTab state={state} className="tc-side-browser-glance-btn" />

                    <div className="tc-side-browser-glance-divider" aria-hidden="true" />

                    <IconButton className="tc-side-browser-glance-btn tc-side-browser-glance-btn-secondary" label="Back (Alt+Left)" disabled={!state.canGoBack} onClick={() => goAction("back")}>
                        <ChevronSmallLeftIcon />
                    </IconButton>
                    <IconButton
                        className="tc-side-browser-glance-btn tc-side-browser-glance-btn-secondary"
                        label={state.loading ? "Stop loading" : "Reload (F5)"}
                        onClick={() => goAction(state.loading ? "stop" : "reload")}
                    >
                        {state.loading ? <CloseSvg /> : <ReloadSvg />}
                    </IconButton>
                    <IconButton className="tc-side-browser-glance-btn tc-side-browser-glance-btn-secondary" label="Copy Link" disabled={!state.url} onClick={() => copyCurrentUrl(state.url)}>
                        <CopyIcon height={16} width={16} />
                    </IconButton>
                </div>
            </div>
        </div>
    );
}

interface SidePanelProps {
    state: PanelState;
    floating?: boolean;
    tabId?: number;
    pageId?: number;
}

function SidePanel({ state, floating = false, tabId, pageId = panelId }: SidePanelProps) {
    const rootRef = React.useRef<HTMLElement>(null);
    const bodyRef = React.useRef<HTMLDivElement>(null);
    const shotRef = React.useRef<HTMLImageElement>(null);
    const [width, setWidth] = React.useState(() => clampWidth(settings.store.width, window.innerWidth * 0.7));
    const [available, setAvailable] = React.useState(window.innerWidth);
    const [resizing, setResizing] = React.useState(false);
    const [hidden, setHidden] = React.useState(false);
    const currentWidth = clampWidth(width, available);
    const currentWidthRef = React.useRef(currentWidth);
    currentWidthRef.current = currentWidth;
    const host = displayHost(state.url);
    const isTab = tabId !== undefined;
    const onClose = isTab ? () => closeTab(tabId) : closePanel;
    const onExternal = () => openExternal(pageId, state.url);

    useNativeViewSync({
        bodyRef,
        shotRef,
        id: pageId,
        surface: isTab ? "tab" : "sidebar",
        state,
        borderRadius: 0,
        suspended: resizing,
        onCoveredChange: setHidden
    });

    React.useEffect(() => {
        if (isTab) return;
        const aside = rootRef.current;
        const parent = aside?.parentElement;
        if (!aside || !parent) return;
        const measure = () => {
            if (floating) {
                setAvailable(window.innerWidth);
                return;
            }
            const parentRect = parent.getBoundingClientRect();
            setAvailable(Math.max(0, Math.min(parentRect.width, window.innerWidth - parentRect.left)));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(parent);
        window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", measure);
        };
    }, [floating, isTab]);

    const resizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const handle = event.currentTarget;
        const startX = event.clientX;
        const startWidth = currentWidth;
        handle.setPointerCapture(event.pointerId);
        setResizing(true);
        const move = (e: PointerEvent) => setWidth(clampWidth(startWidth + startX - e.clientX, available));
        const finish = () => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", finish);
            handle.removeEventListener("pointercancel", finish);
            setResizing(false);
            settings.store.width = currentWidthRef.current;
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", finish);
        handle.addEventListener("pointercancel", finish);
    };

    const resizeKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = clampWidth(width + (event.shiftKey ? 64 : 16) * (event.key === "ArrowLeft" ? 1 : -1), available);
        setWidth(next);
        settings.store.width = next;
    };

    return (
        <aside
            ref={rootRef}
            className={classes("tc-side-browser", floating && "tc-side-browser-floating", isTab && "tc-side-browser-tab")}
            data-closing={state.phase === "closing" ? "" : undefined}
            data-resizing={resizing ? "" : undefined}
            style={isTab ? undefined : { width: currentWidth }}
        >
            {!isTab && <div
                className="tc-side-browser-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Side Browser"
                aria-valuenow={currentWidth}
                tabIndex={0}
                onPointerDown={resizeStart}
                onKeyDown={resizeKey}
            />}
            <header className="tc-side-browser-header">
                <IconButton label="Back" disabled={!state.canGoBack} onClick={() => goAction("back", pageId)}>
                    <ChevronSmallLeftIcon />
                </IconButton>
                <IconButton label="Forward" disabled={!state.canGoForward} onClick={() => goAction("forward", pageId)}>
                    <ChevronSmallRightIcon />
                </IconButton>
                <IconButton label={state.loading ? "Stop" : "Reload"} onClick={() => goAction(state.loading ? "stop" : "reload", pageId)}>
                    {state.loading ? <CloseSvg /> : <ReloadSvg />}
                </IconButton>
                <div className="tc-side-browser-title" title={state.url}>
                    <strong>{state.title || host}</strong>
                    <small>
                        {state.url.startsWith("https:") && (
                            <svg role="img" aria-label="HTTPS connection" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                                <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
                                <path d="M5 7V5a3 3 0 0 1 6 0v2M8 10v1.5" />
                            </svg>
                        )}
                        {host}
                    </small>
                </div>
                {!isTab && <IconButton label="Expand to Glance" onClick={() => setViewMode("glance")}>
                    <PopoutGlanceSvg />
                </IconButton>}
                {!isTab && <OpenInChromeTab state={state} />}
                <IconButton label="Copy link" disabled={!state.url} onClick={() => copyCurrentUrl(state.url)}>
                    <CopyIcon height={16} width={16} />
                </IconButton>
                <IconButton label="Open in browser" disabled={!state.url} onClick={onExternal}>
                    <OpenExternalIcon height={16} width={16} />
                </IconButton>
                <IconButton label={isTab ? "Close browser tab" : "Close"} onClick={onClose}>
                    <CloseSvg />
                </IconButton>
                {state.loading && <div className="tc-side-browser-progress" aria-hidden="true" />}
            </header>
            <div ref={bodyRef} className="tc-side-browser-body">
                {hidden && <div className="tc-side-browser-covered" aria-hidden="true" />}
                <img ref={shotRef} className="tc-side-browser-snapshot" alt="" hidden />
                <PageOverlayState
                    state={state}
                    host={host}
                    onReload={() => goAction("reload", pageId)}
                    onExternal={() => { onExternal(); onClose(); }}
                />
            </div>
        </aside>
    );
}

export function BrowserTab({ tabId, page }: { tabId: number; page: WebTabPage; }) {
    return <SidePanel state={{ ...page, phase: "open", viewMode: "sidebar" }} tabId={tabId} pageId={page.pageId} />;
}

const hasActiveWebTab = () => !!getActiveWebTab();

/** Global portal mounted on document.body so Glance works everywhere in Discord (plus sidebar fallback when no chat view is mounted). */
function GlancePortalRoot() {
    const state = React.useSyncExternalStore(subscribe, () => panel);
    const hostCount = React.useSyncExternalStore(subscribe, () => hosts);
    const isWebTab = React.useSyncExternalStore(subscribeTabs, hasActiveWebTab);
    if (state.phase === "closed") return null;
    if (state.viewMode === "glance") return <GlanceOverlay state={state} />;
    if (hostCount === 0 || isWebTab) return <SidePanel state={state} floating />;
    return null;
}

/** Inline flex sibling inside Discord's chat layout for docked Sidebar mode. */
function PanelHost() {
    const state = React.useSyncExternalStore(subscribe, () => panel);
    const isWebTab = React.useSyncExternalStore(subscribeTabs, hasActiveWebTab);
    const marker = React.useRef<HTMLElement>(null);
    const [usable, setUsable] = React.useState(false);

    React.useEffect(() => {
        const parent = marker.current?.parentElement;
        const layout = parent && getComputedStyle(parent);
        if (!parent || !layout || !layout.display.endsWith("flex") || layout.flexDirection !== "row" || parent.ownerDocument !== document) return;
        hosts++;
        setUsable(true);
        notify();
        return () => {
            hosts = Math.max(0, hosts - 1);
            notify();
        };
    }, []);

    return (
        <>
            <i ref={marker} className="tc-side-browser-marker" hidden />
            {usable && !isWebTab && state.phase !== "closed" && state.viewMode === "sidebar" && <SidePanel state={state} />}
        </>
    );
}

function mountPortal() {
    if (portalContainer || !Native) return;
    portalContainer = document.createElement("div");
    portalContainer.className = "tc-side-browser-portal";
    document.body.appendChild(portalContainer);
    portalRoot = createRoot(portalContainer);
    portalRoot.render(
        <ErrorBoundary noop>
            <GlancePortalRoot />
        </ErrorBoundary>
    );
}

function unmountPortal() {
    if (portalRoot) {
        try { portalRoot.unmount(); } catch { /* ignore */ }
        portalRoot = null;
    }
    if (portalContainer) {
        portalContainer.remove();
        portalContainer = null;
    }
}

function start() {
    refreshRules();
    if (Native) {
        let activeWebId = getActiveWebTab()?.web?.pageId;
        unsubscribeTabs = subscribeTabs(() => {
            const nextWebId = getActiveWebTab()?.web?.pageId;
            if (nextWebId && nextWebId !== activeWebId) closePanel();
            activeWebId = nextWebId;
            reconcileWebTabs();
        });
    }
    document.addEventListener("auxclick", onAuxClick, true);
}

function stop() {
    document.removeEventListener("auxclick", onAuxClick, true);
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
    }
    unsubscribeTabs?.();
    unsubscribeTabs = undefined;
    removeWebTabs();
    for (const id of browserTabIds) closeNativeView(id);
    browserTabIds.clear();
    closeNativeView(panelId);
    panelId = 0;
    hosts = 0;
    publish(CLOSED);
    unmountPortal();
}

function openTrusted(url: unknown, event: any, props: any): boolean {
    try {
        if (!wantsPanel(url, event, props) || !openInPanel(url)) return false;
        event?.preventDefault?.();
        return true;
    } catch (error) {
        console.error("[Side Browser] Couldn't handle the link", error);
        return false;
    }
}

function confirmed(open: unknown, url: unknown, event: any, props: any): (() => void) | undefined {
    if (typeof open !== "function" || !wantsPanel(url, event, props)) return undefined;
    return () => {
        try { if (openInPanel(url)) return; }
        catch (error) { console.error("[Side Browser] Couldn't handle the link", error); }
        (open as () => void)();
    };
}

export const sideBrowser = { start, stop, openTrusted, confirmed };
export function PanelProvider() { return Native ? <PanelHost key="tc-side-browser" /> : null; }
