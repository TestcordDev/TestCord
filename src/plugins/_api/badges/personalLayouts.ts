/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ProfileBadge } from "@api/Badges";
import * as DataStore from "@api/DataStore";
import { PlainSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import { AuthenticationStore, UserProfileStore, UserStore } from "@webpack/common";

import { base64UrlToBytes, bytesToBase64Url, computeBadgeSlotHash, computeClientBlindToken, decryptBadgeLayoutBlob, encryptBadgeLayoutBlob, randomNonceHex, sealClientEnvelope, toBufferSource } from "./badgeCrypto";
import { getBadgeSessionForLayouts, getCachedEncryptedCustomBadges, syncCachedCustomBadgeOrder, TESTCORD_BADGE_API_BASE, TESTCORD_BADGE_SERVER_PUB_KEY } from "./encryptedBadges";
import { parsePersonalBadgeLayout, type PersonalBadgeLayout, type SharedCosmeticBadge } from "./layoutModel";
import { forgetOwnerSession, getOwnerToken, rememberOwnerSession } from "./ownerSessions";

const logger = new Logger("BadgeAPI#PersonalLayouts");
const localLayouts = new Map<string, PersonalBadgeLayout>();
const syncedLayouts = new Map<string, { layout: PersonalBadgeLayout; revision: number }>();
let controller = new AbortController();
let updateListener = () => UserProfileStore.emitChange();

export function getLayoutOwnerId(): string {
    return AuthenticationStore.getId();
}

export function getPersonalBadgeLayout(userId: string): PersonalBadgeLayout | undefined {
    if (userId === UserStore.getCurrentUser()?.id) userId = getLayoutOwnerId();
    return (userId === getLayoutOwnerId() ? localLayouts.get(userId) : undefined) ?? syncedLayouts.get(userId)?.layout;
}

export function getSyncedBadgeLayout(userId: string) {
    return syncedLayouts.get(userId);
}

export function emitBadgeLayoutChange() {
    updateListener();
}

export async function loadLocalBadgeLayout(userId: string) {
    try {
        const value: unknown = await DataStore.get(`BadgeAPI_layout_${userId}`);
        const layout = parsePersonalBadgeLayout(value);
        if (layout) localLayouts.set(userId, layout);
        emitBadgeLayoutChange();
    } catch {
        logger.debug("Local badge layout storage is unavailable.");
    }
}

export async function saveLocalBadgeLayout(userId: string, layout: PersonalBadgeLayout) {
    if (userId !== getLayoutOwnerId()) throw new Error("Your account changed. Reopen the badge editor.");
    const parsed = parsePersonalBadgeLayout(layout);
    if (!parsed) throw new Error("This badge layout is not valid.");
    await DataStore.set(`BadgeAPI_layout_${userId}`, parsed);
    localLayouts.set(userId, parsed);
    emitBadgeLayoutChange();
}

export async function resetLocalBadgeLayout(userId: string) {
    if (userId !== getLayoutOwnerId()) throw new Error("Your account changed. Reopen the badge editor.");
    await DataStore.del(`BadgeAPI_layout_${userId}`);
    localLayouts.delete(userId);
    emitBadgeLayoutChange();
}

export async function acceptSyncedBadgeLayout(userId: string, record: { payload: string; revision: number } | undefined, key: Uint8Array) {
    if (!record) { syncedLayouts.delete(userId); return; }
    try {
        if (!Number.isSafeInteger(record.revision) || record.revision < 1) return;
        const layout = parsePersonalBadgeLayout(await decryptBadgeLayoutBlob(userId, base64UrlToBytes(record.payload), key));
        if (layout) {
            if (syncedLayouts.size >= 2000 && !syncedLayouts.has(userId)) {
                const oldest = syncedLayouts.keys().next().value;
                if (oldest) syncedLayouts.delete(oldest);
            }
            syncedLayouts.set(userId, { layout, revision: record.revision });
        } else syncedLayouts.delete(userId);
    } catch {
        syncedLayouts.delete(userId);
        logger.debug("Ignoring an invalid shared badge layout.");
    }
}

export class LayoutAuthorizationUnavailable extends Error {}

export async function sendPersonalLayoutRequest<T>(path: string, payload: { ownerToken?: string; [key: string]: unknown; }, retry = true, ownerId = getLayoutOwnerId()): Promise<T> {
    const session = await getBadgeSessionForLayouts();
    const sealed = await sealClientEnvelope(base64UrlToBytes(TESTCORD_BADGE_SERVER_PUB_KEY), path, { ...payload, ts: Date.now(), nonce: randomNonceHex() });
    const response = await fetch(TESTCORD_BADGE_API_BASE + path, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Session-Token": session.sessionToken },
        body: toBufferSource(sealed.wireBytes), cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
    });
    if (response.status === 403 && retry) {
        await getBadgeSessionForLayouts(true);
        return sendPersonalLayoutRequest(path, payload, false, ownerId);
    }
    if ((response.status === 401 || response.status === 403) && payload.ownerToken) {
        await forgetOwnerSession("layout-owner", ownerId, payload.ownerToken);
    }
    if (response.status === 429) throw new Error("The Testcord badge service is busy. Wait a minute and try again.");
    if (path === "/v1/badges/layouts/auth/start") {
        if (response.status === 404 || response.status === 503) throw new LayoutAuthorizationUnavailable("Badge layout authorization is not available on the Testcord server.");
        if (response.status === 403) throw new Error("Testcord could not start Discord authorization. Wait a minute and try again.");
    }
    if (response.status === 409) throw new Error("Your shared layout changed on another device. Reopen the editor and load the synced layout before sharing again.");
    if (response.status === 503) throw new Error("Personal badge sharing has not been configured on the server yet. You can still save your order locally.");
    if (!response.ok) throw new Error("Could not save or verify your badge layout. Please authorize again.");
    return sealed.openResponse<T>(new Uint8Array(await response.arrayBuffer()));
}

