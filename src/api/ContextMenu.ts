/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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

import { Logger } from "@utils/Logger";
import { Menu, React } from "@webpack/common";
import type { ReactElement } from "react";

/**
 * @param children The rendered context menu elements
 * @param args Any arguments passed into making the context menu, like the guild, channel, user or message for example
 */
export type NavContextMenuPatchCallback = (children: Array<ReactElement<any> | null>, ...args: Array<any>) => void;
/**
 * @param navId The navId of the context menu being patched
 * @param children The rendered context menu elements
 * @param args Any arguments passed into making the context menu, like the guild, channel, user or message for example
 */
export type GlobalContextMenuPatchCallback = (navId: string, children: Array<ReactElement<any> | null>, ...args: Array<any>) => void;

const ContextMenuLogger = new Logger("ContextMenu");

export const navPatches = new Map<string, Set<NavContextMenuPatchCallback>>();
export const globalPatches = new Set<GlobalContextMenuPatchCallback>();

/** Callbacks of currently mounted menus, used by {@link refreshContextMenus}. */
const openMenuListeners = new Set<() => void>();

/**
 * Re-run the patches of every open context menu. Needed when a patch rendered live data:
 * Discord re-renders a menu only for its own state changes, and React skips children whose
 * element reference is unchanged, so such a row would keep showing a stale value.
 */
export function refreshContextMenus() {
    for (const listener of [...openMenuListeners]) {
        try {
            listener();
        } catch (err) {
            ContextMenuLogger.error("Refresh listener errored,", err);
        }
    }
}

/** Log individual patches slower than this (ms). Only when IS_DEV. */
const SLOW_PATCH_MS = 2;
/** Log total patch pass slower than this (ms). Only when IS_DEV. */
const SLOW_TOTAL_MS = 8;

let combinedMessagePatchesCache: Set<NavContextMenuPatchCallback> | null = null;
let combinedMessagePatchesDirty = true;

function invalidateCombinedMessagePatches(id: string) {
    if (id === "message" || id === "message-actions") {
        combinedMessagePatchesDirty = true;
        combinedMessagePatchesCache = null;
    }
}

/**
 * Add a context menu patch
 * @param navId The navId(s) for the context menu(s) to patch
 * @param patch The patch to be applied
 */
export function addContextMenuPatch(navId: string | Array<string>, patch: NavContextMenuPatchCallback) {
    if (!Array.isArray(navId)) navId = [navId];
    for (const id of navId) {
        let contextMenuPatches = navPatches.get(id);
        if (!contextMenuPatches) {
            contextMenuPatches = new Set();
            navPatches.set(id, contextMenuPatches);
        }

        contextMenuPatches.add(patch);
        invalidateCombinedMessagePatches(id);
    }
}

/**
 * Add a global context menu patch that fires the patch for all context menus
 * @param patch The patch to be applied
 */
export function addGlobalContextMenuPatch(patch: GlobalContextMenuPatchCallback) {
    globalPatches.add(patch);
}

/**
 * Remove a context menu patch
 * @param navId The navId(s) for the context menu(s) to remove the patch
 * @param patch The patch to be removed
 * @returns Whether the patch was successfully removed from the context menu(s)
 */
export function removeContextMenuPatch<T extends string | Array<string>>(navId: T, patch: NavContextMenuPatchCallback): T extends string ? boolean : Array<boolean> {
    const navIds: string[] = Array.isArray(navId) ? navId : [navId];

    const results = navIds.map(id => {
        const deleted = navPatches.get(id)?.delete(patch) ?? false;
        if (deleted) invalidateCombinedMessagePatches(id);
        return deleted;
    });

    return (Array.isArray(navId) ? results : results[0]) as T extends string ? boolean : Array<boolean>;
}

/**
 * Remove a global context menu patch
 * @param patch The patch to be removed
 * @returns Whether the patch was successfully removed
 */
export function removeGlobalContextMenuPatch(patch: GlobalContextMenuPatchCallback): boolean {
    return globalPatches.delete(patch);
}

let findCacheChildren: Array<ReactElement<any> | null> | null = null;
const sharedFindCache = new Map<string, Array<ReactElement<any> | null | undefined> | null>();
let findCacheActive = false;

/**
 * A helper function for finding the children array of a group nested inside a context menu based on the id(s) of its children
 * @param id The id of the child. If an array is specified, all ids will be tried
 * @param children The context menu children
 * @param matchSubstring Whether to check if the id is a substring of the child id
 */
export function findGroupChildrenByChildId(id: string | string[], children: Array<ReactElement<any> | null | undefined>, matchSubstring = false): Array<ReactElement<any> | null | undefined> | null {
    if (findCacheActive && children === findCacheChildren) {
        const key = `${matchSubstring ? "substring" : "exact"}\0${Array.isArray(id) ? id.join("\0") : id}`;
        if (sharedFindCache.has(key)) {
            return sharedFindCache.get(key) ?? null;
        }
        const result = findGroupChildrenByChildIdImpl(id, children, matchSubstring);
        sharedFindCache.set(key, result);
        return result;
    }
    return findGroupChildrenByChildIdImpl(id, children, matchSubstring);
}

