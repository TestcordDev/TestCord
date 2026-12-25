/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { gitHashShort } from "@shared/vencordUserAgent";
import { Logger } from "@utils/Logger";
import { isStartupFirstRenderComplete, runAfterFirstRender } from "@utils/startup";

import { acceptSyncedProfileCosmetics, clearSyncedProfileCosmetics } from "../cosmetics/personalCosmetics";
import {
    BadgeQueryResponse,
    base64UrlToBytes,
    computeClientAttestation,
    computeClientBlindToken,
    decryptUserBadgeBlob,
    EncryptedBadgeRecord,
    HandshakeChallengeResponse,
    HandshakeSessionResponse,
    isValidSnowflake,
    MAX_BATCH_HASHES,
    normalizeSnowflake,
    randomNonceHex,
    sealClientEnvelope,
    solvePowChallenge,
    toBufferSource
} from "./badgeCrypto";
import { acceptSyncedBadgeLayout, getSyncedBadgeLayout } from "./personalLayouts";
import { acceptSyncedUserBadgeAuth, clearSyncedUserBadgeAuthorizations, getVerifiedUserBadgeAuth } from "./userBadgeAuth";

const logger = new Logger("BadgeAPI#ZeroSnitch");

export const TESTCORD_BADGE_API_BASE = "https://api.testcord.dev";

// Pinned X25519 Server Public Key & Build Attestation Key (synced via `npm run keys:generate -- --sync-client`)
export const TESTCORD_BADGE_SERVER_PUB_KEY = "1blDvJtHjHg-C05br5Akhvf_XLOEUauRJV-xPePkV0w";
export const TESTCORD_BADGE_ATTESTATION_KEY = "AYBBN1Ce-2RLhpPqY5VHhndcZ5EUT6U7mITfnXyZHN8";

/* Badges change rarely; long TTLs keep renders from re-enqueuing users every
   minute (60s TTLs used to keep the query queue permanently saturated). */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;
const BATCH_DEBOUNCE_MS = 80;
const CLIENT_RATE_BUDGET_PER_MIN = 24;
const INTERACTIVE_LOOKUP_RESERVE = 2;
const SESSION_RENEW_MARGIN_MS = 120 * 1000;
const FETCH_TIMEOUT_MS = 20_000;

function fetchSignal(signal: AbortSignal): AbortSignal {
    return typeof AbortSignal !== "undefined"
        && typeof AbortSignal.any === "function"
        && typeof AbortSignal.timeout === "function"
        ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)])
        : signal;
}

interface ActiveBadgeSession {
    sessionToken: string;
    expiresAt: number;
    clientBlindSalt: Uint8Array;
    badgeClientKey: Uint8Array;
    blindTokenCache: Map<string, string>;
}

interface CacheEntry {
    badges: EncryptedBadgeRecord[];
    expiresAt: number;
}

const VISIBLE_BADGE_KEYS = ["tooltip", "badge", "name", "detail", "infoLabel", "largeIconSrc", "link", "obtainedAt", "rarity"] as const;

function hasVisibleBadgeChange(previous: EncryptedBadgeRecord[] | undefined, next: EncryptedBadgeRecord[]): boolean {
    const oldBadges = previous ?? [];
    return oldBadges.length !== next.length || next.some((badge, index) =>
        VISIBLE_BADGE_KEYS.some(key => badge[key] !== oldBadges[index][key])
    );
}

let activeSession: ActiveBadgeSession | null = null;
let sessionPromise: Promise<ActiveBadgeSession | null> | null = null;

let circuitBackoffUntil = 0;
let consecutiveFailures = 0;
let handshakeRateLimitedUntil = 0;

const decryptedCache = new Map<string, CacheEntry>();
const priorityQueue = new Set<string>();
const pendingQueue = new Set<string>();
const inFlightIds = new Set<string>();
const recentLookupTimestamps: number[] = [];

let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushTimerAt = 0;
let flushInProgress = false;
let badgeDataVersion = 0;
let badgesMirrorTarget: Record<string, EncryptedBadgeRecord[]> = {};
let updateListener: (() => void) | null = null;
let lifecycleController = new AbortController();

