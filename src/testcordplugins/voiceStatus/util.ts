/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
export const norm = (s: string | null | undefined) => (s ?? "").trim();
export const MAX_STATUS = 500;
export const clip = (s: string) => (s.length > MAX_STATUS ? s.slice(0, MAX_STATUS) : s);

export function errInfo(e: unknown): { status?: number; retryAfter?: number; message: string; } {
    const o = (e && typeof e === "object" ? e : {}) as { status?: number; message?: string; body?: { retry_after?: number; message?: string; }; };
    return { status: o.status, retryAfter: o.body?.retry_after, message: o.body?.message ?? o.message ?? "unknown error" };
}

export function fmtLeft(sec: number) {
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60), s = sec % 60;
    return m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
