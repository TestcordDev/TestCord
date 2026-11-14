/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { proxyLazy } from "@utils/lazy";
import { PermissionsBits } from "@webpack/common";

export const PERMS: Array<[string, bigint]> = proxyLazy(() => Object.entries(PermissionsBits)
    .filter(([, v]) => typeof v === "bigint" || typeof v === "number")
    .map(([k, v]): [string, bigint] => [k, BigInt(v)]));

export const DANGEROUS = new Set([
    "ADMINISTRATOR", "MANAGE_GUILD", "MANAGE_ROLES", "MANAGE_CHANNELS", "BAN_MEMBERS", "KICK_MEMBERS",
    "MANAGE_WEBHOOKS", "MENTION_EVERYONE", "MANAGE_MESSAGES", "MODERATE_MEMBERS", "MANAGE_GUILD_EXPRESSIONS"
]);

export const CH_TYPE: Record<number, string> = {
    0: "text channel", 2: "voice channel", 4: "category", 5: "announcement channel", 13: "stage channel", 15: "forum channel", 16: "media channel"
};

export const VERIFICATION = ["None", "Low", "Medium", "High", "Highest"];
export const CONTENT_FILTER = ["Disabled", "Members without roles", "All members"];
export const NOTIFICATIONS = ["All messages", "Only @mentions"];

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
export const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function bitsOf(v: unknown): bigint {
    try { return BigInt((v as any) ?? 0); } catch { return 0n; }
}

export function permsIn(bits: bigint): string[] {
    return PERMS.filter(([, b]) => b !== 0n && (bits & b) === b).map(([k]) => k);
}

export function prettyPerm(key: string) {
    return key.toLowerCase().split("_").map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
}

export function snowflakeTs(id: string): number {
    try { return Number((BigInt(id) >> 22n) + 1420070400000n); } catch { return 0; }
}

export function hashStr(s: string): string {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + s.length.toString(36);
}

export function fmtDate(ts: number) {
    return new Date(ts).toLocaleString(undefined, {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
}

export function fmtRel(ts: number) {
    const d = Date.now() - ts;
    if (d < 45e3) return "just now";
    if (d < 36e5) return `${Math.max(1, Math.round(d / 6e4))}m ago`;
    if (d < 864e5) return `${Math.round(d / 36e5)}h ago`;
    if (d < 1728e5) return "yesterday";
    return `${Math.round(d / 864e5)}d ago`;
}

export function colorHex(n: number) {
    return n ? "#" + n.toString(16).padStart(6, "0") : "default";
}

export function download(name: string, text: string, mime = "application/json") {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 500);
}

export function pickFile(accept = ".json"): Promise<string | null> {
    return new Promise(resolve => {
        const i = document.createElement("input");
        i.type = "file";
        i.accept = accept;
        i.onchange = async () => {
            const f = i.files?.[0];
            resolve(f ? await f.text() : null);
        };
        i.oncancel = () => resolve(null);
        i.click();
    });
}

export const sevRankOf = (s: string) => (s === "danger" ? 2 : s === "warn" ? 1 : 0);
