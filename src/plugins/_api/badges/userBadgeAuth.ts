/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { AuthenticationStore, UserProfileStore, UserStore } from "@webpack/common";

import {
    base64UrlToBytes,
    computeClientBlindToken,
    decryptUserBadgeAuthBlob,
    isValidSnowflake,
    randomNonceHex,
    sealClientEnvelope,
    toBufferSource,
    type VerifiedUserBadgeRecord
} from "./badgeCrypto";
import {
    enqueueEncryptedBadgeLookup,
    getBadgeSessionForLayouts,
    lookupUserBadgesNow,
    TESTCORD_BADGE_API_BASE,
    TESTCORD_BADGE_SERVER_PUB_KEY
} from "./encryptedBadges";
import { forgetOwnerSession, getOwnerToken, rememberOwnerSession } from "./ownerSessions";

export interface UserBadgeOAuthStart {
    clientId: string;
    redirectUri: string;
    scopes: string[];
    state: string;
    ticket: string;
}

export interface UserBadgeAuthFinishResult {
    clientBlindToken: string;
    authorization: string;
    ownerToken: string;
    ownerExpiresAt?: number;
    expiresAt?: number;
    testcordUser: boolean;
    og: boolean;
    authorizedAt: string;
}

const logger = new Logger("BadgeAPI#UserAuth");
const MAX_SYNCED_AUTH_ENTRIES = 2000;

const syncedAuthorizations = new Map<string, VerifiedUserBadgeRecord>();
const subscribers = new Set<() => void>();

let updateListener: () => void = () => UserProfileStore?.emitChange?.();
let controller = new AbortController();

export function getRealAccountId(): string {
    return AuthenticationStore?.getId?.() ?? UserStore?.getCurrentUser?.()?.id ?? "";
}

export function subscribeUserBadgeAuth(listener: () => void): () => void {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
}

export function emitUserBadgeAuthChange(): void {
    try {
        updateListener();
    } catch {
        // ignore listener errors
    }
    for (const listener of subscribers) {
        try {
            listener();
        } catch {
            // ignore UI subscriber errors
        }
    }
}

export function getVerifiedUserBadgeAuth(userId: string): VerifiedUserBadgeRecord | undefined {
    if (!isValidSnowflake(userId)) return undefined;
    return syncedAuthorizations.get(userId.trim());
}

export function isVerifiedTestcordUser(userId: string): boolean {
    if (!isValidSnowflake(userId)) return false;
    const cleanId = userId.trim();
    enqueueEncryptedBadgeLookup(cleanId);
    return syncedAuthorizations.get(cleanId)?.testcordUser === true;
}

export function isVerifiedTestcordOG(userId: string): boolean {
    if (!isValidSnowflake(userId)) return false;
    const cleanId = userId.trim();
    enqueueEncryptedBadgeLookup(cleanId);
    const record = syncedAuthorizations.get(cleanId);
    return record?.testcordUser === true && record.og === true;
}

export async function acceptSyncedUserBadgeAuth(
    userId: string,
    blobB64: string | undefined,
    key: Uint8Array
): Promise<void> {
    if (!isValidSnowflake(userId)) return;
    const cleanId = userId.trim();
    if (!blobB64) {
        syncedAuthorizations.delete(cleanId);
        return;
    }

    try {
        const record = await decryptUserBadgeAuthBlob(cleanId, base64UrlToBytes(blobB64), key);
        if (record.testcordUser) {
            if (syncedAuthorizations.size >= MAX_SYNCED_AUTH_ENTRIES && !syncedAuthorizations.has(cleanId)) {
                const oldest = syncedAuthorizations.keys().next().value;
                if (oldest) syncedAuthorizations.delete(oldest);
            }
            syncedAuthorizations.set(cleanId, record);
        } else {
            syncedAuthorizations.delete(cleanId);
        }
    } catch {
        syncedAuthorizations.delete(cleanId);
        logger.debug("Ignoring an invalid user badge authorization blob.");
    }
}

export function clearSyncedUserBadgeAuthorizations(): void {
    syncedAuthorizations.clear();
}

export async function lookupVerifiedTestcordUser(
    userId: string,
    force = false
): Promise<VerifiedUserBadgeRecord | null> {
    if (!isValidSnowflake(userId)) return null;
    const cleanId = userId.trim();
    await lookupUserBadgesNow(cleanId, force);
    emitUserBadgeAuthChange();
    return syncedAuthorizations.get(cleanId) ?? null;
}

export function hasUserBadgeAuthOwnerToken(userId: string): boolean {
    return getUserBadgeOwnerToken(userId) !== null;
}

export function getUserBadgeOwnerToken(userId: string): string | null {
    return getOwnerToken("user-badge-owner", userId);
}

