/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * Adapted from Evi's Side Browser (BleedDev/evi), 2026.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { copyToClipboard } from "@utils/clipboard";
import { ChevronSmallLeftIcon, ChevronSmallRightIcon, CopyIcon, OpenExternalIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { filters, find } from "@webpack";
import { React, showToast, Toasts } from "@webpack/common";

import { clampWidth, classifyUrl, DEFAULT_WIDTH, discordLinkTarget, displayHost, MODES, opensInPanel, parseSiteRules, intersects, samplePoints, sameRect } from "./links";
import type { Gesture, Mode, PanelBounds, Rect, SiteRules } from "./links";
import type { Action, PageState } from "./native";
import { SettingsPanel } from "./SettingsPanel";
import style from "./style.css?managed";

type NativeApi = PluginNative<typeof import("./native")>;
const Native = IS_DISCORD_DESKTOP && typeof VencordNative !== "undefined"
    ? VencordNative.pluginHelpers["Side Browser"] as NativeApi
    : null;

const settings = definePluginSettings({
    mode: {
        type: OptionType.SELECT,
        description: "Choose which links you open in chat are shown beside the conversation. Ctrl/⌘-click or middle-click switches the normal action. Discord invite, channel, message and application links always stay in Discord.",
        options: [
            { label: "Every link", value: "all", default: true },
            { label: "Only Ctrl/⌘-click or middle-click", value: "modifier" },
            { label: "Only sites in the list below", value: "sites" },
        ]
    },
    sites: {
        type: OptionType.STRING,
        description: "One hostname per line or comma-separated. In sites-only mode, these open in the panel. Prefix a host with ! to always use your browser; # begins a comment.",
        default: "",
        multiline: true,
        placeholder: "youtube.com\n!github.com",
        isValid(value: string) { return value.length <= 4000 ? true : "Enter a shorter site list."; }
    },
    width: {
        type: OptionType.NUMBER,
        description: "Remembered panel width in pixels.",
        default: DEFAULT_WIDTH,
        hidden: true
    }
});

type Phase = "closed" | "open" | "closing";
type PanelState = PageState & { phase: Phase; };
const CLOSED: PanelState = {
    phase: "closed", url: "", title: "", canGoBack: false, canGoForward: false,
    loading: false, loaded: false, failed: false, snapshot: null, handoffs: []
};
let mode: Mode = "all";
let rules: SiteRules = { open: [], never: [] };
let panel = CLOSED;
let panelId = 0;
let hosts = 0;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
const middleClicks = new WeakSet<Event>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
function publish(next: PanelState) {
    panel = next;
    for (const listener of [...listeners]) listener();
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
    if (!Native || !hosts || typeof url !== "string" || typeof props?.onConfirm === "function") return false;
    refreshRules();
    return opensInPanel(url, { mode, rules, gesture: gesture(event) });
}
function openInPanel(rawUrl: unknown): boolean {
    const link = classifyUrl(rawUrl);
    if (!Native || !hosts || link.kind !== "web") return false;
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = undefined;
    const previous = panel;
    publish({
        ...previous,
        phase: "open",
        url: link.href!,
        title: previous.url === link.href ? previous.title : "",
        canGoBack: previous.url === link.href && previous.canGoBack,
        canGoForward: previous.url === link.href && previous.canGoForward,
        loading: true,
        loaded: previous.url === link.href && previous.loaded,
        failed: false,
        snapshot: null,
        handoffs: []
    });
    void Native.open(panelId, link.href!).then(ok => {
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
function closePanel() {
    if (panel.phase !== "open") return;
    publish({ ...panel, phase: "closing" });
    closeTimer = setTimeout(() => {
        closeTimer = undefined;
        if (panel.phase !== "closing") return;
        if (Native) void Native.close(panelId).catch(error => console.error("[Side Browser] Couldn't close page", error));
        publish(CLOSED);
    }, 200);
}

const discordLinkFilter = filters.byCode("skipExtensionCheck", "APP_DIRECTORY_PROFILE");
let discordLinks: ((url: string, options?: object) => (() => void) | undefined) | undefined;
function handleHandoffs(handoffs: PageState["handoffs"]) {
    if (!Native) return;
    for (const handoff of handoffs) {
        if (handoff.type === "download") {
            showToast("Downloads open in your browser.", Toasts.Type.MESSAGE);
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
            if (confirm) confirm();
            else void Native.openExternal(panelId, link.href!);
        } catch (error) {
            console.error("[Side Browser] Discord couldn't handle the page link", error);
            void Native.openExternal(panelId, link.href!);
        }
    }
}
function onAuxClick(event: MouseEvent) {
    if (event.button !== 1 || !hosts || !Native) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.target !== "_blank" || anchor.closest(".tc-side-browser")) return;
    refreshRules();
    if (!opensInPanel(anchor.href, { mode, rules, gesture: "middle" })) return;
    event.preventDefault();
    event.stopPropagation();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, view: window, button: 0 });
    middleClicks.add(click);
    anchor.dispatchEvent(click);
}
function layerOver(element: Element, rect: Rect, depth = 2): boolean {
    if ((element as HTMLElement).checkVisibility?.({ visibilityProperty: true }) === false) return false;
    const box = element.getBoundingClientRect();
    const frame = box.width * box.height >= 0.9 * window.innerWidth * window.innerHeight;
    if (!frame && box.width > 0 && box.height > 0 && intersects(box, rect)) return true;
    if (depth > 1) for (const child of element.children) if (layerOver(child, rect, depth - 1)) return true;
    return false;
}
function coverOf(body: HTMLElement, rect: Rect): Element | null {
    for (const [x, y] of samplePoints(rect, 5, 7, 8)) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !body.contains(hit)) return hit;
    }
    for (const container of document.querySelectorAll('[class^="layerContainer_"], [class*=" layerContainer_"]'))
        for (const layer of container.children) if (layerOver(layer, rect)) return layer;
    for (const element of document.body.children)
        if (element.hasAttribute("data-closing") && [...element.children].some(layer => layerOver(layer, rect))) return element;
    return null;
}
function IconButton({ label, disabled, onClick, children }: React.PropsWithChildren<{ label: string; disabled?: boolean; onClick(): void; }>) {
    return <button type="button" className="tc-side-browser-button" aria-label={label} title={label} disabled={disabled} onClick={onClick}>{children}</button>;
}
function SidePanel() {
    const state = React.useSyncExternalStore(subscribe, () => panel);
    const root = React.useRef<HTMLElement>(null);
    const body = React.useRef<HTMLDivElement>(null);
    const shot = React.useRef<HTMLImageElement>(null);
    const [width, setWidth] = React.useState(() => clampWidth(settings.store.width, window.innerWidth * 0.7));
    const [available, setAvailable] = React.useState(window.innerWidth);
    const [resizing, setResizing] = React.useState(false);
    const [hidden, setHidden] = React.useState(false);
    const currentWidth = clampWidth(width, available);
    const currentWidthRef = React.useRef(currentWidth);
    currentWidthRef.current = currentWidth;
    const host = displayHost(state.url);

    React.useEffect(() => {
        const aside = root.current;
        const element = body.current;
        const image = shot.current;
        if (!Native || !aside || !element || !image) return;
        let disposed = false;
        let lastBounds: PanelBounds | null = null;
        let frame = 0;
        let lastCover: Element | null = null;
        let coveredSince = 0;
        let coverLogged = false;
        let inFlight: Promise<void> | undefined;
        let pending = false;
        const sync = async () => {
            if (disposed || !element.isConnected || panel.phase === "closed") return;
            const rect = element.getBoundingClientRect();
            const bounds: PanelBounds = { x: rect.left, y: rect.top, width: rect.width, height: rect.height, viewportWidth: window.innerWidth };
            const screenVisible = document.visibilityState === "visible" && bounds.width > 0 && bounds.height > 0;
            const cover = screenVisible ? coverOf(element, bounds) : document.body;
            setHidden(!!cover);
            if (cover !== lastCover) { lastCover = cover; coveredSince = performance.now(); coverLogged = false; }
            else if (cover && !coverLogged && performance.now() - coveredSince > 15000) {
                coverLogged = true;
                console.info("[Side Browser] The page remains hidden behind a Discord overlay.");
            }
            const visible = screenVisible && !cover && !resizing && panel.phase === "open";
            if (inFlight) { pending = true; return; }
            if (sameRect(bounds, lastBounds) && bounds.viewportWidth === lastBounds?.viewportWidth && !pending) return;
            lastBounds = bounds;
            pending = false;
            inFlight = Native.sync(panelId, bounds, visible).then(result => {
                if (!result || disposed) return;
                publish({ ...panel, ...result, phase: panel.phase });
                if (result.handoffs.length) handleHandoffs(result.handoffs);
                if (result.snapshot) {
                    image.src = result.snapshot;
                    void image.decode().then(() => { if (!disposed) image.hidden = visible; }, () => { image.hidden = true; });
                } else if (visible) { image.hidden = true; image.removeAttribute("src"); }
            }).catch(error => {
                if (!disposed) console.error("[Side Browser] Couldn't sync view", error);
            }).finally(() => {
                inFlight = undefined;
                if (pending) schedule();
            });
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; void sync(); });
        };
        const observed = new WeakSet<Element>();
        const observer = new MutationObserver(() => { observeTargets(); schedule(); });
        const observeTargets = () => {
            for (const target of [document.body, ...document.querySelectorAll('[class^="layerContainer_"], [class*=" layerContainer_"], [class^="layers_"], [class*=" layers_"]')]) {
                if (observed.has(target)) continue;
                observed.add(target);
                observer.observe(target, { childList: true });
            }
        };
        observeTargets();
        const resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(element);
        resizeObserver.observe(aside);
        window.addEventListener("resize", schedule);
        document.addEventListener("visibilitychange", schedule);
        const timer = setInterval(() => { observeTargets(); schedule(); }, 250);
        schedule();
        return () => {
            disposed = true;
            cancelAnimationFrame(frame);
            clearInterval(timer);
            observer.disconnect(); resizeObserver.disconnect();
            window.removeEventListener("resize", schedule);
            document.removeEventListener("visibilitychange", schedule);
            void Native.sync(panelId, { x: 0, y: 0, width: 0, height: 0, viewportWidth: window.innerWidth }, false);
        };
    }, [resizing]);

    React.useEffect(() => {
        const aside = root.current;
        const parent = aside?.parentElement;
        if (!aside || !parent) return;
        const chat = parent.querySelector<HTMLElement>(":scope > [class^=\"chat_\"], :scope > [class*=\" chat_\"]");
        const measure = () => {
            const room = chat ? chat.getBoundingClientRect().width + aside.getBoundingClientRect().width : parent.clientWidth;
            setAvailable(Math.max(0, Math.min(room, window.innerWidth - parent.getBoundingClientRect().left)));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(parent);
        if (chat) observer.observe(chat);
        window.addEventListener("resize", measure);
        return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
    }, []);

    const resizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const handle = event.currentTarget;
        const startX = event.clientX, startWidth = currentWidth;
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
    const copy = () => { void copyToClipboard(state.url).then(() => showToast("Link copied.", Toasts.Type.SUCCESS), () => showToast("Couldn't copy the link.", Toasts.Type.FAILURE)); };
    const go = (action: Action) => { if (Native) void Native.go(panelId, action); };

    return <aside ref={root} className="tc-side-browser" data-closing={state.phase === "closing" ? "" : undefined} data-resizing={resizing ? "" : undefined}
        style={{ width: currentWidth, "--tc-side-browser-width": `${currentWidth}px` } as React.CSSProperties}>
        <div className="tc-side-browser-resize" role="separator" aria-orientation="vertical" aria-label="Resize Side Browser" aria-valuenow={currentWidth} tabIndex={0} onPointerDown={resizeStart} onKeyDown={resizeKey} />
        <header className="tc-side-browser-header">
            <IconButton label="Back" disabled={!state.canGoBack} onClick={() => go("back")}><ChevronSmallLeftIcon /></IconButton>
            <IconButton label="Forward" disabled={!state.canGoForward} onClick={() => go("forward")}><ChevronSmallRightIcon /></IconButton>
            {state.loading ? <IconButton label="Stop" onClick={() => go("stop")}>×</IconButton> : <IconButton label="Reload" onClick={() => go("reload")}>↻</IconButton>}
            <div className="tc-side-browser-title" title={state.url}><strong>{state.title || host}</strong><small>{state.url.startsWith("https:") && <span aria-label="Secure connection">🔒 </span>}{host}</small></div>
            <IconButton label="Copy link" disabled={!state.url} onClick={copy}><CopyIcon height={18} width={18} /></IconButton>
            <IconButton label="Open in browser" disabled={!state.url} onClick={() => { if (Native) void Native.openExternal(panelId, state.url); }}><OpenExternalIcon height={18} width={18} /></IconButton>
            <IconButton label="Close" onClick={closePanel}>×</IconButton>
            {state.loading && <div className="tc-side-browser-progress" aria-hidden="true" />}
        </header>
        <div ref={body} className="tc-side-browser-body">
            {hidden && <div className="tc-side-browser-covered" aria-hidden="true" />}
            <img ref={shot} className="tc-side-browser-snapshot" alt="" hidden />
            {(!state.loaded || state.failed) && <div className="tc-side-browser-message">
                <p>{state.failed ? "This page couldn't be opened." : "Loading…"}</p>
                {state.failed && <button type="button" onClick={() => openInPanel(state.url)}>Reload</button>}
            </div>}
        </div>
    </aside>;
}

function PanelHost() {
    const marker = React.useRef<HTMLElement>(null);
    const [usable, setUsable] = React.useState(false);
    React.useEffect(() => {
        const parent = marker.current?.parentElement;
        const layout = parent && getComputedStyle(parent);
        if (!parent || !layout || !layout.display.endsWith("flex") || layout.flexDirection !== "row" || parent.ownerDocument !== document) return;
        hosts++;
        setUsable(true);
        return () => { hosts--; };
    }, []);
    return <><i ref={marker} className="tc-side-browser-marker" hidden />{usable && panel.phase !== "closed" && <SidePanel />}</>;
}

function start() {
    panelId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
    refreshRules();
    document.addEventListener("auxclick", onAuxClick, true);
}
function stop() {
    document.removeEventListener("auxclick", onAuxClick, true);
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = undefined;
    if (Native) void Native.close(panelId);
    panelId = 0;
    hosts = 0;
    publish(CLOSED);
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
