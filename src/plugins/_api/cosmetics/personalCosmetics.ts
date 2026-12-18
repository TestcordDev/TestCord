/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PlainSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import { AuthenticationStore, DisplayProfileUtils, GuildMemberStore, UserProfileStore, UserStore } from "@webpack/common";

import {
    base64UrlToBytes,
    bytesToBase64Url,
    decryptProfileCosmeticsBlob,
    encryptProfileCosmeticsBlob,
    isValidSnowflake,
    normalizeSnowflake,
    randomNonceHex,
    sealClientEnvelope,
    toBufferSource
} from "../badges/badgeCrypto";
import {
    enqueueNormalizedBadgeLookup,
    getBadgeSessionForLayouts,
    isRecentlyCheckedBadgeId,
    refreshBadgeLayoutsForUser,
    TESTCORD_BADGE_API_BASE,
    TESTCORD_BADGE_SERVER_PUB_KEY
} from "../badges/encryptedBadges";
import { forgetOwnerSession } from "../badges/ownerSessions";
import { getLayoutOwnerToken } from "../badges/personalLayouts";
import { getRealAccountId, getUserBadgeOwnerToken } from "../badges/userBadgeAuth";
import {
    type DetectedLocalCosmetics,
    detectLocalCosmeticsFromInputs,
    isAnyRasterDataUrl,
    MAX_INLINE_DATA_URL_LENGTH,
    parsePersonalCosmetics,
    type PersonalProfileCosmetics,
    safeRasterDataUrl,
    type SharedNameStyle,
} from "./cosmeticsModel";

export type { DetectedLocalCosmetics };

const logger = new Logger("CosmeticsAPI#Personal");
const MAX_SYNCED_ENTRIES = 2000;
const TARGET_INLINE_BANNER_LENGTH = 10_500;
const MIN_INLINE_BANNER_BUDGET = 3_000;
const SAFE_COSMETICS_JSON_BUDGET = 14_500;

export interface SyncedCosmeticsEntry {
    cosmetics: PersonalProfileCosmetics;
    revision: number;
}

interface SharedCosmeticsView {
    cosmetics?: PersonalProfileCosmetics;
    nameStyle?: SharedNameStyle;
}

interface CachedCosmeticsEntry extends SyncedCosmeticsEntry {
    bothView: SharedCosmeticsView;
    cosmeticsOnlyView: SharedCosmeticsView;
    nameStyleOnlyView?: SharedCosmeticsView;
}

function createCachedCosmeticsEntry(cosmetics: PersonalProfileCosmetics, revision: number): CachedCosmeticsEntry {
    const { nameStyle } = cosmetics;
    return {
        cosmetics,
        revision,
        bothView: { cosmetics, nameStyle },
        cosmeticsOnlyView: { cosmetics, nameStyle: undefined },
        nameStyleOnlyView: nameStyle ? { cosmetics: undefined, nameStyle } : undefined,
    };
}

const syncedCosmetics = new Map<string, CachedCosmeticsEntry>();
const subscribers = new Set<() => void>();

let updateListener: () => void = () => {
    try {
        UserProfileStore?.emitChange?.();
        UserStore?.emitChange?.();
        GuildMemberStore?.emitChange?.();
    } catch {
        // ignore store emit failures during shutdown
    }
};
let controller = new AbortController();
let scheduledEmitRaf: number | null = null;
let scheduledEmitTimer: ReturnType<typeof setTimeout> | null = null;

function cancelScheduledCosmeticsEmit(): void {
    if (scheduledEmitRaf !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(scheduledEmitRaf);
        scheduledEmitRaf = null;
    }
    if (scheduledEmitTimer !== null) {
        clearTimeout(scheduledEmitTimer);
        scheduledEmitTimer = null;
    }
}

function scheduleCosmeticsEmit(): void {
    if (scheduledEmitRaf !== null || scheduledEmitTimer !== null) return;
    if (typeof requestAnimationFrame === "function") {
        scheduledEmitRaf = requestAnimationFrame(() => {
            scheduledEmitRaf = null;
            emitCosmeticsChange();
        });
    } else {
        scheduledEmitTimer = setTimeout(() => {
            scheduledEmitTimer = null;
            emitCosmeticsChange();
        }, 0);
    }
}

