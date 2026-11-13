/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    speed: {
        type: OptionType.SLIDER,
        description: "Autoscroll speed",
        default: 10,
        markers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
        stickToMarkers: true
    },
    sameSpeed: {
        type: OptionType.BOOLEAN,
        description: "Always scroll at the same speed (ignore how far the cursor is from the origin)",
        default: false
    },
    onlyVertical: {
        type: OptionType.BOOLEAN,
        description: "Only scroll vertically",
        default: false
    },
    smoothness: {
        type: OptionType.SLIDER,
        description: "Scroll smoothing (higher = smoother, slower to reach full speed)",
        default: 6,
        markers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        stickToMarkers: true
    }
});

let overlay: HTMLDivElement | null = null;
let raf: number | null = null;
const state = {
    scroller: null as HTMLElement | null,
    originX: 0,
    originY: 0,
    targetX: 0,
    targetY: 0,
    dirX: 0,
    dirY: 0,
    scrollX: 0,
    scrollY: 0,
    active: false
};

const INTERACTIVE_ROLES = new Set(["button", "menuitem", "tab", "switch", "checkbox"]);

function scale(v: number) {
    return v / Math.max(1, 21 - settings.store.speed);
}

function getParentOrHost(el: Element): Element | null {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode?.();
    return root instanceof ShadowRoot ? root.host : null;
}

function findScrollable(start: Element | null): HTMLElement | null {
    let el: Element | null = start;
    while (el && el !== document.body && el !== document.documentElement) {
        const s = getComputedStyle(el);
        const canY = (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight;
        const canX = (s.overflowX === "auto" || s.overflowX === "scroll") && el.scrollWidth > el.clientWidth;
        if (canY || canX) return el as HTMLElement;
        el = getParentOrHost(el);
    }
    return null;
}

function isInteractive(start: Element | null): boolean {
    let el: Element | null = start;
    while (el && el !== document.body && el !== document.documentElement) {
        if (el.getAttribute("contenteditable") === "true") return true;
        const role = el.getAttribute("role");
        if (role && INTERACTIVE_ROLES.has(role)) return true;

        const tag = el.localName;
        if (tag === "a" && (el.hasAttribute("href") || Boolean((el as HTMLAnchorElement).href))) return true;
        if (el instanceof HTMLElement) {
            if (el.isContentEditable) return true;
            if (tag === "button" || tag === "select" || tag === "textarea" || tag === "input") {
                if (!(el as HTMLInputElement).disabled) return true;
            }
        }
        el = getParentOrHost(el);
    }
    return false;
}

function stop(e?: Event) {
    if (e) {
        e.stopImmediatePropagation?.();
        e.stopPropagation();
        e.preventDefault();
    }
}

function tick() {
    if (!state.active || !state.scroller) return;
    if (!state.scroller.isConnected) {
        endScroll();
        return;
    }

    const { scroller } = state;
    const smooth = 1 - (settings.store.smoothness / 12);
    state.dirX += (state.targetX - state.dirX) * (1 - smooth);
    state.dirY += (state.targetY - state.dirY) * (1 - smooth);

    if (state.targetX === 0 && Math.abs(state.dirX) < 0.05) state.dirX = 0;
    if (state.targetY === 0 && Math.abs(state.dirY) < 0.05) state.dirY = 0;

    if (state.dirY !== 0) {
        const maxY = scroller.scrollHeight - scroller.clientHeight;
        state.scrollY = Math.max(0, Math.min(maxY, state.scrollY + state.dirY));
        scroller.scrollTop = state.scrollY;
    }

    if (!settings.store.onlyVertical && state.dirX !== 0) {
        const maxX = scroller.scrollWidth - scroller.clientWidth;
        state.scrollX = Math.max(0, Math.min(maxX, state.scrollX + state.dirX));
        scroller.scrollLeft = state.scrollX;
    }

    raf = requestAnimationFrame(tick);
}

function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape" && state.active) {
        stop(e);
        endScroll();
    }
}

function onBlur() {
    if (state.active) endScroll();
}

function endScroll() {
    state.active = false;
    state.scroller = null;
    if (raf != null) cancelAnimationFrame(raf);
    raf = null;
    window.removeEventListener("mousemove", onMove, true);
    window.removeEventListener("wheel", stop, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onBlur);
    if (overlay) overlay.style.display = "none";
    document.body.style.cursor = "";
}

function onMove(e: MouseEvent) {
    if (!state.active) return;
    let x = e.clientX - state.originX;
    let y = e.clientY - state.originY;
    if (Math.hypot(x, y) > 10) {
        if (settings.store.sameSpeed) {
            x = Math.sign(x) * 50;
            y = Math.sign(y) * 50;
        }
        state.targetX = settings.store.onlyVertical ? 0 : scale(x);
        state.targetY = scale(y);
    } else {
        state.targetX = 0;
        state.targetY = 0;
    }
    // reference marker stays at the origin (do NOT follow the cursor)
}

function onDown(e: MouseEvent) {
    const middle = e.button === 1;
    const ctrlLeft = e.button === 0 && (e.ctrlKey || e.metaKey);
    if (!middle && !ctrlLeft) return;

    // toggle off if already active (allow stopping anywhere)
    if (state.active) {
        stop(e);
        endScroll();
        return;
    }

    const target = ((e.composedPath?.()[0] ?? e.target) as Element) ?? null;
    if (isInteractive(target)) return;

    const scroller = findScrollable(target);
    if (!scroller) return;

    // prevent middle-click paste / default scroll
    stop(e);

    state.scroller = scroller;
    state.originX = e.clientX;
    state.originY = e.clientY;
    state.targetX = 0;
    state.targetY = 0;
    state.dirX = 0;
    state.dirY = 0;
    state.scrollX = scroller.scrollLeft;
    state.scrollY = scroller.scrollTop;
    state.active = true;

    if (!overlay) {
        overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;width:26px;height:26px;border-radius:50%;border:2px solid var(--text-normal,#ddd);background:rgba(0,0,0,.35);pointer-events:none;z-index:2147483647;display:none;";
        document.body.appendChild(overlay);
    }
    // reference marker stays at the click origin
    overlay.style.left = `${e.clientX - 13}px`;
    overlay.style.top = `${e.clientY - 13}px`;
    overlay.style.display = "block";
    document.body.style.cursor = "all-scroll";

    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("wheel", stop, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    raf = requestAnimationFrame(tick);
}

export default definePlugin({
    id: "AutoScroll",
    name: "AutoScroll",
    description: "Middle-click (or Ctrl+Left-click) autoscroll. Click again to stop. Also stops middle-click from pasting.",
    tags: ["Appearance", "Utility", "Accessibility"],
    authors: [TestcordDevs.x2b],

    settings,

    start() {
        window.addEventListener("mousedown", onDown, true);
    },

    stop() {
        window.removeEventListener("mousedown", onDown, true);
        endScroll();
        overlay?.remove();
        overlay = null;
    }
});