function isConfigured(): boolean {
    return TESTCORD_BADGE_SERVER_PUB_KEY.length >= 42 && TESTCORD_BADGE_ATTESTATION_KEY.length >= 42;
}

function getServerPublicKeyBytes(): Uint8Array {
    return base64UrlToBytes(TESTCORD_BADGE_SERVER_PUB_KEY);
}

function getAttestationKeyBytes(): Uint8Array {
    return base64UrlToBytes(TESTCORD_BADGE_ATTESTATION_KEY);
}

function recordFailure(): void {
    consecutiveFailures++;
    const delayMs = Math.min(5 * 60 * 1000, 15_000 * (2 ** Math.min(consecutiveFailures - 1, 5)));
    circuitBackoffUntil = Date.now() + delayMs;
}

function recordSuccess(): void {
    consecutiveFailures = 0;
    circuitBackoffUntil = 0;
}

function setCachedUserBadges(userId: string, badges: EncryptedBadgeRecord[]): boolean {
    let visibleChanged = hasVisibleBadgeChange(decryptedCache.get(userId)?.badges, badges);
    if (decryptedCache.size >= MAX_CACHE_ENTRIES && !decryptedCache.has(userId)) {
        const oldestKey = decryptedCache.keys().next().value;
        if (oldestKey !== undefined) {
            visibleChanged ||= hasVisibleBadgeChange(decryptedCache.get(oldestKey)?.badges, []);
            decryptedCache.delete(oldestKey);
            delete badgesMirrorTarget[oldestKey];
        }
    }
    decryptedCache.set(userId, {
        badges,
        expiresAt: Date.now() + (badges.length > 0 ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS)
    });
    if (badges.length > 0) {
        badgesMirrorTarget[userId] = badges.map(badge => ({ ...badge }));
    } else {
        delete badgesMirrorTarget[userId];
    }
    return visibleChanged;
}

async function performHandshake(bypassCircuitBackoff = false): Promise<ActiveBadgeSession | null> {
    if (lifecycleController.signal.aborted || !isConfigured()) return null;
    const blockedUntil = bypassCircuitBackoff ? handshakeRateLimitedUntil : Math.max(circuitBackoffUntil, handshakeRateLimitedUntil);
    if (Date.now() < blockedUntil) return null;

    const { signal } = lifecycleController;

    const serverPubKey = getServerPublicKeyBytes();
    const attestationKey = getAttestationKeyBytes();
    const clientVersion = typeof VERSION === "string" ? VERSION : "2.3.6.1";
    const buildHash = gitHashShort || "unknown";
    const platform = IS_WEB ? "web" : "desktop";

    try {
        // Phase 1: Request signed PoW challenge inside X25519 envelope
        const initEnv = await sealClientEnvelope(serverPubKey, "/v1/badges/handshake", {
            type: "init",
            ts: Date.now(),
            nonce: randomNonceHex(16),
            clientVersion,
            buildHash,
            platform
        }, signal);
        signal.throwIfAborted();

        const initRes = await fetch(`${TESTCORD_BADGE_API_BASE}/v1/badges/handshake`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: toBufferSource(initEnv.wireBytes),
            cache: "no-store",
            signal: fetchSignal(signal)
        });
        signal.throwIfAborted();

        if (!initRes.ok) {
            if (initRes.status === 429) handshakeRateLimitedUntil = Date.now() + 60_000;
            recordFailure();
            return null;
        }

        const challengeMsg = await initEnv.openResponse<HandshakeChallengeResponse>(
            new Uint8Array(await initRes.arrayBuffer())
        );
        signal.throwIfAborted();
        if (challengeMsg.type !== "challenge") {
            recordFailure();
            return null;
        }

        // Phase 2: Solve PoW & compute client build attestation
        const solution = await solvePowChallenge(challengeMsg.powPrefix, challengeMsg.difficulty, signal);
        signal.throwIfAborted();
        const attestation = await computeClientAttestation(
            attestationKey,
            challengeMsg.powPrefix,
            solution,
            clientVersion,
            buildHash,
            signal
        );
        signal.throwIfAborted();

        const verifyEnv = await sealClientEnvelope(serverPubKey, "/v1/badges/handshake", {
            type: "verify",
            ts: Date.now(),
            nonce: randomNonceHex(16),
            challenge: challengeMsg.challenge,
            solution,
            clientVersion,
            buildHash,
            attestation
        }, signal);
        signal.throwIfAborted();

        const verifyRes = await fetch(`${TESTCORD_BADGE_API_BASE}/v1/badges/handshake`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: toBufferSource(verifyEnv.wireBytes),
            cache: "no-store",
            signal: fetchSignal(signal)
        });
        signal.throwIfAborted();

        if (!verifyRes.ok) {
            if (verifyRes.status === 429) handshakeRateLimitedUntil = Date.now() + 60_000;
            recordFailure();
            return null;
        }

        const sessionMsg = await verifyEnv.openResponse<HandshakeSessionResponse>(
            new Uint8Array(await verifyRes.arrayBuffer())
        );
        signal.throwIfAborted();
        if (sessionMsg.type !== "session") {
            recordFailure();
            return null;
        }

        recordSuccess();
        const established: ActiveBadgeSession = {
            sessionToken: sessionMsg.sessionToken,
            expiresAt: sessionMsg.expiresAt,
            clientBlindSalt: base64UrlToBytes(sessionMsg.clientBlindSalt),
            badgeClientKey: base64UrlToBytes(sessionMsg.badgeClientKey),
            blindTokenCache: new Map()
        };
        activeSession = established;
        return established;
    } catch (err) {
        if (signal.aborted) return null;
        recordFailure();
        logger.debug("Encrypted badge handshake failed:", err);
        return null;
    }
}

