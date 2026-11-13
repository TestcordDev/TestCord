/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const ROOT_ID = "tcw-banner";
const STYLE_ID = "tcw-style";

const CSS = `
#${ROOT_ID} {
    position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
    z-index: 100000; box-sizing: border-box; width: min(560px, calc(100vw - 32px));
    max-height: calc(100vh - 32px); overflow-y: auto;
    border-radius: 8px; border-left: 4px solid var(--status-danger, #f23f43);
    background: var(--background-floating, #111214); color: var(--text-default, #dbdee1);
    box-shadow: 0 8px 24px rgba(0, 0, 0, .55); font-family: var(--font-primary, sans-serif);
}
#${ROOT_ID} .tcw-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px 8px; }
#${ROOT_ID} .tcw-icon { color: var(--status-danger, #f23f43); font-size: 20px; line-height: 1; }
#${ROOT_ID} .tcw-title { font-size: 16px; font-weight: 600; color: var(--header-primary, #f2f3f5); }
#${ROOT_ID} .tcw-list { display: flex; flex-direction: column; gap: 6px; padding: 4px 12px 12px; }
#${ROOT_ID} .tcw-row {
    display: flex; align-items: center; gap: 12px; padding: 8px; border-radius: 6px;
    background: var(--background-secondary, #2b2d31);
}
#${ROOT_ID} .tcw-avatar { width: 40px; height: 40px; border-radius: 50%; flex: 0 0 auto; object-fit: cover; }
#${ROOT_ID} .tcw-info { flex: 1; min-width: 0; }
#${ROOT_ID} .tcw-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT_ID} .tcw-sub { font-size: 12px; color: var(--text-muted, #949ba4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${ROOT_ID} .tcw-btn {
    height: 32px; padding: 0 12px; border: none; border-radius: 4px; cursor: pointer;
    font-size: 14px; font-weight: 500; color: var(--text-default, #dbdee1);
    background: var(--background-modifier-accent, #4e5058);
}
#${ROOT_ID} .tcw-btn:hover { filter: brightness(1.15); }
#${ROOT_ID} .tcw-primary { color: #fff; background: var(--brand-500, #5865f2); }
#${ROOT_ID} .tcw-foot { display: flex; justify-content: flex-end; padding: 0 12px 12px; }
`;

export interface BannerItem {
    id: string;
    name: string;
    detectedAt: number;
    avatarUrl: string;
}

export interface BannerHandlers {
    onOpenProfile(id: string): void;
    onConfirm(id: string): void;
    onConfirmAll(): void;
}

let root: HTMLElement | null = null;
let styleEl: HTMLStyleElement | null = null;
let items: BannerItem[] = [];
let hnd: BannerHandlers | null = null;

function ensureStyle() {
    if (styleEl?.isConnected) return;
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = CSS;
    document.head.appendChild(styleEl);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

function safe(fn: () => void) {
    try { fn(); } catch (e) { console.error("[TestcordWatch] banner handler failed", e); }
}

function button(label: string, cls: string, onClick: () => void) {
    const b = el("button", cls, label);
    b.setAttribute("type", "button");
    b.addEventListener("click", ev => {
        ev.stopPropagation();
        safe(onClick);
    });
    return b;
}

function build(target: HTMLElement) {
    while (target.firstChild) target.firstChild.remove();

    const head = el("div", "tcw-head");
    head.appendChild(el("span", "tcw-icon", "♥"));
    head.appendChild(el("div", "tcw-title",
        items.length === 1
            ? "Watched user now has the TestCord badge"
            : `${items.length} watched users now have the TestCord badge`));
    target.appendChild(head);

    const list = el("div", "tcw-list");
    for (const it of items) {
        const row = el("div", "tcw-row");
        const img = el("img", "tcw-avatar");
        img.setAttribute("src", it.avatarUrl);
        img.setAttribute("alt", "");
        row.appendChild(img);

        const info = el("div", "tcw-info");
        info.appendChild(el("div", "tcw-name", it.name));
        info.appendChild(el("div", "tcw-sub", `${it.id} · detected ${new Date(it.detectedAt).toLocaleString()}`));
        row.appendChild(info);

        row.appendChild(button("Profile", "tcw-btn", () => hnd?.onOpenProfile(it.id)));
        row.appendChild(button("Confirm", "tcw-btn tcw-primary", () => hnd?.onConfirm(it.id)));
        list.appendChild(row);
    }
    target.appendChild(list);

    if (items.length > 1) {
        const foot = el("div", "tcw-foot");
        foot.appendChild(button("Confirm All", "tcw-btn tcw-primary", () => hnd?.onConfirmAll()));
        target.appendChild(foot);
    }
}

function removeRoot() {
    root?.remove();
}

/** Shows / refreshes the banner. An empty list removes it. */
export function renderBanner(next: BannerItem[], handlers: BannerHandlers) {
    items = next;
    hnd = handlers;
    if (!items.length) {
        removeRoot();
        return;
    }
    ensureStyle();
    if (!root) {
        root = el("div", "");
        root.id = ROOT_ID;
        root.setAttribute("role", "alertdialog");
        root.setAttribute("aria-live", "assertive");
    }
    build(root);
    if (!root.isConnected) document.body.appendChild(root);
}

/** Re-attaches the banner if something removed it from the page while alerts are still pending. */
export function ensureBanner() {
    if (items.length && root && !root.isConnected) document.body.appendChild(root);
}

export function isBannerVisible() {
    return !!root?.isConnected;
}

export function destroyBanner() {
    items = [];
    hnd = null;
    removeRoot();
    root = null;
    styleEl?.remove();
    styleEl = null;
}
