/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const MARKER = "e2einv:";
const ID = /^\d{17,20}$/;
const NONCE = /^[a-f0-9]{24}$/;
const MAX = 1800;
export type InviteScope = "dm" | "server";
export interface InvitePeer { code: number; handle: string; }
export interface Invite {
    version: number;
    providers: number[];
    scope: InviteScope;
    target: string;
    from?: string;
    channelId?: string;
    autoDeleteSeconds: number;
    expiresAt: number;
    nonce?: string;
    peers: InvitePeer[];
}
export interface InviteContext {
    userId: string;
    authorId: string;
    channelId: string;
    guildId?: string | null;
    privateChannel: boolean;
    recipientIds: string[];
    member: boolean;
    sentAt: number;
}
export type InviteParseResult = { ok: true; invite: Invite; } | { ok: false; reason: string; };

function b64(text: string): string {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64(text: string): unknown {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
}
export function newNonce(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, "0")).join("");
}

/** Only public, reusable provider addresses; never one-time invitation capabilities. */
export function isPublicAddress(code: number, value: string): boolean {
    if (typeof value !== "string" || value.length > 1000 || /[\s\u0000-\u001f]/.test(value)) return false;
    if (code === 3) return /^[a-z2-7]{56}(?:\.onion)?$/.test(value);
    if (code !== 2) return false;
    if (/^simplex:\/contact#\/\?/.test(value)) return true;
    try {
        const u = new URL(value);
        return u.protocol === "https:" && !u.username && !u.password && !u.port
            && /^(?:[a-z0-9-]+\.)*(?:simplex\.chat|simplex\.im)$/.test(u.hostname)
            && (u.pathname === "/a" || u.pathname === "/contact") && u.hash.length > 5;
    } catch { return false; }
}

export function buildInvite(input: {
    providers: number[]; scope: InviteScope; target: string; from: string; channelId: string;
    autoDeleteSeconds?: number; ttlMinutes?: number; nonce?: string; peers?: InvitePeer[];
}, now = Date.now()): string {
    const codes = [...new Set(input.providers)].sort((a, b) => a - b);
    if (!codes.length || codes.length > 32 || codes.some(c => !Number.isSafeInteger(c) || c < 1 || c > 65535)) throw new Error("Invalid provider list.");
    if (![input.target, input.from, input.channelId].every(x => ID.test(x))) throw new Error("Invalid Discord invitation context.");
    if (input.scope !== "dm" && input.scope !== "server") throw new Error("Invalid invitation scope.");
    const delay = input.autoDeleteSeconds ?? 0;
    const ttl = input.ttlMinutes ?? 1440;
    if (!Number.isSafeInteger(delay) || delay < 0 || delay > 31536000 || !Number.isSafeInteger(ttl) || ttl < 0 || ttl > 525600) throw new Error("Invalid invitation duration.");
    const nonce = input.nonce ?? newNonce();
    if (!NONCE.test(nonce)) throw new Error("Invalid invitation nonce.");
    const expires = ttl ? Math.floor(now / 1000) + ttl * 60 : 0;
    const peers = input.peers ?? [];
    if (peers.some(p => !codes.includes(p.code) || !isPublicAddress(p.code, p.handle))) throw new Error("Only public contact addresses can be advertised.");
    // Legacy four fields remain readable; versioned metadata contains no account credentials.
    const head = `${MARKER}${codes.join(",")}-${input.scope}-${input.target}-${delay ? 1 : 0}`;
    const meta = `1.${input.from}.${input.channelId}.${expires}.${nonce}.${delay}`;
    const result = `${head}~${meta}${peers.length ? "~" + b64(JSON.stringify(peers.map(p => [p.code, p.handle]))) : ""}`;
    if (result.length > MAX) throw new Error("Invitation exceeds Discord's compact payload budget.");
    return result;
}

export function parseInvite(raw: string): InviteParseResult {
    if (typeof raw !== "string" || raw.length > MAX || !raw.startsWith(MARKER)) return { ok: false, reason: "Invalid invitation." };
    try {
        const segments = raw.slice(MARKER.length).split("~");
        if (segments.length > 3) throw new Error();
        const match = /^(\d{1,5}(?:,\d{1,5}){0,31})-(dm|server)-(\d{17,20})-([01])$/.exec(segments[0]);
        if (!match) throw new Error();
        const providers = [...new Set(match[1].split(",").map(Number))];
        if (providers.some(p => p < 1 || p > 65535)) throw new Error();
        const invite: Invite = { version: 0, providers, scope: match[2] as InviteScope, target: match[3], autoDeleteSeconds: match[4] === "1" ? 86400 : 0, expiresAt: 0, peers: [] };
        if (segments[1]) {
            const m = segments[1].split(".");
            if (m.length !== 6 || m[0] !== "1") return { ok: false, reason: "Unsupported invitation version." };
            if (!ID.test(m[1]) || !ID.test(m[2]) || !/^\d{1,12}$/.test(m[3]) || !NONCE.test(m[4]) || !/^\d{1,8}$/.test(m[5])) throw new Error();
            Object.assign(invite, { version: 1, from: m[1], channelId: m[2], expiresAt: Number(m[3]) * 1000, nonce: m[4], autoDeleteSeconds: Number(m[5]) });
            if (invite.autoDeleteSeconds > 31536000 || (invite.autoDeleteSeconds > 0) !== (match[4] === "1")) throw new Error();
        }
        if (segments[2]) {
            if (!segments[1] || !/^[A-Za-z0-9_-]+$/.test(segments[2])) throw new Error();
            const peers = unb64(segments[2]);
            if (!Array.isArray(peers) || peers.length > 32) throw new Error();
            for (const p of peers) {
                if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "number" || typeof p[1] !== "string" || !providers.includes(p[0]) || !isPublicAddress(p[0], p[1])) throw new Error();
                if (invite.peers.some(x => x.code === p[0])) throw new Error();
                invite.peers.push({ code: p[0], handle: p[1] });
            }
        }
        return { ok: true, invite };
    } catch { return { ok: false, reason: "Malformed or unsafe invitation." }; }
}

export function findInvites(content?: string): string[] {
    return content?.match(/e2einv:[^\s<>`"'[\]()]+/g)?.slice(0, 4) ?? [];
}
export function isExpired(invite: Invite, now = Date.now()): boolean {
    return invite.expiresAt > 0 && now >= invite.expiresAt;
}
export function canAccept(invite: Invite, ctx: InviteContext, now = Date.now()): { ok: boolean; reason?: string; } {
    if (!ID.test(ctx.userId) || ctx.userId === ctx.authorId) return { ok: false, reason: "This is your invitation." };
    if (!Number.isFinite(ctx.sentAt) || isExpired(invite, now)) return { ok: false, reason: "Invitation expired or missing its timestamp." };
    if (invite.from && invite.from !== ctx.authorId) return { ok: false, reason: "Invitation author does not match its Discord message." };
    if (invite.channelId && invite.channelId !== ctx.channelId) return { ok: false, reason: "Invitation was copied to another channel." };
    if (invite.scope === "dm") {
        if (!ctx.privateChannel || ctx.userId !== invite.target || !ctx.recipientIds.includes(ctx.authorId)) return { ok: false, reason: "This invitation is for a different Discord recipient or conversation." };
    } else if (ctx.privateChannel || ctx.guildId !== invite.target || !ctx.member) {
        return { ok: false, reason: "You must be an eligible member of the originating server." };
    }
    return { ok: true };
}