export function getCosmeticsOwnerId(): string {
    return getRealAccountId();
}

export function getCosmeticsOwnerToken(userId: string): string | null {
    return getLayoutOwnerToken(userId) ?? getUserBadgeOwnerToken(userId);
}

export function hasCosmeticsAuthorization(userId: string): boolean {
    return Boolean(getCosmeticsOwnerToken(userId));
}

export function subscribeCosmetics(listener: () => void): () => void {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
}

export function emitCosmeticsChange(): void {
    cancelScheduledCosmeticsEmit();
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

export function getSyncedProfileCosmetics(userId: string): SyncedCosmeticsEntry | undefined {
    if (!isValidSnowflake(userId)) return undefined;
    return syncedCosmetics.get(userId.trim());
}

export function clearSyncedProfileCosmetics(): void {
    syncedCosmetics.clear();
    emitCosmeticsChange();
}

export async function acceptSyncedProfileCosmetics(
    userId: string,
    record: { payload: string; revision: number; } | undefined,
    key: Uint8Array
): Promise<void> {
    if (!isValidSnowflake(userId)) return;
    const cleanId = userId.trim();
    if (!record) {
        if (syncedCosmetics.delete(cleanId)) {
            scheduleCosmeticsEmit();
        }
        return;
    }

    try {
        if (!Number.isSafeInteger(record.revision) || record.revision < 1) return;
        const decrypted = await decryptProfileCosmeticsBlob(cleanId, base64UrlToBytes(record.payload), key);
        const parsed = parsePersonalCosmetics(decrypted);
        if (parsed) {
            if (syncedCosmetics.size >= MAX_SYNCED_ENTRIES && !syncedCosmetics.has(cleanId)) {
                const oldest = syncedCosmetics.keys().next().value;
                if (oldest) syncedCosmetics.delete(oldest);
            }
            syncedCosmetics.set(cleanId, createCachedCosmeticsEntry(parsed, record.revision));
            scheduleCosmeticsEmit();
        } else if (syncedCosmetics.delete(cleanId)) {
            scheduleCosmeticsEmit();
        }
    } catch {
        if (syncedCosmetics.delete(cleanId)) {
            scheduleCosmeticsEmit();
        }
        logger.debug("Ignoring an invalid shared profile cosmetics record.");
    }
}

let cachedCurrentUserId: string | undefined;
let currentUserIdValid = false;
let cachedRealAccountId = "";
let realAccountIdValid = false;
let userStoreListenerAttached = false;
let authStoreListenerAttached = false;

function invalidateAccountIds(): void {
    currentUserIdValid = false;
    realAccountIdValid = false;
}

function getCachedCurrentUserId(): string | undefined {
    if (!userStoreListenerAttached) {
        return UserStore?.getCurrentUser?.()?.id;
    }
    if (!currentUserIdValid) {
        cachedCurrentUserId = UserStore?.getCurrentUser?.()?.id;
        currentUserIdValid = true;
    }
    return cachedCurrentUserId;
}

function getCachedRealAccountId(): string {
    if (!authStoreListenerAttached) {
        return getRealAccountId();
    }
    if (!realAccountIdValid) {
        cachedRealAccountId = getRealAccountId();
        realAccountIdValid = true;
    }
    return cachedRealAccountId;
}

function isSelfAccount(userId: string): boolean {
    const realId = getCachedRealAccountId();
    if (realId && userId === realId) return true;
    const currentId = getCachedCurrentUserId();
    return Boolean(currentId && userId === currentId);
}

function resolveLookupId(userId: string): string | null {
    if (isRecentlyCheckedBadgeId(userId)) {
        return isSelfAccount(userId) ? null : userId;
    }
    const cleanId = normalizeSnowflake(userId);
    if (!cleanId || isSelfAccount(cleanId)) return null;
    enqueueNormalizedBadgeLookup(cleanId);
    return cleanId;
}

export function getVisibleSharedCosmetics(userId: string | null | undefined): PersonalProfileCosmetics | undefined {
    const helperSettings = PlainSettings.plugins.TestcordHelper;
    if (!userId || helperSettings?.showTestcordProfileCustomizations === false || helperSettings?.showSharedProfileCosmetics === false) return undefined;
    const cleanId = resolveLookupId(userId);
    if (!cleanId || syncedCosmetics.size === 0) return undefined;
    return syncedCosmetics.get(cleanId)?.cosmetics;
}

export function getVisibleSharedNameStyle(userId: string | null | undefined): SharedNameStyle | undefined {
    const helperSettings = PlainSettings.plugins.TestcordHelper;
    if (!userId || helperSettings?.showTestcordProfileCustomizations === false || helperSettings?.showSharedNameStyles === false) return undefined;
    const cleanId = resolveLookupId(userId);
    if (!cleanId || syncedCosmetics.size === 0) return undefined;
    return syncedCosmetics.get(cleanId)?.cosmetics.nameStyle;
}

export function getVisibleSharedCosmeticsAndNameStyle(
    userId: string | null | undefined
): { cosmetics?: PersonalProfileCosmetics; nameStyle?: SharedNameStyle; } | undefined {
    if (!userId) return undefined;
    const helperSettings = PlainSettings.plugins.TestcordHelper;
    const showCustomizations = helperSettings?.showTestcordProfileCustomizations !== false;
    const showCosmetics = showCustomizations && helperSettings?.showSharedProfileCosmetics !== false;
    const showNameStyles = showCustomizations && helperSettings?.showSharedNameStyles !== false;
    if (!showCosmetics && !showNameStyles) return undefined;
    const cleanId = resolveLookupId(userId);
    if (!cleanId || syncedCosmetics.size === 0) return undefined;
    const entry = syncedCosmetics.get(cleanId);
    if (!entry) return undefined;
    if (showCosmetics) {
        return showNameStyles ? entry.bothView : entry.cosmeticsOnlyView;
    }
    return entry.nameStyleOnlyView;
}

async function sendCosmeticsRequest<T>(userId: string, path: string, payload: { ownerToken: string; [key: string]: unknown; }, retry = true): Promise<T> {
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
                "X-Session-Token": session.sessionToken,
            },
            body: toBufferSource(sealed.wireBytes),
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        });
    } catch (error) {
        if (error instanceof DOMException && error.name === "TimeoutError") {
            throw new Error("Timed out talking to the Testcord API. Try again shortly.");
        }
        throw new Error("Could not reach api.testcord.dev for profile cosmetics (the API server or nginx proxy may need to be updated/deployed).");
    }

    if (response.status === 403 && retry) {
        await getBadgeSessionForLayouts(true);
        return sendCosmeticsRequest(userId, path, payload, false);
    }
    if (response.status === 401 || response.status === 403) {
        await Promise.all([
            forgetOwnerSession("layout-owner", userId, payload.ownerToken),
            forgetOwnerSession("user-badge-owner", userId, payload.ownerToken),
        ]);
        throw new Error("Testcord rejected your sharing authorization. Authorize your Discord account and try again.");
    }
    if (response.status === 404) {
        throw new Error("The Testcord API server has not been deployed with profile cosmetics endpoints yet.");
    }
    if (response.status === 409) {
        throw new Error("Your shared cosmetics changed on another device. Click 'Sync from Server' and try again.");
    }
    if (response.status === 413) {
        throw new Error("Your selected cosmetics payload is too large for the server limit. Try using an HTTPS banner URL or disabling an item.");
    }
    if (response.status === 429) {
        throw new Error("Too many cosmetics updates. Wait a minute and try again.");
    }
    if (response.status === 503) {
        throw new Error("Profile cosmetics sharing is not enabled on the server yet.");
    }
    if (!response.ok) {
        throw new Error("Could not update your shared cosmetics. Please authorize your Discord account again.");
    }

    return sealed.openResponse<T>(new Uint8Array(await response.arrayBuffer()));
}