async function ensureBadgeSession(forceRefresh = false, bypassCircuitBackoff = false): Promise<ActiveBadgeSession | null> {
    if (!forceRefresh && activeSession && Date.now() + SESSION_RENEW_MARGIN_MS < activeSession.expiresAt) {
        return activeSession;
    }
    if (forceRefresh) {
        activeSession = null;
    }
    if (sessionPromise) {
        return sessionPromise;
    }
    const pending = performHandshake(bypassCircuitBackoff);
    sessionPromise = pending;
    try {
        return await pending;
    } finally {
        if (sessionPromise === pending) sessionPromise = null;
    }
}

function availableRateBudget(): number {
    const cutoff = Date.now() - 60_000;
    while (recentLookupTimestamps.length > 0 && recentLookupTimestamps[0] <= cutoff) {
        recentLookupTimestamps.shift();
    }
    return Math.max(0, CLIENT_RATE_BUDGET_PER_MIN - recentLookupTimestamps.length);
}

let startupFlushCancel: (() => void) | null = null;

function scheduleFlush(delayMs = BATCH_DEBOUNCE_MS): void {
    if (lifecycleController.signal.aborted || startupFlushCancel !== null || (priorityQueue.size === 0 && pendingQueue.size === 0)) return;
    if (!isStartupFirstRenderComplete()) {
        // Defer X25519 envelope sealing, CPU PoW, and badge API handshake until after
        // Discord records app_first_render_after_ready_payload so startup is never stalled.
        startupFlushCancel = runAfterFirstRender(() => {
            startupFlushCancel = null;
            if (!lifecycleController.signal.aborted && (priorityQueue.size > 0 || pendingQueue.size > 0)) {
                void flushBadgeQueue();
            }
        }, { delayMs: Math.max(delayMs, 250), fallbackMs: 12_000 });
        return;
    }
    const targetAt = Date.now() + delayMs;
    if (flushTimer !== null) {
        if (targetAt >= flushTimerAt) return;
        clearTimeout(flushTimer);
    }
    flushTimerAt = targetAt;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushTimerAt = 0;
        void flushBadgeQueue();
    }, delayMs);
}

