/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import type { PluginNative } from "@utils/types";
import { ChannelStore, GuildMemberStore, GuildStore, showToast, Toasts, UserStore } from "@webpack/common";

import type { FrameInfo, SessionInfo } from "./native";
import { settings } from "./settings";

export type { FrameInfo, SessionInfo };

export const PLUGIN_NAME = "StreamPreviewCapture";
export const logger = new Logger(PLUGIN_NAME);

export interface TreeData {
    sessions: SessionInfo[];
    totalBytes: number;
    /** Frames per hour over the last 24h (the last element is the current hour). */
    hourly: number[];
}

export interface DiskInfo {
    freeBytes: number | null;
    totalBytes: number | null;
}

export type NativeApi = PluginNative<typeof import("./native")>;

export function getNative(): NativeApi | null {
    try {
        const n = (VencordNative as any)?.pluginHelpers?.[PLUGIN_NAME];
        return n && typeof n.saveFrame === "function" ? (n as NativeApi) : null;
    } catch {
        return null;
    }
}

let baseDirCache: { custom: string; dir: string; } | null = null;

export function resetBaseDirCache() {
    baseDirCache = null;
}

export async function getBaseDir(): Promise<string> {
    const native = getNative();
    if (!native) throw new Error("native-unavailable");
    const custom = String(settings.store.customDir ?? "").trim();
    if (baseDirCache && baseDirCache.custom === custom) return baseDirCache.dir;
    const dir = await native.getBaseDir(custom);
    baseDirCache = { custom, dir };
    return dir;
}

/** Opens the root save folder (or a nested session folder) in the system file manager. */
export async function openSaveFolder(parts?: string[]) {
    const n = getNative();
    if (!n) {
        showToast("StreamPreviewCapture: Native helper is unavailable.", Toasts.Type.FAILURE);
        return;
    }
    try {
        const dir = await getBaseDir();
        const r = await n.openFolder(dir, parts);
        if (!r.ok) showToast(`Failed to open folder: ${r.error ?? "unknown error"}`, Toasts.Type.FAILURE);
    } catch (e: any) {
        showToast(`Failed to open folder: ${e?.message ?? e}`, Toasts.Type.FAILURE);
    }
}

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// ───────────── names / formatting ─────────────

export function sanitizeName(s: string, max = 40): string {
    const out = String(s ?? "").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim().slice(0, max).trim();
    return out || "_";
}

export const guildNameOf = (id: string): string => GuildStore.getGuild(id)?.name ?? id;

export function userNameOf(guildId: string | null | undefined, userId: string): string {
    const u: any = UserStore.getUser(userId);
    let nick: string | null | undefined;
    try {
        nick = guildId ? (GuildMemberStore as any).getNick(guildId, userId) : null;
    } catch { /* ignore */ }
    return nick || u?.globalName || u?.username || userId;
}

export function channelDisplayName(channelId: string): string {
    const ch: any = ChannelStore.getChannel(channelId);
    if (!ch) return channelId;
    if (ch.name) return ch.name;
    const rec: string[] = ch.recipients ?? [];
    if (rec.length) return rec.map(id => userNameOf(null, id)).join(", ").slice(0, 60);
    return channelId;
}

export const channelNameOf = (id: string): string => channelDisplayName(id);

export function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}

export function formatDuration(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return `${h}h ${m}m`;
    if (m) return `${m}m ${sec}s`;
    return `${sec}s`;
}

export const formatTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
export const formatDateTime = (ms: number) => new Date(ms).toLocaleString(undefined, { hour12: false });

// ───────────── hourly sessions ─────────────
// One session equals one hour of recording for a specific streamer, named after the start of the hour.

const p2 = (n: number) => String(n).padStart(2, "0");
const HOUR_MS = 3_600_000;

/** Start of the hour (local time) for timestamp `t`. */
export function hourStartOf(t = Date.now()): number {
    const d = new Date(t);
    d.setMinutes(0, 0, 0);
    return d.getTime();
}