export async function compressBannerDataUrl(
    dataUrl: string,
    maxLength = TARGET_INLINE_BANNER_LENGTH
): Promise<string> {
    const cap = Math.min(Math.max(MIN_INLINE_BANNER_BUDGET, maxLength), MAX_INLINE_DATA_URL_LENGTH);
    const alreadyCompact = safeRasterDataUrl(dataUrl, cap);
    if (alreadyCompact) return alreadyCompact;

    if (!isAnyRasterDataUrl(dataUrl)) {
        throw new Error("Unsupported local banner image format. Use PNG, JPEG, WebP, or GIF.");
    }
    if (typeof document === "undefined" || typeof Image === "undefined") {
        throw new Error("Uploaded local banner is too large to share without browser image compression.");
    }

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("Could not decode your uploaded banner image."));
        image.src = dataUrl;
    });

    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;
    if (!naturalWidth || !naturalHeight) {
        throw new Error("Uploaded banner image has invalid dimensions.");
    }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        throw new Error("Could not initialize canvas to compress your uploaded banner.");
    }

    const maxWidths = [600, 480, 384, 320, 256, 200];
    const formats: Array<{ mime: string; qualities: number[]; }> = [
        { mime: "image/webp", qualities: [0.78, 0.65, 0.52, 0.4, 0.3] },
        { mime: "image/jpeg", qualities: [0.75, 0.6, 0.48, 0.36, 0.25] },
    ];

    for (const maxWidth of maxWidths) {
        const scale = Math.min(1, maxWidth / naturalWidth);
        const width = Math.max(1, Math.round(naturalWidth * scale));
        const height = Math.max(1, Math.round(naturalHeight * scale));
        canvas.width = width;
        canvas.height = height;
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        for (const { mime, qualities } of formats) {
            for (const quality of qualities) {
                const encoded = canvas.toDataURL(mime, quality);
                const valid = safeRasterDataUrl(encoded, cap);
                if (valid) return valid;
            }
        }
    }

    throw new Error("Uploaded banner image is too detailed to fit inside the encrypted Testcord payload. Try a simpler image or an HTTPS banner URL.");
}

