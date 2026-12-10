/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const DISCORD_EPOCH = 1420070400000n;
export const FRESH_MESSAGE_WINDOW_MS = 15_000;
export const MULTI_CODE_PRECHECK_THRESHOLD = 3;

const SNOWFLAKE_RE = /^\d{17,20}$/;
const REPEATED_CHAR_RE = /(.)\1{3}/;
const BAIT_PATTERN_RE = /(?:nitro|discord|free|fake|troll|scam|rickroll|sniper|bait|april|fool|giftcode|testcode|placeholder)/i;

export interface CodePlausibility {
    plausible: boolean;
    reason?: string;
}

export type LocalGiftStatus = "claimed" | "expired" | "available" | "unknown";

export interface RedeemRouteDecision {
    mode: "direct" | "precheck";
    reason: string;
}

export interface RedeemRouteInput {
    code: string;
    immediate: boolean;
    messageAgeMs: number | null;
    codesInMessage: number;
    localGiftStatus: LocalGiftStatus;
    prevalidate: boolean;
    fastFreshRedeem: boolean;
    speedMode: boolean;
    captchaShieldEnabled: boolean;
    shieldReason: string | null;
}

export interface CaptchaShieldContext {
    channelId?: string;
    authorId?: string;
}

export interface CaptchaShieldOptions {
    captchaCooldownMs?: number;
    invalidWindowMs?: number;
    invalidDirectLimit?: number;
    burstFailureWindowMs?: number;
    burstFailureLimit?: number;
    actorWindowMs?: number;
    authorInvalidLimit?: number;
    channelInvalidLimit?: number;
}

export interface CaptchaShield {
    getShieldReason(context?: CaptchaShieldContext, now?: number): string | null;
    recordInvalid(context: CaptchaShieldContext & { wasDirect: boolean; }, now?: number): void;
    recordDirectFailure(now?: number): void;
    recordCaptcha(now?: number): void;
    recordSuccess(): void;
    reset(): void;
}

export function extractSnowflakeTimestamp(id: unknown): number | null {
    if (typeof id !== "string" || !SNOWFLAKE_RE.test(id)) return null;
    try {
        return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
    } catch {
        return null;
    }
}

function parseTimestampMs(raw: unknown): number | null {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    if (typeof raw === "string" && raw.length > 0) {
        const parsed = Date.parse(raw);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (raw && typeof raw === "object" && typeof (raw as { valueOf?: unknown; }).valueOf === "function") {
        const value = Number((raw as { valueOf(): unknown; }).valueOf());
        return Number.isFinite(value) ? value : null;
    }
    return null;
}

export function getMessageFreshnessMs(
    message: { id?: unknown; timestamp?: unknown; edited_timestamp?: unknown; },
    isUpdate: boolean,
    now = Date.now(),
): number | null {
    if (isUpdate) {
        const editedAt = parseTimestampMs(message.edited_timestamp);
        if (editedAt !== null) return Math.max(0, now - editedAt);
    }
    const createdAt = extractSnowflakeTimestamp(message.id) ?? parseTimestampMs(message.timestamp);
    if (createdAt === null) return null;
    return Math.max(0, now - createdAt);
}

/**
 * Classifies whether a gift code matches the shape/entropy of a real Discord gift code
 * (16-char Nitro gift or 24-char promo/shop/decoration gift) vs. fake/troll links.
 * Implausible codes are NOT dropped — they are routed through GET precheck so they
 * never hit POST /redeem and cannot raise the account's CAPTCHA risk score.
 */
export function classifyCodePlausibility(code: string): CodePlausibility {
    if (code.length !== 16 && code.length !== 24) {
        return { plausible: false, reason: "non-standard-length" };
    }

    let hasUpper = false;
    let hasLower = false;
    const seen = new Set<number>();
    for (let i = 0; i < code.length; i++) {
        const ch = code.charCodeAt(i);
        seen.add(ch);
        if (ch >= 65 && ch <= 90) hasUpper = true;
        else if (ch >= 97 && ch <= 122) hasLower = true;
    }

    if (!hasUpper || !hasLower) {
        return { plausible: false, reason: "missing-mixed-case" };
    }
    if (seen.size < 9) {
        return { plausible: false, reason: "low-entropy" };
    }
    if (REPEATED_CHAR_RE.test(code)) {
        return { plausible: false, reason: "repeated-chars" };
    }
    if (BAIT_PATTERN_RE.test(code)) {
        return { plausible: false, reason: "bait-pattern" };
    }

    return { plausible: true };
}

/**
 * Inspects a cached record from Discord's local GiftCodeStore (0ms, zero network).
 */
export function inspectLocalGiftRecord(record: unknown, now = Date.now()): LocalGiftStatus {
    if (!record || typeof record !== "object") return "unknown";
    const value = record as Record<string, unknown>;

    if (value.redeemed === true || value.isClaimed === true) return "claimed";

    const uses = typeof value.uses === "number" && Number.isFinite(value.uses) ? value.uses : null;
    const rawMaxUses = value.maxUses ?? value.max_uses;
    const maxUses = typeof rawMaxUses === "number" && Number.isFinite(rawMaxUses) ? rawMaxUses : null;
    if (uses !== null && maxUses !== null && uses >= maxUses) return "claimed";

    if (value.isExpired === true) return "expired";
    const expiresAt = parseTimestampMs(value.expiresAt ?? value.expires_at);
    if (expiresAt !== null && expiresAt <= now) return "expired";

    if (value.redeemed === false && uses !== null && maxUses !== null && uses < maxUses) {
        return "available";
    }
    return "unknown";
}

function pruneWindow(timestamps: number[], cutoff: number): number[] {
    let firstValid = 0;
    while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) firstValid++;
    if (firstValid > 0) timestamps.splice(0, firstValid);
    return timestamps;
}