/** Hourly session folder name, e.g. 2026-10-30_14-00-00. */
export function hourFolderName(hourStart: number): string {
    const d = new Date(hourStart);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-00-00`;
}

/**
 * Parses a session folder label. `hourly` is true for whole-hour folders;
 * older sessions recorded before hourly grouping started at arbitrary times and return `hourly: false`.
 */
export function parseSessionLabel(label: string): { start: number; hourly: boolean; } | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})$/.exec(label);
    if (!m) return null;
    const [y, mo, d, h, mi, sec] = m.slice(1).map(Number);
    const start = new Date(y, mo - 1, d, h, mi, sec).getTime();
    return Number.isFinite(start) ? { start, hourly: mi === 0 && sec === 0 } : null;
}

/** 14:05 */
export const formatClock = (ms: number) => {
    const d = new Date(ms);
    return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
};

/** 14:00-15:00 */
export const formatHourRange = (hourStart: number) => `${formatClock(hourStart)}-${formatClock(hourStart + HOUR_MS)}`;

/** Returns "Today", "Yesterday", or a formatted date. */
export function formatDay(ms: number): string {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const day = new Date(ms).setHours(0, 0, 0, 0);
    const diff = Math.round((today.getTime() - day) / 86_400_000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    const sameYear = new Date(ms).getFullYear() === today.getFullYear();
    return new Date(ms).toLocaleDateString(undefined, sameYear
        ? { day: "numeric", month: "short" }
        : { day: "numeric", month: "short", year: "numeric" });
}

// ───────────── frame helpers ─────────────

/** Converts a base64 data URL into a Blob, or returns null if invalid. */
export function dataUrlToBlob(url: string): Blob | null {
    const m = /^data:([^;,]*);base64,(.*)$/s.exec(url);
    if (!m) return null;
    try {
        const bin = atob(m[2]);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return new Blob([out], { type: m[1] || "application/octet-stream" });
    } catch {
        return null;
    }
}

/** Copies an image data URL to the clipboard as PNG via canvas. */
export async function copyImageToClipboard(dataUrl: string): Promise<void> {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Failed to decode frame"));
        img.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => b ? resolve(b) : reject(new Error("Failed to encode PNG")), "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

// ───────────── fallback avatars ─────────────

export const initialOf = (name: string): string => {
    const ch = Array.from(String(name ?? "").trim())[0];
    return ch ? ch.toUpperCase() : "?";
};

/** Deterministic hue (0 to 359) for a key so each user gets a consistent color. */
export function hueOf(key: string): number {
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return h % 360;
}

// ───────────── tracking ─────────────

export const isVoiceChannel = (c: any): boolean => !!c && (c.type === 2 || c.type === 13);

export const isChannelTracked = (id: string): boolean => (settings.store.trackedChannels ?? []).includes(id);
export const isGuildTracked = (id: string): boolean => (settings.store.trackedGuilds ?? []).includes(id);

export function setChannelTracked(id: string, on: boolean) {
    const cur = new Set<string>(settings.store.trackedChannels ?? []);
    if (on) cur.add(id); else cur.delete(id);
    settings.store.trackedChannels = [...cur];
}

export function setGuildTracked(id: string, on: boolean) {
    const cur = new Set<string>(settings.store.trackedGuilds ?? []);
    if (on) cur.add(id); else cur.delete(id);
    settings.store.trackedGuilds = [...cur];
}

export const isGroupDm = (c: any): boolean => !!c && c.type === 3;

export const isUserTracked = (id: string): boolean => (settings.store.trackedUsers ?? []).includes(id);
export const isGroupTracked = (id: string): boolean => (settings.store.trackedGroups ?? []).includes(id);

export function setUserTracked(id: string, on: boolean) {
    const cur = new Set<string>(settings.store.trackedUsers ?? []);
    if (on) cur.add(id); else cur.delete(id);
    settings.store.trackedUsers = [...cur];
}

export function setGroupTracked(id: string, on: boolean) {
    const cur = new Set<string>(settings.store.trackedGroups ?? []);
    if (on) cur.add(id); else cur.delete(id);
    settings.store.trackedGroups = [...cur];
}

// ───────────── styles ─────────────

const STYLE_ID = "vc-spc-style";

const CSS = `
/* ───────── tokens: derived from Discord text colors so both light and dark themes work ───────── */
.vc-spc-scope{
--spc-text:var(--text-default,var(--text-normal,#dbdee1));
--spc-strong:var(--text-strong,var(--header-primary,#f2f3f5));
--spc-muted:color-mix(in srgb,var(--spc-text) 66%,transparent);
--spc-faint:color-mix(in srgb,var(--spc-text) 40%,transparent);
--spc-surface:color-mix(in srgb,var(--spc-text) 5.5%,transparent);
--spc-hover:color-mix(in srgb,var(--spc-text) 9%,transparent);
--spc-press:color-mix(in srgb,var(--spc-text) 15%,transparent);
--spc-line:color-mix(in srgb,var(--spc-text) 11%,transparent);
--spc-well:rgba(0,0,0,.28);
--spc-accent:#3ad3bf;
--spc-accent-ink:#04211d;
--spc-accent-soft:color-mix(in srgb,var(--spc-accent) 17%,transparent);
--spc-rec:#f23f43;
--spc-rec-text:#ff8084;
--spc-rec-soft:color-mix(in srgb,var(--spc-rec) 17%,transparent);
--spc-warn:#f0b232;
--spc-warn-text:#f5c25a;
--spc-warn-soft:color-mix(in srgb,var(--spc-warn) 17%,transparent);
color:var(--spc-text);
font-size:14px;
line-height:1.4;
font-variant-numeric:tabular-nums}
.theme-light .vc-spc-scope{
--spc-text:var(--text-default,var(--text-normal,#313338));
--spc-strong:var(--text-strong,var(--header-primary,#060607));
--spc-well:rgba(0,0,0,.06);
--spc-accent:#0b8678;
--spc-accent-ink:#fff;
--spc-rec:#d92d32;
--spc-rec-text:#c22a2e;
--spc-warn:#b87a00;
--spc-warn-text:#8f5f00}
.vc-spc-scope *{box-sizing:border-box}
.vc-spc-ico{flex:none;display:inline-block;vertical-align:-.18em}

/* ───────── base elements ───────── */
.vc-spc-muted{color:var(--spc-muted);font-size:13px}
.vc-spc-err{color:var(--spc-rec-text);font-size:13px}
.vc-spc-warn{color:var(--spc-warn-text);font-size:13px}
.vc-spc-ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.vc-spc-box{background:var(--spc-surface);border-radius:12px;padding:14px 16px;margin-bottom:12px}
.vc-spc-box.flush{padding:0;overflow:hidden}
.vc-spc-body{container-type:inline-size;padding:8px 0 16px;min-height:460px}

.vc-spc-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;min-height:28px}
.vc-spc-head .grow{flex:1;min-width:0}
.vc-spc-head .t{font-size:15px;font-weight:600;color:var(--spc-strong);line-height:1.25}
.vc-spc-head .s{font-size:12.5px;color:var(--spc-muted);margin-top:1px}
.vc-spc-tile{flex:none;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;background:var(--spc-accent-soft);color:var(--spc-accent)}
.vc-spc-tile.rec{background:var(--spc-rec-soft);color:var(--spc-rec-text)}
.vc-spc-tile.warn{background:var(--spc-warn-soft);color:var(--spc-warn-text)}
.vc-spc-tile.plain{background:var(--spc-hover);color:var(--spc-muted)}
.vc-spc-count{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:var(--spc-hover);color:var(--spc-strong);font-size:12px;font-weight:600}

/* ───────── buttons ───────── */
.vc-spc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 13px;border:0;border-radius:8px;font:inherit;font-size:14px;font-weight:600;line-height:1;cursor:pointer;white-space:nowrap;background:var(--spc-accent);color:var(--spc-accent-ink);transition:background .12s,filter .12s,transform .06s}
.vc-spc-btn:not(:disabled):hover{filter:brightness(1.08)}
.vc-spc-btn:not(:disabled):active{transform:translateY(1px)}
.vc-spc-btn:disabled{opacity:.4;cursor:not-allowed}
.vc-spc-btn.sec{background:var(--spc-hover);color:var(--spc-strong)}
.vc-spc-btn.sec:not(:disabled):hover{background:var(--spc-press);filter:none}
.vc-spc-btn.danger{background:var(--spc-rec-soft);color:var(--spc-rec-text)}
.vc-spc-btn.danger:not(:disabled):hover{background:var(--spc-rec);color:#fff;filter:none}
.vc-spc-btn.sm{height:26px;padding:0 9px;font-size:12.5px;border-radius:7px;gap:5px}
.vc-spc-btn.icon{width:32px;padding:0}
.vc-spc-btn.icon.sm{width:26px}
.vc-spc-btn.play{height:40px;padding:0 20px;border-radius:999px}

/* ───────── status ───────── */
.vc-spc-pill{display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 12px 0 10px;border-radius:999px;font-size:13px;font-weight:600;background:var(--spc-hover);color:var(--spc-strong);white-space:nowrap;max-width:100%}
.vc-spc-pill.rec{background:var(--spc-rec-soft);color:var(--spc-rec-text)}
.vc-spc-pill.pause{background:var(--spc-warn-soft);color:var(--spc-warn-text)}
.vc-spc-dot{flex:none;width:8px;height:8px;border-radius:50%;background:currentColor}
.vc-spc-pill:not(.rec):not(.pause) .vc-spc-dot{opacity:.45}
.vc-spc-pill.rec .vc-spc-dot,.vc-spc-live i{animation:vc-spc-pulse 1.6s ease-in-out infinite}
@keyframes vc-spc-pulse{50%{opacity:.25}}
.vc-spc-live{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 7px;border-radius:6px;background:var(--spc-rec);color:#fff;font-size:11px;font-weight:700;letter-spacing:.03em;white-space:nowrap}
.vc-spc-live i{display:block;width:6px;height:6px;border-radius:50%;background:currentColor}

.vc-spc-hero{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px 16px}
.vc-spc-hero.rec{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--spc-rec) 32%,transparent)}
.vc-spc-hero.pause{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--spc-warn) 36%,transparent)}
.vc-spc-hero-info{display:flex;flex-direction:column;gap:12px;min-width:0}
.vc-spc-facts{display:flex;flex-wrap:wrap;gap:6px 26px}
.vc-spc-fact{display:flex;flex-direction:column;gap:1px}
.vc-spc-fact span{font-size:12px;color:var(--spc-muted)}
.vc-spc-fact b{font-size:14px;font-weight:600;color:var(--spc-strong)}
.vc-spc-hero-actions{display:flex;align-items:center;gap:8px}

/* ───────── notes and empty states ───────── */
.vc-spc-note{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;margin-bottom:12px;border-radius:10px;font-size:13.5px;background:var(--spc-hover)}
.vc-spc-note>.vc-spc-ico{margin-top:2px}
.vc-spc-note.err{background:var(--spc-rec-soft);color:var(--spc-rec-text)}
.vc-spc-note.warn{background:var(--spc-warn-soft);color:var(--spc-warn-text)}
.vc-spc-note.info{background:var(--spc-accent-soft)}
.vc-spc-note.info>.vc-spc-ico{color:var(--spc-accent)}
.vc-spc-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:22px 16px;text-align:center;color:var(--spc-muted)}
.vc-spc-empty .vc-spc-tile{width:40px;height:40px;border-radius:12px;margin-bottom:2px}
.vc-spc-empty .t{font-size:15px;font-weight:600;color:var(--spc-strong)}
.vc-spc-empty p{margin:0;max-width:48ch;font-size:13.5px}
.vc-spc-empty.sm{padding:12px 8px}

/* ───────── tabs ───────── */
.vc-spc-sticky{position:sticky;top:0;z-index:2;padding-top:2px;background:var(--modal-background,var(--background-primary,#313338))}
.theme-light .vc-spc-sticky{background:var(--modal-background,var(--background-primary,#fff))}
.vc-spc-tabs{display:flex;gap:4px;margin-bottom:14px;border-bottom:1px solid var(--spc-line)}
.vc-spc-tab{display:inline-flex;align-items:center;gap:8px;margin-bottom:-1px;padding:10px 14px;border:0;border-bottom:2px solid transparent;border-radius:8px 8px 0 0;background:none;font:inherit;font-size:14px;font-weight:600;color:var(--spc-muted);cursor:pointer;transition:color .12s,background .12s}
.vc-spc-tab:hover{color:var(--spc-strong);background:var(--spc-surface)}
.vc-spc-tab[data-active="true"]{color:var(--spc-strong);border-bottom-color:var(--spc-accent)}
.vc-spc-tab[data-active="true"] .vc-spc-ico{color:var(--spc-accent)}

/* ───────── modal header ───────── */
.vc-spc-mh{flex:1;min-width:0;display:flex;align-items:center;gap:12px}
.vc-spc-logo{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:var(--spc-accent);color:var(--spc-accent-ink)}
.vc-spc-mh-title{font-size:20px;font-weight:700;line-height:1.2;color:var(--spc-strong)}
.vc-spc-mh-sub{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-top:5px;font-size:13px;color:var(--spc-muted)}
.vc-spc-path{display:inline-flex;align-items:center;gap:5px;max-width:340px;min-width:0}

/* ───────── stats and charts ───────── */
.vc-spc-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
.vc-spc-stats.four{grid-template-columns:repeat(4,minmax(0,1fr))}
.vc-spc-stat{min-width:0;padding:14px 16px;box-shadow:-1px -1px 0 0 var(--spc-line)}
.vc-spc-stat .l{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--spc-muted)}
.vc-spc-stat b{display:block;margin-top:4px;font-size:22px;font-weight:700;line-height:1.25;color:var(--spc-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.vc-spc-bar{height:10px;border-radius:999px;background:var(--spc-well);overflow:hidden}
.vc-spc-bar>i{display:block;height:100%;border-radius:999px;background:var(--spc-accent);transition:width .35s ease}
.vc-spc-bar.warn>i{background:var(--spc-warn)}
.vc-spc-bar.crit>i{background:var(--spc-rec)}
.vc-spc-bar.thin{height:6px}
.vc-spc-disk{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 16px;margin-top:10px}
.vc-spc-disk .big{font-size:20px;font-weight:700;color:var(--spc-strong)}
.vc-spc-disk .of{font-size:13px;color:var(--spc-muted)}
.vc-spc-disk .r{text-align:right}

.vc-spc-chart{display:flex;align-items:flex-end;gap:3px;height:88px;padding-top:4px;border-bottom:1px solid var(--spc-line);background-image:linear-gradient(var(--spc-line) 1px,transparent 1px);background-size:100% 25%}
.vc-spc-chart>div{flex:1;min-width:0;min-height:3px;border-radius:3px 3px 0 0;background:var(--spc-accent);opacity:.55;transition:opacity .15s}
.vc-spc-chart>div:hover,.vc-spc-chart>div.now{opacity:1}
.vc-spc-chart>div.zero{opacity:.2}
.vc-spc-axis{display:flex;justify-content:space-between;margin-top:6px;font-size:11.5px;color:var(--spc-muted)}

.vc-spc-top-row{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.vc-spc-top-row .m{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.vc-spc-top-row .h{display:flex;justify-content:space-between;gap:10px;font-size:13.5px}
.vc-spc-top-row .h>span:first-child{font-weight:600;color:var(--spc-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vc-spc-top-row .h>span:last-child{flex:none}

.vc-spc-av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font-size:14px;font-weight:700;color:#fff;background:hsl(var(--h,200) 38% 34%);user-select:none}
.theme-light .vc-spc-av{background:hsl(var(--h,200) 45% 44%)}
.vc-spc-av.sm{width:22px;height:22px;font-size:11px}
.vc-spc-av.live{outline:2px solid var(--spc-rec);outline-offset:2px}

.vc-spc-live-row{display:flex;align-items:center;gap:12px;padding:9px 4px}
.vc-spc-live-row+.vc-spc-live-row{border-top:1px solid var(--spc-line)}
.vc-spc-live-main{flex:1;min-width:0}
.vc-spc-live-name{display:flex;align-items:center;gap:8px;min-width:0}
.vc-spc-live-name b{color:var(--spc-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vc-spc-live-side{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:4px;font-size:12.5px;color:var(--spc-muted)}
.vc-spc-live-side b{color:var(--spc-strong)}
.vc-spc-live-side .vc-spc-chips{justify-content:flex-end;margin:0}
.vc-spc-st.err{color:var(--spc-rec-text)}
.vc-spc-st.warn{color:var(--spc-warn-text)}

.vc-spc-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}
.vc-spc-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;height:22px;padding:0 9px;border-radius:999px;font-size:12px;white-space:nowrap;background:var(--spc-hover);color:var(--spc-text)}
.vc-spc-chip .vc-spc-ico{opacity:.7}
.vc-spc-chip.accent{background:var(--spc-accent-soft);color:var(--spc-accent)}
.vc-spc-chip.accent .vc-spc-ico{opacity:1}

.vc-spc-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 18px;margin:0;font-size:13.5px}
.vc-spc-kv dt{color:var(--spc-muted)}
.vc-spc-kv dd{margin:0;color:var(--spc-text);word-break:break-word}

.vc-spc-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start}
@container (max-width:640px){
.vc-spc-two{grid-template-columns:minmax(0,1fr)}
.vc-spc-stats,.vc-spc-stats.four{grid-template-columns:repeat(2,minmax(0,1fr))}
.vc-spc-live-row{flex-wrap:wrap}
.vc-spc-live-main{flex:1 1 0}
.vc-spc-live-side{flex-basis:100%;align-items:flex-start;padding-left:44px}
.vc-spc-live-side .vc-spc-chips{justify-content:flex-start}
}

details.vc-spc-tech>summary{display:flex;align-items:center;gap:10px;list-style:none;cursor:pointer;border-radius:8px}
details.vc-spc-tech>summary::-webkit-details-marker{display:none}
details.vc-spc-tech[open]>summary>.vc-spc-chev{transform:rotate(90deg)}
details.vc-spc-tech .vc-spc-tech-body{padding-top:14px}

/* ───────── tracking lists ───────── */
.vc-spc-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px}
.vc-spc-search{position:relative;flex:1;min-width:220px}
.vc-spc-search .vc-spc-ico{position:absolute;left:11px;top:50%;margin-top:-8px;color:var(--spc-muted);pointer-events:none}
.vc-spc-input{width:100%;height:34px;padding:0 12px 0 34px;border:0;border-radius:8px;outline:none;background:var(--spc-well);color:var(--spc-strong);font:inherit;font-size:14px;box-shadow:inset 0 0 0 2px transparent;transition:box-shadow .12s}
.vc-spc-input::placeholder{color:var(--spc-faint)}
.vc-spc-input:focus{box-shadow:inset 0 0 0 2px var(--spc-accent)}
.vc-spc-seg{display:inline-flex;gap:2px;padding:3px;border-radius:9px;background:var(--spc-well)}
.vc-spc-seg button{height:28px;padding:0 11px;border:0;border-radius:7px;background:none;font:inherit;font-size:13px;font-weight:600;color:var(--spc-muted);cursor:pointer}
.vc-spc-seg button:hover{color:var(--spc-strong)}
.vc-spc-seg button[aria-pressed="true"]{background:var(--spc-press);color:var(--spc-strong)}
.vc-spc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}

.vc-spc-scroll{max-height:280px;overflow:auto;margin:0 -6px;padding:0 6px;scrollbar-width:thin;scrollbar-color:var(--spc-press) transparent}
.vc-spc-row{display:flex;align-items:center;gap:10px;min-height:36px;padding:5px 8px;border-radius:8px;font-size:14px}
.vc-spc-row:hover{background:var(--spc-hover)}
.vc-spc-row label{flex:1;min-width:0;display:flex;align-items:center;gap:10px;cursor:pointer}
.vc-spc-row input[type="checkbox"]{flex:none;width:16px;height:16px;margin:0;cursor:pointer;accent-color:var(--spc-accent)}
.vc-spc-row .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.vc-spc-row .main{flex:1;min-width:0;display:flex;align-items:center;gap:10px}
.vc-spc-row .two{display:flex;flex-direction:column;min-width:0;line-height:1.25}
.vc-spc-row .two small{font-size:12px;color:var(--spc-muted)}

/* ───────── gallery ───────── */
.vc-spc-sum{margin:-2px 0 10px;font-size:13px;color:var(--spc-muted)}
.vc-spc-det{margin:2px 0}
.vc-spc-det>summary{display:flex;align-items:center;gap:8px;min-height:36px;padding:7px 8px;border-radius:8px;list-style:none;cursor:pointer;user-select:none}
.vc-spc-det>summary::-webkit-details-marker{display:none}
.vc-spc-det>summary:hover{background:var(--spc-hover)}
.vc-spc-det>summary .grow{flex:1;min-width:0;display:flex;align-items:center;gap:8px}
.vc-spc-chev{flex:none;color:var(--spc-faint);transition:transform .15s ease}
.vc-spc-det[open]>summary>.vc-spc-chev{transform:rotate(90deg)}
.vc-spc-det[data-lv="guild"]>summary{font-size:15px;font-weight:600;color:var(--spc-strong)}
.vc-spc-ind{margin-left:15px;padding-left:10px;border-left:1px solid var(--spc-line)}

.vc-spc-ses{margin:4px 0}
.vc-spc-ses>summary{padding:8px 10px;background:var(--spc-surface)}
.vc-spc-ses[open]>summary{background:var(--spc-hover)}
.vc-spc-slot{flex:none;min-width:108px;display:flex;flex-direction:column;line-height:1.2}
.vc-spc-slot b{font-size:15px;font-weight:700;color:var(--spc-strong)}
.vc-spc-slot span{font-size:12px;color:var(--spc-muted)}
.vc-spc-meta{display:flex;flex-wrap:wrap;gap:3px 14px;font-size:13px;color:var(--spc-muted)}
.vc-spc-meta span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.vc-spc-ses-body{padding:6px 4px 4px}

.vc-spc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;padding:8px 0}
.vc-spc-thumb{position:relative;isolation:isolate;aspect-ratio:16/9;overflow:hidden;border-radius:10px;background:var(--spc-well);cursor:pointer}
.vc-spc-thumb img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .25s ease}
.vc-spc-thumb:hover img{transform:scale(1.04)}
.vc-spc-thumb:hover,.vc-spc-thumb:focus-visible{outline:2px solid var(--spc-accent);outline-offset:-2px}
.vc-spc-thumb:not(.ready)::before{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,var(--spc-hover) 50%,transparent 70%);background-size:200% 100%;animation:vc-spc-shimmer 1.4s linear infinite}
@keyframes vc-spc-shimmer{from{background-position:150% 0}to{background-position:-50% 0}}
.vc-spc-cap{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;gap:6px;padding:16px 7px 5px;font-size:11px;font-weight:600;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.72));pointer-events:none}
.vc-spc-res{position:absolute;top:6px;right:6px;padding:1px 6px;border-radius:5px;font-size:10.5px;font-weight:700;color:#fff;background:rgba(0,0,0,.55);pointer-events:none}

.vc-spc-view{display:flex;flex-direction:column;gap:12px}
.vc-spc-view-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.vc-spc-view-title{flex:1;min-width:0;font-size:15px}
.vc-spc-view-title b{color:var(--spc-strong)}
.vc-spc-stage{display:grid;place-items:center;min-height:240px;overflow:hidden;border-radius:12px;background:#000}
.vc-spc-stage img{display:block;max-width:100%;max-height:58vh}
.vc-spc-range{width:100%;height:20px;margin:0;accent-color:var(--spc-accent)}
.vc-spc-transport{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px}
.vc-spc-keys{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;font-size:12px;color:var(--spc-muted)}
.vc-spc-keys kbd{display:inline-block;min-width:22px;margin-right:4px;padding:1px 6px;border-radius:5px;background:var(--spc-hover);font:inherit;font-weight:600;text-align:center;color:var(--spc-strong)}

.vc-spc-ttl{font-size:15px;font-weight:600;color:var(--spc-strong)}

.vc-spc-hero-title{display:flex;align-items:center;gap:9px;font-size:17px;font-weight:700;color:var(--spc-strong)}
.vc-spc-hero.rec .vc-spc-hero-title{color:var(--spc-rec-text)}
.vc-spc-hero.pause .vc-spc-hero-title{color:var(--spc-warn-text)}
.vc-spc-hero:not(.rec):not(.pause) .vc-spc-dot{opacity:.45}
.vc-spc-hero.rec .vc-spc-dot{animation:vc-spc-pulse 1.6s ease-in-out infinite}
.vc-spc-clean{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--spc-line);font-size:13px;color:var(--spc-muted)}
.vc-spc-clean .grow{flex:1;min-width:120px}
.vc-spc-forecast{margin-top:8px;font-size:13px;color:var(--spc-muted)}
.vc-spc-day{display:flex;align-items:center;gap:10px;margin:14px 0 4px;padding:0 4px}
.vc-spc-day:first-child{margin-top:4px}
.vc-spc-day .d{font-size:13px;font-weight:600;color:var(--spc-strong)}
.vc-spc-day .m{flex:1;min-width:0;font-size:12.5px;color:var(--spc-muted)}
.vc-spc-viewer-actions{display:flex;flex-wrap:wrap;gap:6px}

/* ───────── accessibility ───────── */
.vc-spc-scope :is(button,summary,input,select,[tabindex]):focus-visible{outline:2px solid var(--spc-accent);outline-offset:2px}
.vc-spc-scope .vc-spc-input:focus-visible{outline:none}
@media (prefers-reduced-motion:reduce){
.vc-spc-scope *,.vc-spc-scope *::before{animation:none!important;transition:none!important}
}
`;

export function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
}

export function removeStyles() {
    document.getElementById(STYLE_ID)?.remove();
}