export async function publishProfileCosmetics(
    userId: string,
    cosmetics: PersonalProfileCosmetics,
    expectedRevision: number,
    pendingBannerDataUrl?: string
): Promise<number> {
    const ownerToken = getCosmeticsOwnerToken(userId);
    if (userId !== getCosmeticsOwnerId() || !ownerToken) {
        throw new Error("Authorize your real Discord account before sharing cosmetics.");
    }

    const working: PersonalProfileCosmetics = { ...cosmetics };
    const inlineBannerSource = pendingBannerDataUrl
        ?? (typeof working.banner === "string" && working.banner.startsWith("data:") ? working.banner : undefined);

    if (inlineBannerSource) {
        const withoutBanner = { ...working };
        delete withoutBanner.banner;
        const baseBytes = new TextEncoder().encode(JSON.stringify(withoutBanner)).byteLength;
        const bannerBudget = Math.min(
            TARGET_INLINE_BANNER_LENGTH,
            Math.max(MIN_INLINE_BANNER_BUDGET, SAFE_COSMETICS_JSON_BUDGET - baseBytes)
        );
        working.banner = await compressBannerDataUrl(inlineBannerSource, bannerBudget);
    }

    const parsed = parsePersonalCosmetics(working);
    if (!parsed) {
        throw new Error("Select at least one valid shareable cosmetic before sharing.");
    }

    const session = await getBadgeSessionForLayouts();
    const blob = await encryptProfileCosmeticsBlob(userId, parsed, session.badgeClientKey);
    const result = await sendCosmeticsRequest<{ ok: boolean; revision: number; }>(
        userId,
        "/v1/badges/cosmetics/save",
        {
            ownerToken,
            encryptedPayload: bytesToBase64Url(blob),
            expectedRevision,
        }
    );

    syncedCosmetics.set(userId, createCachedCosmeticsEntry(parsed, result.revision));
    emitCosmeticsChange();
    return result.revision;
}