async function getOrComputeBlindToken(userId: string, session: ActiveBadgeSession, signal: AbortSignal): Promise<string> {
    const cached = session.blindTokenCache.get(userId);
    if (cached !== undefined) return cached;

    const blindToken = await computeClientBlindToken(userId, session.clientBlindSalt, signal);
    signal.throwIfAborted();
    if (session.blindTokenCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = session.blindTokenCache.keys().next().value;
        if (oldestKey !== undefined) session.blindTokenCache.delete(oldestKey);
    }
    session.blindTokenCache.set(userId, blindToken);
    return blindToken;
}

async function executeQueryBatch(
    batchUserIds: string[],
    session: ActiveBadgeSession,
    allowRetryOn403: boolean,
    signal: AbortSignal,
    queryVersion = badgeDataVersion
): Promise<boolean> {
    signal.throwIfAborted();
    const serverPubKey = getServerPublicKeyBytes();
    const tokenToUserId = new Map<string, string>();
    const hashes: string[] = [];

    for (const userId of batchUserIds) {
        const blindToken = await getOrComputeBlindToken(userId, session, signal);
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        tokenToUserId.set(blindToken, userId);
        hashes.push(blindToken);
    }

    const queryEnv = await sealClientEnvelope(serverPubKey, "/v1/badges/query", {
        ts: Date.now(),
        nonce: randomNonceHex(16),
        hashes,
        includeLayouts: true,
        includeAuthorizations: true,
        includeCosmetics: true
    }, signal);
    signal.throwIfAborted();
    if (queryVersion !== badgeDataVersion) return false;

    const queryRes = await fetch(`${TESTCORD_BADGE_API_BASE}/v1/badges/query`, {
        method: "POST",
        headers: {
            "Content-Type": "application/octet-stream",
            "X-Session-Token": session.sessionToken
        },
        body: toBufferSource(queryEnv.wireBytes),
        cache: "no-store",
        signal: fetchSignal(signal)
    });
    signal.throwIfAborted();
    if (queryVersion !== badgeDataVersion) return false;

    // Session expired or user toggled VPN / switched network IP -> re-handshake once
    if (queryRes.status === 403 && allowRetryOn403) {
        const refreshed = await ensureBadgeSession(true);
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion || !refreshed) return false;
        return executeQueryBatch(batchUserIds, refreshed, false, signal, queryVersion);
    }

    if (!queryRes.ok) {
        recordFailure();
        return false;
    }

    const decoded = await queryEnv.openResponse<BadgeQueryResponse>(
        new Uint8Array(await queryRes.arrayBuffer())
    );
    signal.throwIfAborted();
    if (queryVersion !== badgeDataVersion) return false;
    recordSuccess();

    const returnedMap = decoded?.badges ?? {};
    let visibleChanged = false;

    for (const [blindToken, userId] of tokenToUserId.entries()) {
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        const previousLayout = getSyncedBadgeLayout(userId);
        const previousAuth = getVerifiedUserBadgeAuth(userId);
        await acceptSyncedBadgeLayout(userId, decoded.layouts?.[blindToken], session.badgeClientKey);
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        await acceptSyncedUserBadgeAuth(userId, decoded.authorizations?.[blindToken], session.badgeClientKey);
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        const nextLayout = getSyncedBadgeLayout(userId);
        const nextAuth = getVerifiedUserBadgeAuth(userId);
        visibleChanged = previousLayout?.revision !== nextLayout?.revision
            || JSON.stringify(previousLayout?.layout) !== JSON.stringify(nextLayout?.layout)
            || previousAuth?.testcordUser !== nextAuth?.testcordUser
            || previousAuth?.og !== nextAuth?.og
            || previousAuth?.authorizedAt !== nextAuth?.authorizedAt
            || visibleChanged;
        await acceptSyncedProfileCosmetics(userId, decoded.cosmetics?.[blindToken], session.badgeClientKey);
        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        const encryptedBlobsB64 = returnedMap[blindToken];
        if (!Array.isArray(encryptedBlobsB64) || encryptedBlobsB64.length === 0) {
            signal.throwIfAborted();
            visibleChanged = setCachedUserBadges(userId, []) || visibleChanged;
            continue;
        }

        const decryptedList: EncryptedBadgeRecord[] = [];
        for (const blobB64 of encryptedBlobsB64) {
            try {
                const record = await decryptUserBadgeBlob(
                    userId,
                    base64UrlToBytes(blobB64),
                    session.badgeClientKey,
                    signal
                );
                signal.throwIfAborted();
                if (queryVersion !== badgeDataVersion) return false;
                if (record && typeof record.badge === "string") {
                    decryptedList.push(record);
                }
            } catch (err) {
                signal.throwIfAborted();
                if (queryVersion !== badgeDataVersion) return false;
                logger.debug("Failed to decrypt badge blob for viewed user:", err);
            }
        }

        signal.throwIfAborted();
        if (queryVersion !== badgeDataVersion) return false;
        visibleChanged = setCachedUserBadges(userId, decryptedList) || visibleChanged;
    }

    signal.throwIfAborted();
    if (queryVersion !== badgeDataVersion) return false;
    if (visibleChanged) updateListener?.();
    return true;
}

