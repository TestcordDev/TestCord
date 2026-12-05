/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { ChevronSmallLeftIcon, ChevronSmallRightIcon, CopyIcon, OpenExternalIcon } from "@components/Icons";
import { copyToClipboard } from "@utils/clipboard";
import { PluginNative } from "@utils/types";
import { filters, find } from "@webpack";
import { createRoot, React, showToast, Toasts } from "@webpack/common";

import { clampWidth, classifyUrl, discordLinkTarget, displayHost, type Gesture, type Mode, MODES, opensInPanel, type PanelBounds, parseSiteRules, type Rect, samplePoints, type SiteRules, VIEW_MODES, type ViewMode } from "./links";
import type { Action, PageState } from "./native";
import { settings } from "./settings";

type NativeApi = PluginNative<typeof import("./native")>;
const Native = IS_DISCORD_DESKTOP && typeof VencordNative !== "undefined"
    ? ((VencordNative.pluginHelpers["Side Browser"] ?? (VencordNative.pluginHelpers as Record<string, unknown>).SideBrowser) as NativeApi | undefined) ?? null
    : null;

type Phase = "closed" | "open" | "closing";
type PanelState = PageState & { phase: Phase; viewMode: ViewMode; };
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
    errorDescription: "",
    snapshot: null,
    handoffs: [],
    closeRequested: false
};

const GLANCE_RADIUS = 14;