export async function deleteSharedProfileCosmetics(userId: string, expectedRevision: number): Promise<void> {
    const ownerToken = getCosmeticsOwnerToken(userId);
    if (userId !== getCosmeticsOwnerId() || !ownerToken) {
        throw new Error("Authorize your real Discord account before removing your shared cosmetics.");
    }
    if (expectedRevision <= 0) return;

    await sendCosmeticsRequest<{ ok: boolean; }>(
        userId,
        "/v1/badges/cosmetics/delete",
        {
            ownerToken,
            expectedRevision,
        }
    );

    syncedCosmetics.delete(userId);
    emitCosmeticsChange();
}

export async function refreshProfileCosmeticsForUser(userId: string): Promise<void> {
    await refreshBadgeLayoutsForUser(userId);
    emitCosmeticsChange();
}

function getUsrbgBannerUrl(userId: string): string | undefined {
    if (!userId || !PlainSettings.plugins.USRBG?.enabled) return undefined;
    try {
        const plugin = (globalThis as any).Vencord?.Plugins?.plugins?.USRBG;
        const url = typeof plugin?.getImageUrl === "function" ? plugin.getImageUrl(userId) : undefined;
        return typeof url === "string" && url.trim() ? url.trim() : undefined;
    } catch {
        return undefined;
    }
}

export function detectLocalCosmetics(): DetectedLocalCosmetics {
    const realAccountId = getCosmeticsOwnerId();
    const currentUser = UserStore?.getCurrentUser?.() as any;
    const effectiveUserId = currentUser?.id || realAccountId;

    const effectiveProfile: any = (realAccountId ? UserProfileStore?.getUserProfile?.(realAccountId) : undefined)
        ?? (effectiveUserId ? UserProfileStore?.getUserProfile?.(effectiveUserId) : undefined);
    const effectiveUser: any = (realAccountId ? UserStore?.getUser?.(realAccountId) : undefined) ?? currentUser;
    const profileId = realAccountId || effectiveUserId;
    const displayProfile = profileId ? DisplayProfileUtils.getDisplayProfile?.(profileId) : undefined;

    return detectLocalCosmeticsFromInputs({
        realAccountId,
        currentUser,
        effectiveUser,
        effectiveProfile,
        displayProfile: {
            themeColors: displayProfile?.getPreviewThemeColors(undefined) ?? displayProfile?.themeColors,
            accentColor: displayProfile?.accentColor,
        },
        plugins: PlainSettings.plugins as Record<string, Record<string, any> | undefined>,
        usrbgBannerUrl: getUsrbgBannerUrl(realAccountId),
    });
}

export function startPersonalCosmetics(onChange: () => void): void {
    controller = new AbortController();
    updateListener = onChange;
    currentUserIdValid = false;
    realAccountIdValid = false;
    if (!userStoreListenerAttached && typeof UserStore?.addChangeListener === "function") {
        try {
            UserStore.addChangeListener(invalidateAccountIds);
            userStoreListenerAttached = true;
        } catch {
            // ignore if store isn't ready
        }
    }
    if (!authStoreListenerAttached && typeof AuthenticationStore?.addChangeListener === "function") {
        try {
            AuthenticationStore.addChangeListener(invalidateAccountIds);
            authStoreListenerAttached = true;
        } catch {
            // ignore if store isn't ready
        }
    }
}

export function stopPersonalCosmetics(): void {
    cancelScheduledCosmeticsEmit();
    controller.abort();
    syncedCosmetics.clear();
    currentUserIdValid = false;
    cachedCurrentUserId = undefined;
    realAccountIdValid = false;
    cachedRealAccountId = "";
    if (userStoreListenerAttached && typeof UserStore?.removeChangeListener === "function") {
        try {
            UserStore.removeChangeListener(invalidateAccountIds);
        } catch {
            // ignore
        }
    }
    userStoreListenerAttached = false;
    if (authStoreListenerAttached && typeof AuthenticationStore?.removeChangeListener === "function") {
        try {
            AuthenticationStore.removeChangeListener(invalidateAccountIds);
        } catch {
            // ignore
        }
    }
    authStoreListenerAttached = false;
    updateListener = () => {
        try {
            UserProfileStore?.emitChange?.();
            UserStore?.emitChange?.();
            GuildMemberStore?.emitChange?.();
        } catch {
            // ignore
        }
    };
}
