/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Toasts } from "@webpack/common";

import { settings } from "./settings";
import { Batch, Severity } from "./types";
import { sevRankOf } from "./util";

let ctx: AudioContext | null = null;
const banners = new Set<() => void>();
let opener: ((o?: { guildId?: string; tab?: string; }) => void) | null = null;
export const setOpener = (fn: typeof opener) => { opener = fn; };
export const openUI = (o?: { guildId?: string; tab?: string; }) => opener?.(o);

export function playSound(sev: Severity, force = false) {
    if (!force && !settings.store.sound) return;
    try {
        ctx ??= new AudioContext();
        if (ctx.state === "suspended") void ctx.resume();
        const seq = sev === "danger" ? [880, 660, 880, 660] : sev === "warn" ? [660, 880] : [740];
        const vol = Math.max(0, Math.min(100, Number(settings.store.volume ?? 50))) / 100 * 0.3;
        let t = ctx.currentTime;
        for (const f of seq) {
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.type = "sine";
            o.frequency.value = f;
            g.gain.setValueAtTime(0.0001, t);
            g.gain.linearRampToValueAtTime(Math.max(vol, 0.0001), t + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
            o.connect(g);
            g.connect(ctx.destination);
            o.start(t);
            o.stop(t + 0.24);
            t += 0.16;
        }
    } catch { /* audio unavailable */ }
}

/* ---------- banners ---------- */
interface BannerAction { label: string; primary?: boolean; onClick(): void; }
export interface BannerOpts {
    title: string;
    lines: string[];
    severity: Severity;
    icon?: string | null;
    persistent?: boolean;
    actions?: BannerAction[];
}

function host(): HTMLElement {
    let el = document.getElementById("vc-sd-banners");
    if (!el) {
        el = document.createElement("div");
        el.id = "vc-sd-banners";
        document.body.appendChild(el);
    }
    return el;
}

export function destroyBanners() {
    banners.forEach(destroy => destroy());
    document.getElementById("vc-sd-banners")?.remove();
    if (ctx) {
        void ctx.close().catch(() => { });
        ctx = null;
    }
}

export function showBanner(o: BannerOpts): () => void {
    const root = document.createElement("div");
    root.className = `vc-sd-banner vc-sd-banner-${o.severity}`;

    const head = document.createElement("div");
    head.className = "vc-sd-banner-head";
    if (o.icon) {
        const img = document.createElement("img");
        img.src = o.icon;
        img.className = "vc-sd-banner-icon";
        head.appendChild(img);
    }
    const title = document.createElement("div");
    title.className = "vc-sd-banner-title";
    title.textContent = o.title;
    head.appendChild(title);
    root.appendChild(head);

    if (o.lines.length) {
        const body = document.createElement("div");
        body.className = "vc-sd-banner-body";
        for (const l of o.lines) {
            const p = document.createElement("div");
            p.textContent = l;
            body.appendChild(p);
        }
        root.appendChild(body);
    }

    let dismissTimer: ReturnType<typeof setTimeout> | undefined;
    let removeTimer: ReturnType<typeof setTimeout> | undefined;
    const destroy = () => {
        clearTimeout(dismissTimer);
        clearTimeout(removeTimer);
        banners.delete(destroy);
        root.remove();
    };
    const close = () => {
        if (!banners.has(destroy) || removeTimer !== undefined) return;
        clearTimeout(dismissTimer);
        root.classList.add("vc-sd-banner-out");
        removeTimer = setTimeout(destroy, 180);
    };

    const row = document.createElement("div");
    row.className = "vc-sd-banner-actions";
    const acts = o.actions ?? [{ label: "Dismiss", onClick: () => { } }];
    for (const a of acts) {
        const b = document.createElement("button");
        b.className = "vc-sd-btn" + (a.primary ? " vc-sd-btn-primary" : "");
        b.textContent = a.label;
        b.onclick = () => { try { a.onClick(); } finally { close(); } };
        row.appendChild(b);
    }
    if (o.actions) {
        const x = document.createElement("button");
        x.className = "vc-sd-btn";
        x.textContent = "Dismiss";
        x.onclick = close;
        row.appendChild(x);
    }
    root.appendChild(row);

    host().appendChild(root);
    banners.add(destroy);
    if (!o.persistent) dismissTimer = setTimeout(close, 15000);
    return close;
}

/* ---------- aggregated notification ---------- */
export function notifyRun(batches: Batch[], reason: string) {
    if (!batches.length) return;
    const total = batches.reduce((n, b) => n + b.changes.length, 0);
    let top: Severity = "info";
    for (const b of batches) for (const c of b.changes) if (sevRankOf(c.severity) > sevRankOf(top)) top = c.severity;

    playSound(top);

    const title = batches.length === 1
        ? `${batches[0].guildName}: ${total} ${plural(total)}`
        : `${total} ${plural(total)} across ${batches.length} servers`;
    const lines = batches.slice(0, 5).map(b => {
        const first = b.changes[0];
        return `${batches.length > 1 ? b.guildName + ": " : ""}${first.summary}${b.changes.length > 1 ? ` (+${b.changes.length - 1})` : ""}${first.actor ? ` · ${first.actor.name}` : ""}`;
    });
    if (batches.length > 5) lines.push(`…and ${batches.length - 5} more ${batches.length - 5 === 1 ? "server" : "servers"}`);

    if (settings.store.banner) {
        showBanner({
            title: (reason === "startup" ? "While you were away: " : "") + title,
            lines,
            severity: top,
            persistent: settings.store.bannerPersistent,
            icon: batches.length === 1 ? batches[0].guildIcon : null,
            actions: [{ label: "Open", primary: true, onClick: () => openUI({ guildId: batches.length === 1 ? batches[0].guildId : undefined }) }]
        });
    }
    if (settings.store.toasts) {
        Toasts.show({ id: Toasts.genId(), message: `ServerDiff: ${title}`, type: top === "danger" ? Toasts.Type.FAILURE : Toasts.Type.MESSAGE });
    }
}

const plural = (n: number) => (n === 1 ? "change" : "changes");