function findGroupChildrenByChildIdImpl(id: string | string[], children: Array<ReactElement<any> | null | undefined>, matchSubstring = false): Array<ReactElement<any> | null | undefined> | null {
    for (const child of children) {
        if (child == null) continue;

        if (Array.isArray(child)) {
            const found = findGroupChildrenByChildIdImpl(id, child, matchSubstring);
            if (found !== null) return found;
        }

        if (
            (Array.isArray(id) && id.some(id => matchSubstring ? child.props?.id?.includes(id) : child.props?.id === id))
            || (matchSubstring ? child.props?.id?.includes(id) : child.props?.id === id)
        ) return children;

        let nextChildren = child.props?.children;
        if (nextChildren) {
            if (!Array.isArray(nextChildren)) {
                nextChildren = [nextChildren];
                child.props.children = nextChildren;
            }

            const found = findGroupChildrenByChildIdImpl(id, nextChildren, matchSubstring);
            if (found !== null) return found;
        }
    }

    return null;
}

interface ContextMenuProps {
    contextMenuAPIArguments?: Array<any>;
    navId: string;
    children: Array<ReactElement<any> | null>;
    "aria-label": string;
    onSelect: (() => void) | undefined;
    onClose: (callback: (...args: Array<any>) => any) => void;
}

function getPatchesForNavId(navId: string): Set<NavContextMenuPatchCallback> | undefined {
    if (navId === "message-actions" || navId === "message") {
        const messagePatches = navPatches.get("message");
        const messageActionPatches = navPatches.get("message-actions");
        if (messagePatches && messageActionPatches) {
            if (combinedMessagePatchesDirty || !combinedMessagePatchesCache) {
                const combined = new Set(messagePatches);
                for (const p of messageActionPatches) combined.add(p);
                combinedMessagePatchesCache = combined;
                combinedMessagePatchesDirty = false;
            }
            return combinedMessagePatchesCache;
        }
        return messagePatches ?? messageActionPatches;
    }
    return navPatches.get(navId);
}

function applyAllPatches(
    navId: string,
    sourceChildren: ContextMenuProps["children"],
    args: Array<unknown>,
    contextMenuPatches = getPatchesForNavId(navId)
): Array<ReactElement<any> | null> {
    const hasPatches = (contextMenuPatches?.size ?? 0) > 0 || globalPatches.size > 0;

    let children = hasPatches
        ? cloneMenuChildren(sourceChildren)
        : sourceChildren;

    if (!Array.isArray(children)) children = [children];

    if (!hasPatches) return children;

    const timed = typeof IS_DEV !== "undefined" && IS_DEV;
    const totalStart = timed ? performance.now() : 0;
    const slowPatches: string[] | null = timed ? [] : null;

    findCacheChildren = children;
    findCacheActive = true;
    const safeArgs = args && args.length > 0 && args[0] !== undefined ? args : [{}];
    try {
        if (contextMenuPatches?.size) {
            let i = 0;
            for (const patch of contextMenuPatches) {
                const t0 = timed ? performance.now() : 0;
                try {
                    patch(children, ...safeArgs);
                } catch (err) {
                    ContextMenuLogger.error(`Patch for ${navId} errored,`, err);
                }
                if (timed) {
                    const dt = performance.now() - t0;
                    if (dt >= SLOW_PATCH_MS) slowPatches!.push(`nav#${i}=${dt.toFixed(1)}ms`);
                }
                i++;
            }
        }

        if (globalPatches.size) {
            let i = 0;
            for (const patch of globalPatches) {
                const t0 = timed ? performance.now() : 0;
                try {
                    patch(navId, children, ...safeArgs);
                } catch (err) {
                    ContextMenuLogger.error("Global patch errored,", err);
                }
                if (timed) {
                    const dt = performance.now() - t0;
                    if (dt >= SLOW_PATCH_MS) slowPatches!.push(`global#${i}=${dt.toFixed(1)}ms`);
                }
                i++;
            }
        }
    } finally {
        findCacheActive = false;
        findCacheChildren = null;
        if (sharedFindCache.size > 0) sharedFindCache.clear();
    }

    if (timed) {
        const total = performance.now() - totalStart;
        if (total >= SLOW_TOTAL_MS || slowPatches!.length) {
            ContextMenuLogger.debug(
                `Patched ${navId} in ${total.toFixed(1)}ms` +
                (slowPatches!.length ? ` [${slowPatches!.join(", ")}]` : "") +
                ` (nav=${contextMenuPatches?.size ?? 0}, global=${globalPatches.size})`
            );
        }
    }

    return children;
}

export function _usePatchContextMenu(props: ContextMenuProps) {
    const [, forceRender] = React.useReducer((n: number) => n + 1, 0);

    props.contextMenuAPIArguments ??= [];
    const args = props.contextMenuAPIArguments;

    const contextMenuPatches = getPatchesForNavId(props.navId);
    const hasPatches = (contextMenuPatches?.size ?? 0) > 0 || globalPatches.size > 0;

    React.useEffect(() => {
        if (!hasPatches) return;

        openMenuListeners.add(forceRender);
        return () => { openMenuListeners.delete(forceRender); };
    }, [hasPatches]);

    if (!Menu.MenuItem || !hasPatches) return props; // Prevent crashes if menu items failed to resolve, or skip copy when unpatched

    const children = applyAllPatches(props.navId, props.children, args, contextMenuPatches);
    return { ...props, children };
}

function cloneMenuChildren(obj: ReactElement<any> | Array<ReactElement<any> | null> | null) {
    if (Array.isArray(obj)) {
        return obj.map(cloneMenuChildren);
    }

    if (React.isValidElement(obj)) {
        obj = React.cloneElement(obj);

        if (
            obj?.props?.children &&
            (obj.type !== Menu.MenuControlItem || obj.type === Menu.MenuControlItem && obj.props.control != null)
        ) {
            obj.props.children = cloneMenuChildren(obj.props.children);
        }
    }

    return obj;
}

