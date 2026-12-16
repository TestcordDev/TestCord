/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Toasts } from "@webpack/common";

import { settings } from "./settings";

let ctx: AudioContext | null = null;
let opener: (() => void) | null = null;
export const setOpener = (fn: (() => void) | null) => { opener = fn; };
export const openUI = () => opener?.();

export function playSound(force = false) {
    if (!force && !settings.store.sound) return;
    try {
        ctx ??= new AudioContext();
        if (ctx.state === "suspended") void ctx.resume();
        const o = ctx.createOscillator(), g = ctx.createGain();
        const t = ctx.currentTime;
        o.type = "sine"; o.frequency.value = 740;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.12, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        o.connect(g); g.connect(ctx.destination);
        o.start(t); o.stop(t + 0.27);
    } catch { /* audio unavailable */ }
}

export function toast(message: string, kind: "info" | "ok" | "fail" = "info") {
    Toasts.show({
        id: Toasts.genId(), message,
        type: kind === "ok" ? Toasts.Type.SUCCESS : kind === "fail" ? Toasts.Type.FAILURE : Toasts.Type.MESSAGE
    });
}

/* ---------- banner (used for the startup prompt) ---------- */
export interface BannerAction { label: string; primary?: boolean; onClick(): void; }

export function showBanner(title: string, text: string, actions: BannerAction[]) {
    let host = document.getElementById("vc-vs-banners");
    if (!host) { host = document.createElement("div"); host.id = "vc-vs-banners"; document.body.appendChild(host); }
    const root = document.createElement("div");
    root.className = "vc-vs-banner";
    const t = document.createElement("div"); t.className = "vc-vs-banner-title"; t.textContent = title;
    const b = document.createElement("div"); b.className = "vc-vs-banner-body"; b.textContent = text;
    const row = document.createElement("div"); row.className = "vc-vs-banner-actions";
    const close = () => root.remove();
    for (const a of actions) {
        const btn = document.createElement("button");
        btn.className = "vc-vs-btn" + (a.primary ? " vc-vs-btn-primary" : "");
        btn.textContent = a.label;
        btn.onclick = () => { try { a.onClick(); } finally { close(); } };
        row.appendChild(btn);
    }
    root.append(t, b, row);
    host.appendChild(root);
}
export const destroyBanners = () => {
    document.getElementById("vc-vs-banners")?.remove();
    if (ctx) {
        void ctx.close().catch(() => { });
        ctx = null;
    }
};