export async function sendUserBadgeAuthRequest<T>(
    path: string,
    payload: { ownerToken?: string; [key: string]: unknown; },
    retry = true,
    ownerId = getRealAccountId()
): Promise<T> {
    const session = await getBadgeSessionForLayouts();
    const sealed = await sealClientEnvelope(
        base64UrlToBytes(TESTCORD_BADGE_SERVER_PUB_KEY),
        path,
        { ...payload, ts: Date.now(), nonce: randomNonceHex() }
    );
    let response: Response;
    try {
        response = await fetch(TESTCORD_BADGE_API_BASE + path, {
            method: "POST",
            headers: {
                "Content-Type": "application/octet-stream",
                "X-Session-Token": session.sessionToken
            },
            body: toBufferSource(sealed.wireBytes),
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
        });
    } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") {
            throw new Error("Timed out talking to the badge server. Try again in a bit.");
        }
        throw new Error("Couldn't reach api.testcord.dev. The badge server may still be updating or offline.");
    }

    if (response.status === 403 && retry) {
        await getBadgeSessionForLayouts(true);
        return sendUserBadgeAuthRequest(path, payload, false, ownerId);
    }
    if ((response.status === 401 || response.status === 403) && payload.ownerToken) {
        await forgetOwnerSession("user-badge-owner", ownerId, payload.ownerToken);
    }
    if (response.status === 404) {
        throw new Error("The badge server hasn't been updated with bot auth yet.");
    }
    if (response.status === 503) {
        throw new Error("Bot auth isn't configured on the server yet.");
    }
    if (response.status === 429) {
        throw new Error("Too many requests. Wait a minute and try again.");
    }
    if (!response.ok) {
        throw new Error("Couldn't verify your Discord account. Try again.");
    }
    return sealed.openResponse<T>(new Uint8Array(await response.arrayBuffer()));
}

export async function startUserBadgeOAuth(): Promise<UserBadgeOAuthStart> {
    return sendUserBadgeAuthRequest<UserBadgeOAuthStart>("/v1/badges/auth/start", {});
}

export async function finishUserBadgeAuthorization(
    userId: string,
    start: UserBadgeOAuthStart,
    location: string
): Promise<VerifiedUserBadgeRecord> {
    const { signal } = controller;
    const url = new URL(location);
    const expected = new URL(start.redirectUri);
    const code = url.searchParams.get("code");
    if (
        url.origin !== expected.origin ||
        url.pathname !== expected.pathname ||
        url.searchParams.get("state") !== start.state ||
        !code
    ) {
        throw new Error("Discord sent back an unexpected auth response.");
    }

    const result = await sendUserBadgeAuthRequest<UserBadgeAuthFinishResult>(
        "/v1/badges/auth/finish",
        { code, ticket: start.ticket, state: start.state },
        false
    );

    const session = await getBadgeSessionForLayouts();
    const expectedBlindToken = await computeClientBlindToken(userId, session.clientBlindSalt);
    if (signal.aborted || userId !== getRealAccountId() || result.clientBlindToken !== expectedBlindToken) {
        throw new Error("You authorized a different Discord account. Switch to your real account and try again.");
    }

    const record = await decryptUserBadgeAuthBlob(
        userId,
        base64UrlToBytes(result.authorization),
        session.badgeClientKey
    );

    const tokenExpiresAt = result.ownerExpiresAt ?? result.expiresAt ?? (Date.now() + 3_600_000);
    if (signal.aborted || userId !== getRealAccountId()) throw new Error("Your Discord account changed. Try authorizing again.");
    await rememberOwnerSession("user-badge-owner", userId, result.ownerToken, tokenExpiresAt);
    if (record.testcordUser) {
        syncedAuthorizations.set(userId, record);
    } else {
        syncedAuthorizations.delete(userId);
    }
    emitUserBadgeAuthChange();
    return record;
}

export async function revokeUserBadgeAuthorization(userId: string): Promise<void> {
    const ownerToken = getUserBadgeOwnerToken(userId);
    if (!ownerToken) {
        throw new Error("Authorize your real Discord account first.");
    }

    await sendUserBadgeAuthRequest<{ ok: boolean }>(
        "/v1/badges/auth/revoke",
        { ownerToken }, true, userId
    );
    await forgetOwnerSession("user-badge-owner", userId, ownerToken);

    syncedAuthorizations.delete(userId);
    emitUserBadgeAuthChange();
}

export function startUserBadgeAuth(onChange: () => void): void {
    controller = new AbortController();
    updateListener = onChange;
}

export function stopUserBadgeAuth(): void {
    controller.abort();
    syncedAuthorizations.clear();
    updateListener = () => UserProfileStore?.emitChange?.();
    emitUserBadgeAuthChange();
}