const noop = () => { };
let cachedBodyOverflowHidden: boolean | null = null;
let cachedNoRootScrollbar: boolean | null = null;
let cachedIsIOS: boolean | null = null;
let resizeListenerAttached = false;

interface LiveRegionCacheEntry {
    nodes: Element[];
    ts: number;
    refreshing: boolean;
}
const LIVE_REGION_SELECTOR = '[aria-live],[role="status"],output';
const LIVE_REGION_TTL_MS = 5000;
const liveRegionCache = new WeakMap<Element, LiveRegionCacheEntry>();

function scheduleIdle(cb: () => void) {
    if (typeof requestIdleCallback === "function") {
        requestIdleCallback(cb, { timeout: 2000 });
    } else {
        setTimeout(cb, 0);
    }
}

function refreshRootMetrics() {
    if (typeof window === "undefined" || typeof document === "undefined" || !document.body) return;
    try {
        cachedBodyOverflowHidden = getComputedStyle(document.body).overflow === "hidden";
    } catch {
        cachedBodyOverflowHidden = false;
    }
    try {
        cachedNoRootScrollbar = window.innerWidth - document.documentElement.clientWidth === 0;
    } catch {
        cachedNoRootScrollbar = false;
    }
}

/**
 * Pre-warms root overflow/scrollbar metrics and accessibility live-region cache during idle time
 * so opening a context menu never triggers forced layout or a full-DOM querySelectorAll scan.
 */
export function _initBodyOverflowCache() {
    if (typeof window === "undefined" || typeof document === "undefined" || !document.body) return;

    if (cachedBodyOverflowHidden === null || cachedNoRootScrollbar === null) {
        refreshRootMetrics();
    }

    if (!resizeListenerAttached) {
        resizeListenerAttached = true;
        let resizeIdleScheduled = false;
        window.addEventListener("resize", () => {
            if (resizeIdleScheduled) return;
            resizeIdleScheduled = true;
            scheduleIdle(() => {
                resizeIdleScheduled = false;
                refreshRootMetrics();
            });
        }, { passive: true });
    }

    if (!liveRegionCache.has(document.body)) {
        _getLiveRegions(document.body);
    }
}

/**
 * Fast-path for `@floating-ui/react`'s `FloatingOverlay` scroll lock.
 * On desktop when the root document has no scrollbar and `body` already has `overflow: hidden`,
 * avoids:
 * - `document.documentElement.clientWidth` / `getBoundingClientRect()` (~5-7ms forced synchronous layout)
 * - `document.body.style.setProperty("--floating-ui-scrollbar-width", "0px")` (~170ms full-DOM style recalc)
 * - `document.body.style.removeProperty("--floating-ui-scrollbar-width")` (~175ms full-DOM style recalc on close)
 * Returns a cleanup callback when handled, or `null` to fall back to Floating UI's default path.
 */
export function _fastLockScroll(): (() => void) | null {
    if (typeof window === "undefined" || typeof document === "undefined" || !document.body) return null;

    if (cachedIsIOS === null) {
        const nav = navigator as Navigator & { userAgentData?: { platform?: string; }; };
        const platform = nav.userAgentData?.platform || nav.platform || "";
        cachedIsIOS = /iP(hone|ad|od)|iOS/.test(platform) || (platform === "MacIntel" && navigator.maxTouchPoints > 1);
    }
    if (cachedIsIOS) return null;

    if (cachedBodyOverflowHidden === null || cachedNoRootScrollbar === null) {
        refreshRootMetrics();
    }
    if (!cachedNoRootScrollbar) return null;

    const bodyStyle = document.body.style;
    if (cachedBodyOverflowHidden && !bodyStyle.overflow) {
        return noop;
    }

    const prevOverflow = bodyStyle.overflow;
    if (prevOverflow !== "hidden") {
        bodyStyle.overflow = "hidden";
    }
    return () => {
        if (bodyStyle.overflow !== prevOverflow) {
            bodyStyle.overflow = prevOverflow;
        }
    };
}

/**
 * Cached replacement for `Array.from(body.querySelectorAll('[aria-live],[role="status"],output'))`
 * inside Floating UI's `markOthers`. Preserves identical screen-reader accessibility while avoiding
 * a ~1.8-2.0ms full-DOM scan across 12,000+ nodes on every context menu open.
 */
export function _getLiveRegions(root: Element | null | undefined): Element[] {
    if (!root || typeof root.querySelectorAll !== "function") return [];

    const entry = liveRegionCache.get(root);
    if (entry) {
        let allConnected = true;
        for (let i = 0; i < entry.nodes.length; i++) {
            if (!entry.nodes[i].isConnected) {
                allConnected = false;
                break;
            }
        }
        if (allConnected) {
            if (!entry.refreshing && performance.now() - entry.ts > LIVE_REGION_TTL_MS) {
                entry.refreshing = true;
                scheduleIdle(() => {
                    entry.refreshing = false;
                    if (!root.isConnected) {
                        liveRegionCache.delete(root);
                        return;
                    }
                    entry.nodes = Array.from(root.querySelectorAll(LIVE_REGION_SELECTOR));
                    entry.ts = performance.now();
                });
            }
            return entry.nodes;
        }
    }

    const nodes = Array.from(root.querySelectorAll(LIVE_REGION_SELECTOR));
    liveRegionCache.set(root, { nodes, ts: performance.now(), refreshing: false });
    return nodes;
}

