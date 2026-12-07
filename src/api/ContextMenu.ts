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

