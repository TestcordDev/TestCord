/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { randomUUID } from "crypto";
import { type IpcMainInvokeEvent, safeStorage } from "electron";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { basename, join } from "path";

export type OwnerScope = "layout-owner" | "user-badge-owner";

export interface OwnerSession {
    token: string;
    expiresAt: number;
}

const directory = join(DATA_DIR, "badge-owner-sessions");
const tokenPattern = /^[\w-]{1,2048}\.[\w-]{43}$/;
const discordOrigins = new Set(["https://discord.com", "https://canary.discord.com", "https://ptb.discord.com"]);

function sessionPath({ senderFrame }: IpcMainInvokeEvent, scope: OwnerScope, userId: string) {
    if (!senderFrame || senderFrame.parent || !discordOrigins.has(senderFrame.origin)
        || (scope !== "layout-owner" && scope !== "user-badge-owner") || typeof userId !== "string" || !/^\d{15,22}$/.test(userId)) return;
    return join(directory, `${scope}-${userId}.enc`);
}

function canEncrypt() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform !== "linux") return true;
    const backend = safeStorage.getSelectedStorageBackend?.();
    return backend != null && backend !== "basic_text" && backend !== "unknown";
}

function readSession(path: string): OwnerSession | null {
    if (statSync(path).size > 4096) return null;
    const data = readFileSync(path);
    if (data.length > 4096) return null;
    const session: OwnerSession & { key: string; } = JSON.parse(safeStorage.decryptString(data));
    return session?.key === basename(path) && typeof session.token === "string" && tokenPattern.test(session.token) && Number.isSafeInteger(session.expiresAt)
        ? { token: session.token, expiresAt: session.expiresAt }
        : null;
}

export function loadOwnerSession(event: IpcMainInvokeEvent, scope: OwnerScope, userId: string): OwnerSession | null {
    const path = sessionPath(event, scope, userId);
    try {
        if (!path || !canEncrypt()) return null;
        const session = readSession(path);
        if (session && session.expiresAt > Date.now() + 30_000) return session;
        rmSync(path, { force: true });
    } catch {
        return null;
    }
    return null;
}

export function saveOwnerSession(event: IpcMainInvokeEvent, scope: OwnerScope, userId: string, token: string, expiresAt: number): boolean {
    const path = sessionPath(event, scope, userId);
    if (!path || typeof token !== "string" || !tokenPattern.test(token) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false;
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
        if (!canEncrypt()) return false;
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        writeFileSync(temp, safeStorage.encryptString(JSON.stringify({ key: basename(path), token, expiresAt })), { flag: "wx", mode: 0o600 });
        renameSync(temp, path);
        return true;
    } catch {
        try {
            rmSync(temp, { force: true });
        } catch {
            return false;
        }
        return false;
    }
}

export function forgetOwnerSession(event: IpcMainInvokeEvent, scope: OwnerScope, userId: string, token?: string): boolean {
    const path = sessionPath(event, scope, userId);
    try {
        if (!path || (token !== undefined && (typeof token !== "string" || !tokenPattern.test(token) || !canEncrypt() || readSession(path)?.token !== token))) return false;
        rmSync(path, { force: true });
        return true;
    } catch {
        return false;
    }
}