/**
 * Synchronously creates a FloatingPortal container div during initial `useState` so the portal
 * mounts its children on Render #1 instead of returning `null`, flushing effects, and doing a
 * second React commit cycle. Falls back to `null` (deferring to Floating UI's native layout effects)
 * if `root` is an unresolved ref object or explicitly `null`.
 */
export function _createFloatingPortalNode(
    id: string | undefined,
    root: any,
    portalId: string | undefined,
    parentPortal: { portalNode?: HTMLElement | null; } | null | undefined,
    attr: string
): HTMLDivElement | null {
    if (typeof document === "undefined" || !portalId) return null;

    if (id) {
        const existing = document.getElementById(id);
        if (existing) {
            const doc = existing.ownerDocument || document;
            const node = doc.createElement("div");
            node.id = portalId;
            node.setAttribute(attr, "");
            existing.appendChild(node);
            return node;
        }
    }

    if (root === null) return null;

    let target: any = root || parentPortal?.portalNode;
    if (target && typeof target.appendChild !== "function") {
        if ("current" in target) {
            if (!target.current) return null;
            target = target.current;
        } else {
            target = null;
        }
    }
    target = target || document.body;
    if (!target || typeof target.appendChild !== "function") return null;

    const doc = target.ownerDocument || document;
    if (id) {
        const wrapper = doc.createElement("div");
        wrapper.id = id;
        target.appendChild(wrapper);
        target = wrapper;
    }

    const node = doc.createElement("div");
    node.id = portalId;
    node.setAttribute(attr, "");
    target.appendChild(node);
    return node;
}

type PlacementSide = "top" | "bottom" | "left" | "right";
type PlacementAlign = "start" | "end" | undefined;