async function flushBadgeQueue(): Promise<void> {
    if (lifecycleController.signal.aborted || flushInProgress || (priorityQueue.size === 0 && pendingQueue.size === 0) || !isConfigured()) return;
    if (Date.now() < circuitBackoffUntil) {
        scheduleFlush(Math.max(1000, circuitBackoffUntil - Date.now()));
        return;
    }

    const budget = availableRateBudget();
    if (priorityQueue.size > 0 ? budget < 1 : budget <= INTERACTIVE_LOOKUP_RESERVE) {
        scheduleFlush(2500);
        return;
    }

    flushInProgress = true;
    const batch: string[] = [];
    let priorityCount = 0;
    const batchVersion = badgeDataVersion;
    let succeeded = false;
    const { signal } = lifecycleController;
    try {
        const session = await ensureBadgeSession();
        signal.throwIfAborted();
        if (!session) return;

        const liveBudget = availableRateBudget();
        const prioritySlots = Math.min(MAX_BATCH_HASHES, liveBudget);
        const backgroundBudget = Math.max(0, liveBudget - INTERACTIVE_LOOKUP_RESERVE);
        const now = Date.now();
        for (const id of priorityQueue) {
            if (batch.length >= prioritySlots) break;
            priorityQueue.delete(id);
            inFlightIds.add(id);
            batch.push(id);
            priorityCount++;
            recentLookupTimestamps.push(now);
        }
        const backgroundSlots = Math.min(MAX_BATCH_HASHES - batch.length, Math.max(0, backgroundBudget - batch.length));
        if (backgroundSlots > 0) {
            let added = 0;
            for (const id of pendingQueue) {
                pendingQueue.delete(id);
                inFlightIds.add(id);
                batch.push(id);
                recentLookupTimestamps.push(now);
                if (++added === backgroundSlots) break;
            }
        }
        if (batch.length === 0) return;

        succeeded = await executeQueryBatch(batch, session, true, signal, batchVersion);
        signal.throwIfAborted();
    } catch (err) {
        if (!signal.aborted) {
            recordFailure();
            logger.debug("Encrypted badge batch query failed:", err);
        }
    } finally {
        const requeue = !succeeded && batch.length > 0 && !lifecycleController.signal.aborted && batchVersion === badgeDataVersion;
        for (let i = 0; i < batch.length; i++) {
            const id = batch[i];
            inFlightIds.delete(id);
            if (requeue) {
                recentlyCheckedIds.delete(id);
                if (i < priorityCount) priorityQueue.add(id);
                else pendingQueue.add(id);
            }
        }
        flushInProgress = false;
        if (!lifecycleController.signal.aborted && (priorityQueue.size > 0 || pendingQueue.size > 0)) {
            scheduleFlush(requeue ? Math.max(BATCH_DEBOUNCE_MS, circuitBackoffUntil - Date.now()) : BATCH_DEBOUNCE_MS);
        }
    }
}