let mode: Mode = "all";
let rules: SiteRules = { open: [], never: [] };
let panel: PanelState = CLOSED;
let panelId = 0;
let hosts = 0;
let activeMountToken = 0;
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
    const configured = settings.store.defaultView as ViewMode;
    return VIEW_MODES.includes(configured) ? configured : "glance";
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
function ensurePanelId() {
    if (!panelId) panelId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
    return panelId;
}
function openInPanel(rawUrl: unknown, forcedView?: ViewMode): boolean {
    const link = classifyUrl(rawUrl);
    if (!Native || link.kind !== "web") return false;
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
    }
    const id = ensurePanelId();
    const previous = panel;
    const isReusingOpen = previous.phase === "open";
    const nextViewMode: ViewMode = forcedView ?? (isReusingOpen ? previous.viewMode : defaultViewMode());
    const sameUrl = previous.url === link.href;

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
        errorDescription: "",
        snapshot: null,
        handoffs: [],
        closeRequested: false
    });

    void Native.open(id, link.href!, !!settings.store.privateMode).then(ok => {
        if (!ok) {
            publish(CLOSED);
            showToast("Side Browser couldn't attach to this Discord window.", Toasts.Type.FAILURE);
        }
    }).catch(error => {
        console.error("[Side Browser] Couldn't open page", error);
        publish(CLOSED);
        showToast("Side Browser couldn't open that page.", Toasts.Type.FAILURE);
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
    if (Native) {
        void Native.sync(closingId, { x: 0, y: 0, width: 0, height: 0, viewportWidth: window.innerWidth }, false, 0, false).catch(() => { });
    }
    closeTimer = setTimeout(() => {
        closeTimer = undefined;
        if (panel.phase !== "closing") return;
        if (Native) void Native.close(closingId).catch(error => console.error("[Side Browser] Couldn't close page", error));
        panelId = 0;
        publish(CLOSED);
    }, 150);
}
function openExternalAndClose() {
    const { url } = panel;
    if (Native && url && panelId) {
        void Native.openExternal(panelId, url);
    }
    closePanel();
}
function openExternalOnly() {
    const { url } = panel;
    if (Native && url && panelId) {
        void Native.openExternal(panelId, url);
    }
}
function goAction(action: Action) {
    if (Native && panelId) void Native.go(panelId, action);
}
function copyCurrentUrl() {
    if (!panel.url) return;
    void copyToClipboard(panel.url).then(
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
function handleHandoffs(handoffs: PageState["handoffs"]) {
    if (!Native) return;
    for (const handoff of handoffs) {
        if (handoff.type === "download") {
            showToast("Download opened in your browser.", Toasts.Type.MESSAGE);
            continue;
        }
        const link = classifyUrl(handoff.url);
        if (link.kind !== "discord") continue;
        if (discordLinkTarget(link.href!) === "browser") {
            void Native.openDiscordAuth(panelId, link.href!);
            continue;
        }
        try {
            discordLinks ??= find(discordLinkFilter) as typeof discordLinks;
            const confirm = discordLinks?.(link.href!, { analyticsLocations: [] });
            if (confirm) {
                confirm();
                if (panel.viewMode === "glance") closePanel();
            } else {
                void Native.openExternal(panelId, link.href!);
            }
        } catch (error) {
            console.error("[Side Browser] Discord couldn't handle the page link", error);
            void Native.openExternal(panelId, link.href!);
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
    borderRadius: number;
    escapeCloses: boolean;
    suspended?: boolean;
    onCoveredChange?: (covered: boolean) => void;
}

function useNativeViewSync({ bodyRef, shotRef, borderRadius, escapeCloses, suspended = false, onCoveredChange }: SyncOptions) {
    const onCoveredRef = React.useRef(onCoveredChange);
    onCoveredRef.current = onCoveredChange;

    React.useEffect(() => {
        const element = bodyRef.current;
        const image = shotRef.current;
        if (!Native || !element || !image) return;

        const myToken = ++activeMountToken;
        let disposed = false;
        let frame = 0;
        let inFlight = false;
        let pending = false;

        const doSync = () => {
            if (disposed || !element.isConnected || panel.phase === "closed" || !panelId) return;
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
            onCoveredRef.current?.(covered);
            const wantsVisible = screenVisible && !covered && !suspended && panel.phase === "open";

            inFlight = true;
            pending = false;
            const syncId = panelId;

            void Native.sync(syncId, bounds, wantsVisible, borderRadius, escapeCloses).then(result => {
                if (!result || disposed || activeMountToken !== myToken) return;
                if (result.closeRequested && escapeCloses) {
                    closePanel();
                    return;
                }
                const prev = panel;
                const changed = prev.url !== result.url
                    || prev.title !== result.title
                    || prev.canGoBack !== result.canGoBack
                    || prev.canGoForward !== result.canGoForward
                    || prev.loading !== result.loading
                    || prev.ready !== result.ready
                    || prev.failed !== result.failed
                    || prev.errorDescription !== result.errorDescription;
                if (changed) {
                    publish({ ...prev, ...result, phase: prev.phase, viewMode: prev.viewMode });
                }
                if (result.handoffs.length) handleHandoffs(result.handoffs);
                if (result.snapshot) {
                    image.src = result.snapshot;
                    void image.decode().then(
                        () => { if (!disposed) image.hidden = wantsVisible; },
                        () => { image.hidden = true; }
                    );
                } else if (wantsVisible && result.ready && !result.failed) {
                    image.hidden = true;
                    image.removeAttribute("src");
                }
            }).catch(error => {
                if (!disposed) console.error("[Side Browser] Couldn't sync view", error);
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
            queueMicrotask(() => {
                if (activeMountToken === myToken && panelId) {
                    void Native.sync(panelId, { x: 0, y: 0, width: 0, height: 0, viewportWidth: window.innerWidth }, false, 0, false).catch(() => { });
                }
            });
        };
    }, [bodyRef, shotRef, borderRadius, escapeCloses, suspended]);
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

function PageOverlayState({ state, host }: { state: PanelState; host: string; }) {
    if (state.ready && !state.failed) return null;
    return (
        <div className="tc-side-browser-message">
            {state.failed ? (
                <>
                    <p className="tc-side-browser-message-title">This page couldn&apos;t be loaded.</p>
                    {host && <span className="tc-side-browser-message-sub">{host}{state.errorDescription ? ` • ${state.errorDescription}` : ""}</span>}
                    <div className="tc-side-browser-message-actions">
                        <button type="button" className="tc-side-browser-action-btn tc-side-browser-action-primary" onClick={() => openInPanel(state.url, state.viewMode)}>Reload</button>
                        <button type="button" className="tc-side-browser-action-btn" onClick={openExternalAndClose}>Open in Browser</button>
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

function GlanceOverlay({ state }: { state: PanelState; }) {
    const bodyRef = React.useRef<HTMLDivElement>(null);
    const shotRef = React.useRef<HTMLImageElement>(null);
    const [hidden, setHidden] = React.useState(false);
    const host = displayHost(state.url);

    useNativeViewSync({
        bodyRef,
        shotRef,
        borderRadius: GLANCE_RADIUS,
        escapeCloses: true,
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
                        <PageOverlayState state={state} host={host} />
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
                    <IconButton className="tc-side-browser-glance-btn tc-side-browser-glance-btn-secondary" label="Copy Link" disabled={!state.url} onClick={copyCurrentUrl}>
                        <CopyIcon height={16} width={16} />
                    </IconButton>
                </div>
            </div>
        </div>
    );
}

function SidePanel({ state, floating = false }: { state: PanelState; floating?: boolean; }) {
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

    useNativeViewSync({
        bodyRef,
        shotRef,
        borderRadius: 0,
        escapeCloses: false,
        suspended: resizing,
        onCoveredChange: setHidden
    });

    React.useEffect(() => {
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
    }, [floating]);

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
            className={floating ? "tc-side-browser tc-side-browser-floating" : "tc-side-browser"}
            data-closing={state.phase === "closing" ? "" : undefined}
            data-resizing={resizing ? "" : undefined}
            style={{ width: currentWidth }}
        >
            <div
                className="tc-side-browser-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Side Browser"
                aria-valuenow={currentWidth}
                tabIndex={0}
                onPointerDown={resizeStart}
                onKeyDown={resizeKey}
            />
            <header className="tc-side-browser-header">
                <IconButton label="Back" disabled={!state.canGoBack} onClick={() => goAction("back")}>
                    <ChevronSmallLeftIcon />
                </IconButton>
                <IconButton label="Forward" disabled={!state.canGoForward} onClick={() => goAction("forward")}>
                    <ChevronSmallRightIcon />
                </IconButton>
                <IconButton label={state.loading ? "Stop" : "Reload"} onClick={() => goAction(state.loading ? "stop" : "reload")}>
                    {state.loading ? <CloseSvg /> : <ReloadSvg />}
                </IconButton>
                <div className="tc-side-browser-title" title={state.url}>
                    <strong>{state.title || host}</strong>
                    <small>{state.url.startsWith("https:") && <span aria-label="Secure connection">🔒 </span>}{host}</small>
                </div>
                <IconButton label="Expand to Glance" onClick={() => setViewMode("glance")}>
                    <PopoutGlanceSvg />
                </IconButton>
                <IconButton label="Copy link" disabled={!state.url} onClick={copyCurrentUrl}>
                    <CopyIcon height={16} width={16} />
                </IconButton>
                <IconButton label="Open in browser" disabled={!state.url} onClick={openExternalOnly}>
                    <OpenExternalIcon height={16} width={16} />
                </IconButton>
                <IconButton label="Close" onClick={closePanel}>
                    <CloseSvg />
                </IconButton>
                {state.loading && <div className="tc-side-browser-progress" aria-hidden="true" />}
            </header>
            <div ref={bodyRef} className="tc-side-browser-body">
                {hidden && <div className="tc-side-browser-covered" aria-hidden="true" />}
                <img ref={shotRef} className="tc-side-browser-snapshot" alt="" hidden />
                <PageOverlayState state={state} host={host} />
            </div>
        </aside>
    );
}

/** Global portal mounted on document.body so Glance works everywhere in Discord (plus sidebar fallback when no chat view is mounted). */
function GlancePortalRoot() {
    const state = React.useSyncExternalStore(subscribe, () => panel);
    if (state.phase === "closed") return null;
    if (state.viewMode === "glance") return <GlanceOverlay state={state} />;
    if (hosts === 0) return <SidePanel state={state} floating />;
    return null;
}

/** Inline flex sibling inside Discord's chat layout for docked Sidebar mode. */
function PanelHost() {
    const state = React.useSyncExternalStore(subscribe, () => panel);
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
            {usable && state.phase !== "closed" && state.viewMode === "sidebar" && <SidePanel state={state} />}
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
    mountPortal();
    document.addEventListener("auxclick", onAuxClick, true);
}

function stop() {
    document.removeEventListener("auxclick", onAuxClick, true);
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
    }
    if (Native && panelId) void Native.close(panelId).catch(() => { });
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