function pruneMapWindow(map: Map<string, number[]>, cutoff: number, maxEntries = 256) {
    for (const [key, list] of map) {
        pruneWindow(list, cutoff);
        if (list.length === 0) map.delete(key);
    }
    while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

export function createCaptchaShield(options: CaptchaShieldOptions = {}): CaptchaShield {
    const captchaCooldownMs = options.captchaCooldownMs ?? 15 * 60_000;
    const invalidWindowMs = options.invalidWindowMs ?? 10 * 60_000;
    const invalidDirectLimit = options.invalidDirectLimit ?? 2;
    const burstFailureWindowMs = options.burstFailureWindowMs ?? 2 * 60_000;
    const burstFailureLimit = options.burstFailureLimit ?? 4;
    const actorWindowMs = options.actorWindowMs ?? 30 * 60_000;
    const authorInvalidLimit = options.authorInvalidLimit ?? 2;
    const channelInvalidLimit = options.channelInvalidLimit ?? 3;

    let captchaCooldownUntil = 0;
    const directInvalidTimestamps: number[] = [];
    const directFailureTimestamps: number[] = [];
    const authorInvalids = new Map<string, number[]>();
    const channelInvalids = new Map<string, number[]>();

    return {
        getShieldReason(context, now = Date.now()) {
            if (captchaCooldownUntil > now) return "recent-captcha";

            pruneWindow(directInvalidTimestamps, now - invalidWindowMs);
            if (directInvalidTimestamps.length >= invalidDirectLimit) return "recent-direct-invalids";

            pruneWindow(directFailureTimestamps, now - burstFailureWindowMs);
            if (directFailureTimestamps.length >= burstFailureLimit) return "burst-direct-failures";

            if (context?.authorId) {
                const list = authorInvalids.get(context.authorId);
                if (list) {
                    pruneWindow(list, now - actorWindowMs);
                    if (list.length === 0) authorInvalids.delete(context.authorId);
                    else if (list.length >= authorInvalidLimit) return "bait-author";
                }
            }

            if (context?.channelId) {
                const list = channelInvalids.get(context.channelId);
                if (list) {
                    pruneWindow(list, now - actorWindowMs);
                    if (list.length === 0) channelInvalids.delete(context.channelId);
                    else if (list.length >= channelInvalidLimit) return "bait-channel";
                }
            }

            return null;
        },

        recordInvalid(context, now = Date.now()) {
            if (context.wasDirect) {
                pruneWindow(directInvalidTimestamps, now - invalidWindowMs);
                directInvalidTimestamps.push(now);
                pruneWindow(directFailureTimestamps, now - burstFailureWindowMs);
                directFailureTimestamps.push(now);
            }
            if (context.authorId) {
                const list = authorInvalids.get(context.authorId) ?? [];
                pruneWindow(list, now - actorWindowMs);
                list.push(now);
                authorInvalids.set(context.authorId, list);
                if (authorInvalids.size > 256) pruneMapWindow(authorInvalids, now - actorWindowMs);
            }
            if (context.channelId) {
                const list = channelInvalids.get(context.channelId) ?? [];
                pruneWindow(list, now - actorWindowMs);
                list.push(now);
                channelInvalids.set(context.channelId, list);
                if (channelInvalids.size > 256) pruneMapWindow(channelInvalids, now - actorWindowMs);
            }
        },

        recordDirectFailure(now = Date.now()) {
            pruneWindow(directFailureTimestamps, now - burstFailureWindowMs);
            directFailureTimestamps.push(now);
        },

        recordCaptcha(now = Date.now()) {
            captchaCooldownUntil = Math.max(captchaCooldownUntil, now + captchaCooldownMs);
        },

        recordSuccess() {
            directFailureTimestamps.length = 0;
        },

        reset() {
            captchaCooldownUntil = 0;
            directInvalidTimestamps.length = 0;
            directFailureTimestamps.length = 0;
            authorInvalids.clear();
            channelInvalids.clear();
        },
    };
}

export function decideRedeemRoute(input: RedeemRouteInput): RedeemRouteDecision {
    if (input.localGiftStatus === "available") {
        return { mode: "direct", reason: "local-store-available" };
    }
    if (!input.prevalidate) {
        return { mode: "direct", reason: "prevalidate-disabled" };
    }
    if (!input.fastFreshRedeem && !input.speedMode) {
        return { mode: "precheck", reason: "fast-path-disabled" };
    }
    if (!input.immediate) {
        return { mode: "precheck", reason: "cold-backlog" };
    }
    if (input.messageAgeMs !== null && input.messageAgeMs > FRESH_MESSAGE_WINDOW_MS) {
        return { mode: "precheck", reason: "stale-message" };
    }
    if (input.codesInMessage >= MULTI_CODE_PRECHECK_THRESHOLD) {
        return { mode: "precheck", reason: "multi-code-message" };
    }
    if (input.captchaShieldEnabled) {
        const plausibility = classifyCodePlausibility(input.code);
        if (!plausibility.plausible) {
            return { mode: "precheck", reason: `implausible:${plausibility.reason}` };
        }
        if (input.shieldReason) {
            return { mode: "precheck", reason: `shield:${input.shieldReason}` };
        }
    }
    return { mode: "direct", reason: "fresh-live-drop" };
}