export function bindEncryptedBadgesState(
    mirrorObj: Record<string, EncryptedBadgeRecord[]>,
    onBadgesDiscovered: () => void
): void {
    if (lifecycleController.signal.aborted) {
        lifecycleController = new AbortController();
    }
    badgesMirrorTarget = mirrorObj;
    updateListener = onBadgesDiscovered;
}

const RECENT_LOOKUP_WINDOW_MS = 15_000;
const recentlyCheckedIds = new Set<string>();
let recentLookupClearTimer: ReturnType<typeof setTimeout> | null = null;

function markRecentlyChecked(cleanId: string): void {
    recentlyCheckedIds.add(cleanId);
    if (recentLookupClearTimer === null) {
        recentLookupClearTimer = setTimeout(() => {
            recentLookupClearTimer = null;
            recentlyCheckedIds.clear();
        }, RECENT_LOOKUP_WINDOW_MS);
    }
}

function clearRecentlyChecked(): void {
    recentlyCheckedIds.clear();
    if (recentLookupClearTimer !== null) {
        clearTimeout(recentLookupClearTimer);
        recentLookupClearTimer = null;
    }
}

export function isRecentlyCheckedBadgeId(id: string): boolean {
    return recentlyCheckedIds.has(id);
}

export function enqueueNormalizedBadgeLookup(cleanId: string, force = false, priority = false): void {
    if (!force && !priority && recentlyCheckedIds.has(cleanId)) return;
    if (!isConfigured()) return;
    if (!force) {
        const cached = decryptedCache.get(cleanId);
        if (cached) {
            const now = Date.now();
            if (now < cached.expiresAt) {
                if (cached.expiresAt - now > RECENT_LOOKUP_WINDOW_MS) {
                    markRecentlyChecked(cleanId);
                }
                return;
            }
        }
    }
    if (inFlightIds.has(cleanId)) {
        markRecentlyChecked(cleanId);
        return;
    }
    if (priority) {
        pendingQueue.delete(cleanId);
        if (priorityQueue.has(cleanId)) {
            markRecentlyChecked(cleanId);
            return;
        }
        priorityQueue.add(cleanId);
        markRecentlyChecked(cleanId);
        scheduleFlush();
        return;
    }
    if (priorityQueue.has(cleanId) || pendingQueue.has(cleanId)) {
        markRecentlyChecked(cleanId);
        return;
    }

    pendingQueue.add(cleanId);
    markRecentlyChecked(cleanId);
    scheduleFlush();
}

export function enqueueEncryptedBadgeLookup(userId: string, force = false, priority = false): void {
    if (!force && !priority && recentlyCheckedIds.has(userId)) return;
    if (!isConfigured()) return;
    const cleanId = normalizeSnowflake(userId);
    if (!cleanId) return;
    enqueueNormalizedBadgeLookup(cleanId, force, priority);
}

export function getEncryptedCustomBadgesSync(userId: string): EncryptedBadgeRecord[] {
    const cleanId = recentlyCheckedIds.has(userId) ? userId : normalizeSnowflake(userId);
    if (!cleanId) return [];
    const cached = decryptedCache.get(cleanId);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.badges;
    }
    enqueueNormalizedBadgeLookup(cleanId);
    return cached?.badges ?? [];
}

export function getCachedEncryptedCustomBadges(userId: string): EncryptedBadgeRecord[] {
    const cleanId = normalizeSnowflake(userId);
    if (!cleanId) return [];
    const cached = decryptedCache.get(cleanId)?.badges ?? badgesMirrorTarget[cleanId];
    return Array.isArray(cached) ? cached.map(badge => ({ ...badge })) : [];
}

export function syncCachedCustomBadgeOrder(userId: string, orderedBadges: EncryptedBadgeRecord[]): void {
    const cleanId = normalizeSnowflake(userId);
    if (!cleanId) return;
    const cached = decryptedCache.get(cleanId);
    const copies = orderedBadges.map(badge => ({ ...badge }));
    if (cached) {
        decryptedCache.set(cleanId, { badges: copies, expiresAt: cached.expiresAt });
    }
    if (copies.length > 0) {
        badgesMirrorTarget[cleanId] = copies.map(badge => ({ ...badge }));
    }
}