export interface LayoutOAuthStart { clientId: string; redirectUri: string; state: string; ticket: string }

export function hasLayoutAuthorization(userId: string): boolean {
    return getLayoutOwnerToken(userId) !== null;
}

export function getLayoutOwnerToken(userId: string): string | null {
    return getOwnerToken("layout-owner", userId);
}

export async function finishLayoutAuthorization(userId: string, start: LayoutOAuthStart, location: string) {
    const { signal } = controller;
    const url = new URL(location);
    const expected = new URL(start.redirectUri);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.searchParams.get("state") !== start.state || !url.searchParams.get("code")) throw new Error("Discord returned an unexpected authorization response.");
    const result = await sendPersonalLayoutRequest<{ ownerToken: string; expiresAt: number; clientBlindToken: string }>("/v1/badges/layouts/auth/finish", { code: url.searchParams.get("code"), ticket: start.ticket, state: start.state }, false);
    const session = await getBadgeSessionForLayouts();
    const expectedBlindToken = await computeClientBlindToken(userId, session.clientBlindSalt);
    if (signal.aborted || userId !== getLayoutOwnerId() || result.clientBlindToken !== expectedBlindToken) throw new Error("Discord authorized a different account. Reopen the editor on your real account.");
    await rememberOwnerSession("layout-owner", userId, result.ownerToken, result.expiresAt);
}

function customBadgeLayoutKey(tooltip: string, badge: string): string {
    return `profile:external_badge_${encodeURIComponent(JSON.stringify([tooltip, badge]))}`;
}