interface NormalizedPadding {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

function normalizePadding(p: any): NormalizedPadding {
    if (typeof p === "number") return { top: p, right: p, bottom: p, left: p };
    if (p && typeof p === "object") {
        return {
            top: p.top ?? 0,
            right: p.right ?? 0,
            bottom: p.bottom ?? 0,
            left: p.left ?? 0,
        };
    }
    return { top: 0, right: 0, bottom: 0, left: 0 };
}

function getOppositeSide(side: PlacementSide): PlacementSide {
    switch (side) {
        case "top": return "bottom";
        case "bottom": return "top";
        case "left": return "right";
        case "right": return "left";
    }
}

function getOppositeAlign(align: PlacementAlign): PlacementAlign {
    if (align === "start") return "end";
    if (align === "end") return "start";
    return undefined;
}

function computeBaseCoords(
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    fw: number,
    fh: number,
    side: PlacementSide,
    align: PlacementAlign,
    isRTL: boolean
): { x: number; y: number; } {
    const isVertical = side === "top" || side === "bottom";
    const commonX = rx + rw / 2 - fw / 2;
    const commonY = ry + rh / 2 - fh / 2;
    const commonAlign = isVertical ? (rw / 2 - fw / 2) : (rh / 2 - fh / 2);

    let x: number;
    let y: number;
    switch (side) {
        case "top":
            x = commonX;
            y = ry - fh;
            break;
        case "bottom":
            x = commonX;
            y = ry + rh;
            break;
        case "right":
            x = rx + rw;
            y = commonY;
            break;
        case "left":
            x = rx - fw;
            y = commonY;
            break;
    }

    if (align) {
        if (isVertical) {
            const dir = isRTL ? -1 : 1;
            x += (align === "start" ? -commonAlign : commonAlign) * dir;
        } else {
            y += align === "start" ? -commonAlign : commonAlign;
        }
    }

    return { x, y };
}

function applyOffset(
    x: number,
    y: number,
    side: PlacementSide,
    align: PlacementAlign,
    isRTL: boolean,
    opts: any
): { x: number; y: number; dx: number; dy: number; } {
    if (typeof opts === "function") return { x, y, dx: 0, dy: 0 };
    const mainAxis = typeof opts === "number" ? opts : (opts?.mainAxis ?? 0);
    const crossAxis = typeof opts === "number" ? 0 : (opts?.crossAxis ?? 0);
    const alignmentAxis = typeof opts === "number" ? null : (opts?.alignmentAxis ?? null);

    const isVertical = side === "top" || side === "bottom";
    const mainMulti = (side === "left" || side === "top") ? -1 : 1;
    const crossMulti = isRTL && isVertical ? -1 : 1;
    const rawCross = typeof alignmentAxis === "number" && align
        ? (align === "end" ? -alignmentAxis : alignmentAxis)
        : crossAxis;

    const dx = isVertical ? rawCross * crossMulti : mainAxis * mainMulti;
    const dy = isVertical ? mainAxis * mainMulti : rawCross * crossMulti;
    return { x: x + dx, y: y + dy, dx, dy };
}

const KNOWN_SYNC_MIDDLEWARE = new Set(["offset", "flip", "shift", "hide", "size"]);

interface CachedMenuSize {
    w: number;
    h: number;
}
const MAX_MENU_SIZE_CACHE = 64;
const menuSizeCache = new Map<string, CachedMenuSize>();
const syncFloatMeta = new WeakMap<HTMLElement, { key: string; w: number; h: number; usedCache: boolean; }>();

function getMenuSizeCacheKey(floatEl: HTMLElement, vh: number): string {
    const menuEl = floatEl.querySelector('[role="menu"]');
    if (!menuEl || !menuEl.id) return "";
    const itemCount = menuEl.querySelectorAll('[role^="menuitem"]').length;
    return `${menuEl.id}:${itemCount}:${vh}`;
}

function setCachedMenuSize(key: string, w: number, h: number) {
    if (!key || w <= 0 || h <= 0) return;
    if (!menuSizeCache.has(key) && menuSizeCache.size >= MAX_MENU_SIZE_CACHE) {
        const oldest = menuSizeCache.keys().next().value;
        if (oldest !== undefined) menuSizeCache.delete(oldest);
    }
    menuSizeCache.set(key, { w, h });
}

/**
 * Synchronously computes `@floating-ui/dom` fixed-strategy coordinates for virtual references
 * (context menus) and viewport-fixed DOM references (Mana Tooltips & Popovers) and applies
 * the final `transform` directly to `floatEl` during Commit #0 ref attachment.
 * Uses cached measured menu dimensions when available to avoid forced layout on context menus,
 * and computes exact 1-pass coordinates for DOM-reference tooltips so rapid hover sweeps paint
 * at final coordinates in 1 commit without 7+ ancestor forced layouts or autoUpdate thrashing.
 */
export function _positionSyncFixedFloating(
    refEl: any,
    floatEl: any,
    placement: string,
    strategy: string,
    middleware: Array<any> | undefined,
    useTransform: boolean,
    isOpen: boolean | undefined,
    forceMeasure = false
): {
    x: number;
    y: number;
    strategy: string;
    placement: string;
    middlewareData: Record<string, any>;
    isPositioned: boolean;
} | null {
    if (strategy !== "fixed") return null;
    if (!refEl || typeof refEl.getBoundingClientRect !== "function") return null;
    if (!floatEl || !(floatEl instanceof HTMLElement)) return null;

    const isDomRef = "nodeType" in refEl;
    if (isDomRef && !refEl.isConnected) return null;

    const doc = floatEl.ownerDocument || document;
    const mws = Array.isArray(middleware) ? middleware : [];
    for (let i = 0; i < mws.length; i++) {
        const mw = mws[i];
        if (!mw) continue;
        if (!KNOWN_SYNC_MIDDLEWARE.has(mw.name)) return null;
        const opt = mw.options?.[0];
        if (typeof opt === "function") return null;
        if (mw.name === "flip" && opt?.fallbackPlacements) return null;
        if (opt?.boundary && opt.boundary !== doc.body && opt.boundary !== doc.documentElement) return null;
    }

    const rect = refEl.getBoundingClientRect();
    if (!rect) return null;

    const rx = rect.x ?? rect.left ?? 0;
    const ry = rect.y ?? rect.top ?? 0;
    const rw = rect.width ?? ((rect.right ?? rx) - rx);
    const rh = rect.height ?? ((rect.bottom ?? ry) - ry);
    if (isDomRef && rx === 0 && ry === 0 && rw === 0 && rh === 0) return null;

    const win = doc.defaultView || window;
    const useWinSize = win === window && cachedNoRootScrollbar === true;
    const vw = useWinSize ? win.innerWidth : (doc.documentElement.clientWidth || win.innerWidth);
    const vh = useWinSize ? win.innerHeight : (doc.documentElement.clientHeight || win.innerHeight);
    const isRTL = doc.documentElement.dir === "rtl";

    const cacheKey = isDomRef ? "" : getMenuSizeCacheKey(floatEl, vh);
    const cached = !forceMeasure && cacheKey ? menuSizeCache.get(cacheKey) : undefined;

    let fw: number;
    let fh: number;
    let usedCache = false;
    if (cached) {
        fw = cached.w;
        fh = cached.h;
        usedCache = true;
    } else {
        if (isDomRef && floatEl.offsetParent !== null) return null;
        fw = floatEl.offsetWidth;
        fh = floatEl.offsetHeight;
        if (fw === 0 && fh === 0) return null;
        if (cacheKey) setCachedMenuSize(cacheKey, fw, fh);
    }

    syncFloatMeta.set(floatEl, { key: cacheKey, w: fw, h: fh, usedCache });

    const parts = (placement || "bottom").split("-");
    let curSide = (parts[0] as PlacementSide) || "bottom";
    let curAlign = parts[1] as PlacementAlign;
    let curPlacement = curAlign ? `${curSide}-${curAlign}` : curSide;

    let offsetOpts: any = null;
    let { x, y } = computeBaseCoords(rx, ry, rw, rh, fw, fh, curSide, curAlign, isRTL);
    const middlewareData: Record<string, any> = {};

    for (let i = 0; i < mws.length; i++) {
        const mw = mws[i];
        if (!mw) continue;
        const opts = mw.options?.[0];

        if (mw.name === "offset") {
            offsetOpts = opts;
            const res = applyOffset(x, y, curSide, curAlign, isRTL, opts);
            x = res.x;
            y = res.y;
            middlewareData.offset = { x: res.dx, y: res.dy, placement: curPlacement };
        } else if (mw.name === "flip") {
            const pad = normalizePadding(opts?.padding ?? 0);
            const crossAxisEnabled = opts?.crossAxis !== false;

            const calcOverflow = (cx: number, cy: number, s: PlacementSide, al: PlacementAlign) => {
                const ovTop = pad.top - cy;
                const ovBottom = (cy + fh) - (vh - pad.bottom);
                const ovLeft = pad.left - cx;
                const ovRight = (cx + fw) - (vw - pad.right);
                const mainOv = s === "top" ? ovTop : s === "bottom" ? ovBottom : s === "left" ? ovLeft : ovRight;
                const isVert = s === "top" || s === "bottom";
                const crossOv = isVert
                    ? (al === "start" ? ovRight : al === "end" ? ovLeft : Math.max(ovLeft, ovRight))
                    : (al === "start" ? ovBottom : al === "end" ? ovTop : Math.max(ovTop, ovBottom));
                return { mainOv, crossOv };
            };

            const initialOv = calcOverflow(x, y, curSide, curAlign);
            if (initialOv.mainOv > 0 || (crossAxisEnabled && initialOv.crossOv > 0)) {
                const oppSide = getOppositeSide(curSide);
                const oppAlign = getOppositeAlign(curAlign);
                const candidates: Array<[PlacementSide, PlacementAlign]> = [[oppSide, curAlign]];
                if (crossAxisEnabled && oppAlign) {
                    candidates.push([curSide, oppAlign], [oppSide, oppAlign]);
                }

                let bestSide = curSide;
                let bestAlign = curAlign;
                let bestX = x;
                let bestY = y;
                let bestDx = middlewareData.offset?.x ?? 0;
                let bestDy = middlewareData.offset?.y ?? 0;
                let bestScore = Math.max(0, initialOv.mainOv) + (crossAxisEnabled ? Math.max(0, initialOv.crossOv) : 0);

                for (let c = 0; c < candidates.length; c++) {
                    const [cs, ca] = candidates[c];
                    const base = computeBaseCoords(rx, ry, rw, rh, fw, fh, cs, ca, isRTL);
                    const off = offsetOpts != null
                        ? applyOffset(base.x, base.y, cs, ca, isRTL, offsetOpts)
                        : { x: base.x, y: base.y, dx: 0, dy: 0 };
                    const ov = calcOverflow(off.x, off.y, cs, ca);
                    const fits = ov.mainOv <= 0 && (!crossAxisEnabled || ov.crossOv <= 0);
                    const score = Math.max(0, ov.mainOv) + (crossAxisEnabled ? Math.max(0, ov.crossOv) : 0);
                    if (fits || score < bestScore) {
                        bestSide = cs;
                        bestAlign = ca;
                        bestX = off.x;
                        bestY = off.y;
                        bestDx = off.dx;
                        bestDy = off.dy;
                        bestScore = score;
                        if (fits) break;
                    }
                }

                curSide = bestSide;
                curAlign = bestAlign;
                curPlacement = curAlign ? `${curSide}-${curAlign}` : curSide;
                x = bestX;
                y = bestY;
                if (offsetOpts != null) {
                    middlewareData.offset = { x: bestDx, y: bestDy, placement: curPlacement };
                }
            }
            middlewareData.flip = {};
        } else if (mw.name === "shift") {
            const pad = normalizePadding(opts?.padding ?? 0);
            const doMain = opts?.mainAxis !== false;
            const doCross = opts?.crossAxis === true;
            const isVert = curSide === "top" || curSide === "bottom";
            const shiftX = (isVert && doMain) || (!isVert && doCross);
            const shiftY = (!isVert && doMain) || (isVert && doCross);
            const hasLimiter = Boolean(opts?.limiter);

            let nx = x;
            let ny = y;
            if (shiftX) {
                let minX = pad.left;
                let maxX = Math.max(pad.left, vw - pad.right - fw);
                if (hasLimiter) {
                    const limMin = rx - fw;
                    const limMax = rx + rw;
                    if (limMin <= limMax) {
                        minX = Math.max(minX, limMin);
                        maxX = Math.min(maxX, limMax);
                    }
                }
                if (minX <= maxX) nx = Math.min(Math.max(nx, minX), maxX);
            }
            if (shiftY) {
                let minY = pad.top;
                let maxY = Math.max(pad.top, vh - pad.bottom - fh);
                if (hasLimiter) {
                    const limMin = ry - fh;
                    const limMax = ry + rh;
                    if (limMin <= limMax) {
                        minY = Math.max(minY, limMin);
                        maxY = Math.min(maxY, limMax);
                    }
                }
                if (minY <= maxY) ny = Math.min(Math.max(ny, minY), maxY);
            }

            middlewareData.shift = {
                x: nx - x,
                y: ny - y,
                enabled: { x: shiftX, y: shiftY },
            };
            x = nx;
            y = ny;
        } else if (mw.name === "hide") {
            const referenceHidden = (rx + rw < 0) || (rx > vw) || (ry + rh < 0) || (ry > vh);
            middlewareData.hide = { referenceHidden };
        } else if (mw.name === "size" && typeof opts?.apply === "function") {
            const pad = normalizePadding(opts?.padding ?? 0);
            const availableWidth = Math.max(0, vw - pad.left - pad.right);
            const availableHeight = Math.max(0, vh - pad.top - pad.bottom);
            opts.apply({
                availableWidth,
                availableHeight,
                elements: { reference: refEl, floating: floatEl },
            });
            if (!usedCache) {
                const newFh = floatEl.offsetHeight;
                if (newFh !== fh && newFh > 0) {
                    fh = newFh;
                    const maxY = Math.max(pad.top, vh - pad.bottom - fh);
                    if (y > maxY) y = maxY;
                }
            }
        }
    }

    const dpr = win.devicePixelRatio || 1;
    const dx = Math.round(x * dpr) / dpr;
    const dy = Math.round(y * dpr) / dpr;
    const hidden = Boolean(middlewareData.hide?.referenceHidden);

    floatEl.style.position = strategy;
    if (useTransform) {
        floatEl.style.left = "0px";
        floatEl.style.top = "0px";
        floatEl.style.transform = `translate(${dx}px, ${dy}px)`;
        if (dpr >= 1.5) floatEl.style.willChange = "transform";
    } else {
        floatEl.style.left = `${dx}px`;
        floatEl.style.top = `${dy}px`;
    }
    floatEl.style.visibility = hidden ? "hidden" : "visible";

    return {
        x,
        y,
        strategy,
        placement: curPlacement,
        middlewareData,
        isPositioned: isOpen !== false,
    };
}

/**
 * Verifies the actual DOM dimensions of a synchronously positioned floating element on the
 * deferred macrotask after Commit #0. Updates the size cache and self-corrects the transform
 * if actual dimensions differ from the cached estimate by >= 1px.
 */
export function _verifySyncFixedFloating(
    refEl: any,
    floatEl: any,
    placement: string,
    strategy: string,
    middleware: Array<any> | undefined,
    useTransform: boolean,
    isOpen: boolean | undefined
) {
    if (!floatEl || !(floatEl instanceof HTMLElement) || !floatEl.isConnected) return null;
    const meta = syncFloatMeta.get(floatEl);
    if (!meta || !meta.usedCache) return null;

    const realW = floatEl.offsetWidth;
    const realH = floatEl.offsetHeight;
    if (realW <= 0 && realH <= 0) return null;

    if (meta.key) setCachedMenuSize(meta.key, realW, realH);
    if (Math.abs(realW - meta.w) < 1 && Math.abs(realH - meta.h) < 1) return null;

    return _positionSyncFixedFloating(refEl, floatEl, placement, strategy, middleware, useTransform, isOpen, true);
}

/**
 * Returns the settle delay (ms) before syncing Floating UI React state & attaching `autoUpdate`
 * after synchronous Commit #0 positioning. Virtual references (context menus) and flipped/shifted
 * tooltips sync immediately (0ms), while unflipped DOM-reference tooltips wait 48ms so rapid
 * mouse sweeps cancel before triggering Commit #2 or `IntersectionObserver`/`ResizeObserver` setup.
 */
export function _getSyncFloatingDelay(
    res: { placement: string; middlewareData: Record<string, any>; },
    requestedPlacement: string,
    refEl: any
): number {
    if (!refEl || !("nodeType" in refEl)) return 0;
    if (res.placement !== requestedPlacement) return 0;
    const { shift } = res.middlewareData;
    if (shift && (Math.abs(shift.x) >= 1 || Math.abs(shift.y) >= 1)) return 0;
    if (res.middlewareData.hide?.referenceHidden) return 0;
    return 48;
}

let lastTooltipLeave = 0;

export function _markTooltipLeave() {
    lastTooltipLeave = performance.now();
}

/**
 * Returns 0ms (or caller's `delay`) for normal isolated hovers, and at least 32ms when the user
 * just left another tooltip within 80ms (active rapid sweep across icons/buttons) so intermediate
 * tooltips cancel before mounting portals or triggering layout.
 */
export function _getTooltipSweepDelay(delay?: number): number {
    const base = delay ?? 0;
    return lastTooltipLeave > 0 && performance.now() - lastTooltipLeave <= 80 ? Math.max(base, 32) : base;
}

interface MemoizedLayerProps {
    render: (pos: { position: any; }, update: () => void) => any;
    position: any;
    update: () => void;
}

let MemoizedContextMenuLayer: React.MemoExoticComponent<(props: MemoizedLayerProps) => any> | null = null;

function getMemoizedContextMenuLayer() {
    if (!MemoizedContextMenuLayer) {
        MemoizedContextMenuLayer = React.memo(function ContextMenuLayerContent({ render, position, update }: MemoizedLayerProps) {
            return render({ position }, update);
        });
    }
    return MemoizedContextMenuLayer;
}

/**
 * Returns a stable `renderLayer` callback for Discord's Mana Popover context menu wrapper.
 * Prevents Floating UI's internal positioning state updates (`setFloating`, `setPositionReference`,
 * and async `computePosition`) from re-rendering the entire context menu tree and all Vencord patches
 * multiple times per open while preserving live `onHeightUpdate` and internal store reactivity.
 */
export function _useStableContextMenuLayer(
    render: (pos: { position: any; }, update: () => void) => any,
    position: any
) {
    const updateRef = React.useRef<(() => void) | undefined>(undefined);
    const stableUpdate = React.useCallback(() => {
        updateRef.current?.();
    }, []);

    return React.useCallback(
        ({ update }: { update: () => void; }) => {
            updateRef.current = update;
            return React.createElement(getMemoizedContextMenuLayer(), {
                render,
                position,
                update: stableUpdate,
            });
        },
        [render, position, stableUpdate]
    );
}

let pendingLazyGeneration = 0;

let deferDevtoolsCommit = false;
let deferDevtoolsTimer: ReturnType<typeof setTimeout> | undefined;

let devtoolsFrontendConnected = false;

/**
 * Optimizes React DevTools' global hook (`__REACT_DEVTOOLS_GLOBAL_HOOK__`):
 * 1. While no DevTools frontend is connected (no `"operations"` listener and no attached backend),
 *    skips `handleCommitFiberRoot` / `handlePostCommitFiberRoot` / `handleCommitFiberUnmount`
 *    while still maintaining `hook.getFiberRoots(rendererID)` identically to `installHook.js`.
 *    When DevTools is opened, `flushInitialOperations()` mounts the full live Fiber tree from
 *    `getFiberRoots()` on demand. This eliminates synchronous `updateFiberRecursively`,
 *    `measureHostInstance` (`getBoundingClientRect()` forced style recalc/layout of 50-180ms),
 *    and unbounded pending-operations GC churn during normal usage.
 * 2. Once DevTools connects, defers context-menu-open commits by one macrotask so opening
 *    context menus never blocks paint.
 */
export function _initDevtoolsCommitDefer() {
    if (typeof window === "undefined") return;
    const hook = (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__;
    if (!hook || typeof hook.onCommitFiberRoot !== "function" || hook._vcCmWrapped) return;

    const isFrontendConnected = () => {
        if (devtoolsFrontendConnected) return true;
        if ((hook.backends && hook.backends.size > 0) || (hook.listeners?.operations?.length > 0)) {
            devtoolsFrontendConnected = true;
            return true;
        }
        return false;
    };

    if (typeof hook.on === "function") {
        const origOn = hook.on;
        hook.on = function (this: unknown, event: string, fn: unknown) {
            if (event === "operations" || event === "startProfiling" || event === "overrideValueAtPath") {
                devtoolsFrontendConnected = true;
            }
            return origOn.apply(this, arguments);
        };
    }

    const syncMountedRoots = (rendererID: number, root: any) => {
        if (typeof hook.getFiberRoots !== "function" || !root) return;
        const mountedRoots: Set<any> | undefined = hook.getFiberRoots(rendererID);
        if (!mountedRoots) return;
        const { current } = root;
        const isKnownRoot = mountedRoots.has(root);
        const isUnmounting = current == null || current.memoizedState == null || current.memoizedState.element == null;
        if (!isKnownRoot && !isUnmounting) {
            mountedRoots.add(root);
        } else if (isKnownRoot && isUnmounting) {
            mountedRoots.delete(root);
        }
    };

    const origOnCommit = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = function (this: unknown, rendererID: number, root: any) {
        if (!isFrontendConnected()) {
            syncMountedRoots(rendererID, root);
            return;
        }
        if (deferDevtoolsCommit) {
            deferDevtoolsCommit = false;
            if (deferDevtoolsTimer !== undefined) {
                clearTimeout(deferDevtoolsTimer);
                deferDevtoolsTimer = undefined;
            }
            const args = arguments;
            setTimeout(() => origOnCommit.apply(this, args), 0);
            return;
        }
        return origOnCommit.apply(this, arguments);
    };

    if (typeof hook.onPostCommitFiberRoot === "function") {
        const origOnPostCommit = hook.onPostCommitFiberRoot;
        hook.onPostCommitFiberRoot = function (this: unknown) {
            if (!isFrontendConnected()) return;
            return origOnPostCommit.apply(this, arguments);
        };
    }

    if (typeof hook.onCommitFiberUnmount === "function") {
        const origOnUnmount = hook.onCommitFiberUnmount;
        hook.onCommitFiberUnmount = function (this: unknown) {
            if (!isFrontendConnected()) return;
            return origOnUnmount.apply(this, arguments);
        };
    }

    hook._vcCmWrapped = true;
}

function armDevtoolsCommitDefer() {
    _initDevtoolsCommitDefer();
    deferDevtoolsCommit = true;
    if (deferDevtoolsTimer !== undefined) clearTimeout(deferDevtoolsTimer);
    deferDevtoolsTimer = setTimeout(() => {
        deferDevtoolsCommit = false;
        deferDevtoolsTimer = undefined;
    }, 50);
}

export function _cancelPendingLazyOpen() {
    pendingLazyGeneration++;
    deferDevtoolsCommit = false;
    if (deferDevtoolsTimer !== undefined) {
        clearTimeout(deferDevtoolsTimer);
        deferDevtoolsTimer = undefined;
    }
}

/**
 * Starts `renderLazy()` immediately when opening a lazy context menu instead of waiting
 * for Discord's wrapper PureComponent to mount an empty `null` shell and trigger `componentDidMount`.
 * For already-loaded webpack chunks (nearly all right-clicks), resolves within a microtask and
 * dispatches directly with `render`, eliminating an extra React mount + commit cycle.
 * If a cold chunk takes longer than 16ms, falls back cleanly to Discord's native lazy path
 * reusing the already-in-flight promise so the loading spinner still works identically.
 */
export function _dispatchContextMenuOpen(contextMenu: any, dispatch: (cm: any) => void) {
    const gen = ++pendingLazyGeneration;
    const renderLazy = contextMenu?.renderLazy;
    if (contextMenu?.render != null || typeof renderLazy !== "function") {
        armDevtoolsCommitDefer();
        dispatch(contextMenu);
        return;
    }

    let promise: Promise<any>;
    try {
        promise = Promise.resolve(renderLazy());
    } catch {
        armDevtoolsCommitDefer();
        dispatch(contextMenu);
        return;
    }

    let settled = false;
    const reusedLazy = () => promise;
    const fallbackTimer = setTimeout(() => {
        if (settled || gen !== pendingLazyGeneration) return;
        settled = true;
        armDevtoolsCommitDefer();
        dispatch({ ...contextMenu, renderLazy: reusedLazy });
    }, 16);

    promise.then(
        resolvedRender => {
            if (settled || gen !== pendingLazyGeneration) return;
            settled = true;
            clearTimeout(fallbackTimer);
            armDevtoolsCommitDefer();
            dispatch({
                ...contextMenu,
                render: resolvedRender,
                renderLazy: undefined,
                config: {
                    repositionOnContentChange: true,
                    ...contextMenu.config,
                },
            });
        },
        () => {
            if (settled || gen !== pendingLazyGeneration) return;
            settled = true;
            clearTimeout(fallbackTimer);
            armDevtoolsCommitDefer();
            dispatch({ ...contextMenu, renderLazy: reusedLazy });
        }
    );
}