export async function warmUpEncryptedBadges(initialUserId?: string): Promise<void> {
    if (!isConfigured()) return;
    const { signal } = lifecycleController;
    await ensureBadgeSession();
    if (signal.aborted) return;
    if (initialUserId && isValidSnowflake(initialUserId)) {
        enqueueEncryptedBadgeLookup(initialUserId, false, true);
    }
}

export async function refetchEncryptedBadges(currentUserId?: string): Promise<boolean> {
    const { signal } = lifecycleController;
    if (signal.aborted) return false;
    consecutiveFailures = 0;
    circuitBackoffUntil = 0;
    const session = await ensureBadgeSession(true, true);
    if (signal.aborted || !session) return false;
    const visibleUserIds = Object.keys(badgesMirrorTarget);
    const interruptedUserIds = [...inFlightIds];
    badgeDataVersion++;
    priorityQueue.clear();
    pendingQueue.clear();
    inFlightIds.clear();
    decryptedCache.clear();
    clearRecentlyChecked();
    for (const key of visibleUserIds) {
        delete badgesMirrorTarget[key];
    }
    clearSyncedUserBadgeAuthorizations();
    clearSyncedProfileCosmetics();
    updateListener?.();
    if (currentUserId && isValidSnowflake(currentUserId)) {
        enqueueEncryptedBadgeLookup(currentUserId, true, true);
    }
    for (const userId of interruptedUserIds) {
        if (userId !== currentUserId) {
            enqueueEncryptedBadgeLookup(userId, true, true);
        }
    }
    return true;
}

export function stopEncryptedBadges(): void {
    lifecycleController.abort();
    startupFlushCancel?.();
    startupFlushCancel = null;
    activeSession?.blindTokenCache.clear();
    activeSession = null;
    sessionPromise = null;
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
        flushTimerAt = 0;
    }
    priorityQueue.clear();
    pendingQueue.clear();
    inFlightIds.clear();
    decryptedCache.clear();
    clearRecentlyChecked();
    for (const userId of Object.keys(badgesMirrorTarget)) delete badgesMirrorTarget[userId];
    updateListener = null;
}

export async function getBadgeSessionForLayouts(force = false) {
    const session = await ensureBadgeSession(force);
    if (!session) throw new Error(Date.now() < handshakeRateLimitedUntil
        ? "The Testcord badge service is busy. Wait a minute and try again."
        : "Could not connect to the Testcord badge service. Try again shortly.");
    return session;
}

export async function refreshBadgeLayoutsForUser(userId: string) {
    if (!isValidSnowflake(userId)) throw new Error("Sign in before loading your badge layout.");
    if (availableRateBudget() < 1) throw new Error("The badge service is busy. Wait a minute before refreshing again.");
    if (!await lookupUserBadgesNow(userId, true)) throw new Error("Could not refresh your shared badge layout.");
}

export async function lookupUserBadgesNow(userId: string, force = false): Promise<boolean> {
    const { signal } = lifecycleController;
    const queryVersion = badgeDataVersion;
    if (signal.aborted || !isConfigured() || !isValidSnowflake(userId)) return false;
    const cleanId = userId.trim();
    if (!force) {
        const cached = decryptedCache.get(cleanId);
        if (cached && Date.now() < cached.expiresAt) return true;
    }
    if (availableRateBudget() < 1) return false;
    const session = await ensureBadgeSession(false, force);
    if (signal.aborted || queryVersion !== badgeDataVersion || !session || availableRateBudget() < 1) return false;
    priorityQueue.delete(cleanId);
    pendingQueue.delete(cleanId);
    inFlightIds.add(cleanId);
    recentLookupTimestamps.push(Date.now());
    try {
        return await executeQueryBatch([cleanId], session, true, signal, queryVersion);
    } catch (err) {
        if (!signal.aborted) {
            recordFailure();
            logger.debug("Interactive badge lookup failed:", err);
        }
        return false;
    } finally {
        inFlightIds.delete(cleanId);
    }
}