export async function publishBadgeLayout(userId: string, layout: PersonalBadgeLayout, expectedRevision: number) {
    const ownerToken = getLayoutOwnerToken(userId);
    if (!ownerToken) throw new Error("Authorize your real Discord account before sharing badges.");
    const parsed = parsePersonalBadgeLayout(layout);
    if (!parsed) throw new Error("Some cosmetic badges cannot be shared. Their images must use a supported HTTPS badge host.");
    const session = await getBadgeSessionForLayouts();
    const payload = await encryptBadgeLayoutBlob(userId, parsed, session.badgeClientKey);
    const cachedCustomBadges = typeof getCachedEncryptedCustomBadges === "function" ? getCachedEncryptedCustomBadges(userId) : [];
    const rankByKey = new Map<string, number>();
    parsed.order.forEach((key, index) => {
        if (!rankByKey.has(key)) rankByKey.set(key, index);
    });
    const orderedCustomBadges = cachedCustomBadges
        .map((badge, index) => ({
            badge,
            rank: rankByKey.get(customBadgeLayoutKey(badge.tooltip, badge.badge)) ?? parsed.order.length,
            index,
        }))
        .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
        .map(entry => entry.badge);
    const seenSlots = new Set<string>();
    const customBadgeSlotHashes: string[] = [];
    for (const badge of orderedCustomBadges) {
        const slotHash = bytesToBase64Url(await computeBadgeSlotHash(userId, `${badge.tooltip}:${badge.badge}`, session.badgeClientKey));
        if (!seenSlots.has(slotHash)) {
            seenSlots.add(slotHash);
            customBadgeSlotHashes.push(slotHash);
        }
    }
    const result = await sendPersonalLayoutRequest<{ revision: number }>(
        "/v1/badges/layouts/save",
        {
            ownerToken,
            encryptedPayload: bytesToBase64Url(payload),
            expectedRevision,
            ...(customBadgeSlotHashes.length > 0 ? { customBadgeSlotHashes } : {}),
        },
        true,
        userId
    );
    syncedLayouts.set(userId, { layout: parsed, revision: result.revision });
    if (orderedCustomBadges.length > 0 && typeof syncCachedCustomBadgeOrder === "function") {
        syncCachedCustomBadgeOrder(userId, orderedCustomBadges);
    }
    await resetLocalBadgeLayout(userId);
    emitBadgeLayoutChange();
    return result.revision;
}

export async function deleteSharedBadgeLayout(userId: string, expectedRevision: number) {
    const ownerToken = getLayoutOwnerToken(userId);
    if (!ownerToken) throw new Error("Authorize your real Discord account before removing your shared layout.");
    await sendPersonalLayoutRequest("/v1/badges/layouts/delete", { ownerToken, expectedRevision }, true, userId);
    syncedLayouts.delete(userId);
    emitBadgeLayoutChange();
}

const EMPTY_SHARED_COSMETICS: SharedCosmeticBadge[] = [];
const EMPTY_SHARED_BADGES: ProfileBadge[] = [];
const sharedCosmeticBadgesCache = new WeakMap<object, ProfileBadge[]>();

export function getVisibleBadgeLayoutCosmetics(userId: string) {
    const helperSettings = PlainSettings.plugins.TestcordHelper;
    if ((helperSettings?.showSharedCosmeticBadges === false
        || helperSettings?.showTestcordProfileCustomizations === false)
        && userId !== getLayoutOwnerId() && userId !== UserStore.getCurrentUser()?.id) return EMPTY_SHARED_COSMETICS;
    return getPersonalBadgeLayout(userId)?.cosmetics ?? EMPTY_SHARED_COSMETICS;
}

export function getSharedCosmeticBadges(userId: string): ProfileBadge[] {
    const cosmetics = getVisibleBadgeLayoutCosmetics(userId);
    if (cosmetics.length === 0) return EMPTY_SHARED_BADGES;
    let cached = sharedCosmeticBadgesCache.get(cosmetics);
    if (cached) return cached;
    cached = cosmetics.map(badge => ({
        id: `tc-shared-cosmetic-${encodeURIComponent(badge.key)}`,
        layoutKey: badge.key,
        cosmetic: true,
        name: badge.name,
        description: badge.description ?? badge.name,
        detail: badge.detail,
        infoLabel: badge.infoLabel ?? "Testcord",
        rarity: badge.rarity as ProfileBadge["rarity"],
        iconSrc: badge.iconSrc,
        largeIconSrc: badge.largeIconSrc,
        obtainedAt: badge.obtainedAt,
    }));
    sharedCosmeticBadgesCache.set(cosmetics, cached);
    return cached;
}

export function startPersonalBadgeLayouts(onChange: () => void) {
    controller = new AbortController();
    updateListener = onChange;
}

export function stopPersonalBadgeLayouts() {
    controller.abort();
    localLayouts.clear();
    syncedLayouts.clear();
    updateListener = () => UserProfileStore.emitChange();
}
