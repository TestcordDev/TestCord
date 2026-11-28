/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import type { PluginNative } from "@utils/types";
import { AuthenticationStore, UserProfileStore } from "@webpack/common";

import type { OwnerScope, OwnerSession } from "./native";

const logger = new Logger("BadgeAPI#OwnerSessions");
const scopes = ["layout-owner", "user-badge-owner"] as const;
let sessions: Partial<Record<OwnerScope, OwnerSession | null>> = {};
let activeAccountId: string | undefined;
let restoring: Promise<void> | undefined;

function getNative() {
    if (IS_WEB) return;
    return VencordNative.pluginHelpers.BadgeAPI as PluginNative<typeof import("./native")> | undefined;
}

export function resetOwnerSessions(forget = false) {
    const userId = activeAccountId;
    activeAccountId = undefined;
    sessions = {};
    restoring = undefined;
    if (forget && userId) {
        for (const scope of scopes) {
            void getNative()?.forgetOwnerSession(scope, userId).catch(() => logger.debug("Could not clear saved authorization."));
        }
    }
}

export async function restoreOwnerSessions(userId: string) {
    if (!userId || userId !== AuthenticationStore.getId()) return;
    if (activeAccountId !== userId) {
        resetOwnerSessions();
        activeAccountId = userId;
    }
    const native = getNative();
    if (!native) return;
    if (restoring) return restoring;
    const missing = scopes.filter(scope => sessions[scope] === undefined);
    if (!missing.length) return;
    const request = Promise.all(missing.map(scope => native.loadOwnerSession(scope, userId).catch(() => null))).then(results => {
        if (restoring !== request || userId !== AuthenticationStore.getId()) return;
        let restored = false;
        missing.forEach((scope, index) => {
            const session = results[index];
            if (session && sessions[scope] === undefined) {
                sessions[scope] = session;
                restored = true;
            }
        });
        if (restored) UserProfileStore.emitChange();
    }).finally(() => {
        if (restoring === request) restoring = undefined;
    });
    restoring = request;
    return request;
}

export function getOwnerToken(scope: OwnerScope, userId: string): string | null {
    const session = sessions[scope];
    return activeAccountId === userId && userId === AuthenticationStore.getId() && session && session.expiresAt > Date.now() + 30_000
        ? session.token
        : null;
}

export async function rememberOwnerSession(scope: OwnerScope, userId: string, token: string, expiresAt: number) {
    if (!userId || userId !== AuthenticationStore.getId()) return;
    void restoreOwnerSessions(userId);
    sessions[scope] = { token, expiresAt };
    const native = getNative();
    if (native && !await native.saveOwnerSession(scope, userId, token, expiresAt).catch(() => false)) {
        logger.debug("Could not remember authorization. Secure storage is unavailable.");
    }
    if (activeAccountId === userId) UserProfileStore.emitChange();
}

export async function forgetOwnerSession(scope: OwnerScope, userId: string, token: string) {
    if (activeAccountId !== userId || sessions[scope]?.token !== token) return;
    sessions[scope] = null;
    await getNative()?.forgetOwnerSession(scope, userId, token).catch(() => logger.debug("Could not clear saved authorization."));
    UserProfileStore.emitChange();
}
