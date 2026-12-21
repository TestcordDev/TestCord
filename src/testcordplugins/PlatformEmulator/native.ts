/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RendererSettings } from "@main/settings";
import { SETTINGS_DIR } from "@main/utils/constants";
import { app, type IpcMainInvokeEvent, safeStorage, session } from "electron";

import {
    applySpoofedRequestHeaders,
    type DesktopPlatform,
    isSidecarPlatform,
    normalizePlatformKey,
    normalizeTokenInput,
    type PlatformKey,
    type PlatformLoginResult,
    type PlatformValidationResult,
    resolveMainClientPlatform,
    shouldSpoofHeadersForUrl,
    type SidecarPlatform,
    type SidecarPresence,
    type SidecarStatusSnapshot,
    type SidecarTokenType,
    type VaultPlatformSummary,
} from "./profiles";
import {
    loginForPlatform as performPlatformLogin,
    SidecarGatewayClient,
    submitPlatformMfa as performPlatformMfa,
    validatePlatformToken,
} from "./sidecarGateway";

interface PlatformEmulatorSettings {
    enabled?: boolean;
    plateforme?: string;
}

interface StoredVaultRecord {
    tokenType: SidecarTokenType;
    encrypted: boolean;
    ciphertext?: string;
    token?: string;
    deviceVendorId: string;
    userId: string | null;
    username: string | null;
    globalName: string | null;
    validatedAt: number;
    scopes?: string[];
}

interface VaultFileShape {
    version: 1;
    entries: Partial<Record<SidecarPlatform, StoredVaultRecord>>;
}

function getHostPlatform(): DesktopPlatform {
    if (process.platform === "darwin") return "macos";
    if (process.platform === "linux") return "linux";
    return "windows";
}

function getConfiguredSpoofPlatform(): PlatformKey {
    const store = (RendererSettings.store.plugins as Record<string, PlatformEmulatorSettings> | undefined)?.PlatformEmulator;
    if (!store?.enabled) return "native";
    return normalizePlatformKey(store.plateforme);
}

function getVaultPath(): string {
    return join(SETTINGS_DIR, "platform-emulator-vault.json");
}

function canEncryptSecrets(): boolean {
    try {
        return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === "function" && safeStorage.isEncryptionAvailable());
    } catch {
        return false;
    }
}

function encryptSecret(plain: string): { encrypted: boolean; ciphertext?: string; token?: string; } {
    if (canEncryptSecrets()) {
        try {
            return {
                encrypted: true,
                ciphertext: safeStorage.encryptString(plain).toString("base64"),
            };
        } catch {
            // Fall through to plaintext with 0o600 permissions.
        }
    }
    return { encrypted: false, token: plain };
}

function decryptSecret(record: StoredVaultRecord): string | null {
    if (record.encrypted && record.ciphertext) {
        try {
            return safeStorage.decryptString(Buffer.from(record.ciphertext, "base64"));
        } catch {
            return null;
        }
    }
    return typeof record.token === "string" && record.token ? record.token : null;
}

function readVault(): VaultFileShape {
    try {
        const path = getVaultPath();
        if (!existsSync(path)) return { version: 1, entries: {} };
        const parsed = JSON.parse(readFileSync(path, "utf8"));
        if (parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object") {
            return { version: 1, entries: parsed.entries };
        }
    } catch { /* ignore corrupted vault */ }
    return { version: 1, entries: {} };
}

function writeVault(vault: VaultFileShape): void {
    try {
        const path = getVaultPath();
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify(vault, null, 2), { encoding: "utf8", mode: 0o600 });
    } catch { /* ignore */ }
}

function getVaultToken(platform: SidecarPlatform): { token: string; record: StoredVaultRecord; } | null {
    const vault = readVault();
    const record = vault.entries[platform];
    if (!record) return null;
    const token = decryptSecret(record);
    if (!token) return null;
    return { token, record };
}

function vaultHasPlatformToken(platform: PlatformKey): boolean {
    if (!isSidecarPlatform(platform)) return false;
    return getVaultToken(platform) !== null;
}

function saveVaultToken(
    platform: SidecarPlatform,
    token: string,
    meta: {
        tokenType: SidecarTokenType;
        deviceVendorId?: string;
        userId?: string | null;
        username?: string | null;
        globalName?: string | null;
        scopes?: string[];
    }
): VaultPlatformSummary {
    const vault = readVault();
    const existing = vault.entries[platform];
    const secret = encryptSecret(token);
    const validatedAt = Date.now();
    const record: StoredVaultRecord = {
        tokenType: meta.tokenType,
        ...secret,
        deviceVendorId: meta.deviceVendorId ?? existing?.deviceVendorId ?? randomUUID(),
        userId: meta.userId ?? null,
        username: meta.username ?? null,
        globalName: meta.globalName ?? null,
        validatedAt,
        ...(meta.scopes ? { scopes: meta.scopes } : {}),
    };
    vault.entries[platform] = record;
    writeVault(vault);

    return {
        platform,
        tokenType: record.tokenType,
        userId: record.userId,
        username: record.username,
        globalName: record.globalName,
        validatedAt: record.validatedAt,
        scopes: record.scopes,
    };
}

const hostPlatform = getHostPlatform();
let activePlatform: PlatformKey = getConfiguredSpoofPlatform();
let headerHookInstalled = false;
let sidecarClient: SidecarGatewayClient | null = null;
let lastPresence: SidecarPresence = {
    status: "online",
    since: 0,
    activities: [],
    afk: false,
};

function makeEmptySidecarStatus(): SidecarStatusSnapshot {
    return {
        state: "disconnected",
        platform: null,
        tokenType: null,
        userId: null,
        username: null,
        sessionIdPrefix: null,
        lastCloseCode: null,
        lastError: null,
        connectedAt: null,
    };
}

function stopActiveSidecar(reason?: string): void {
    if (!sidecarClient) return;
    try {
        sidecarClient.stop(reason);
    } catch { /* ignore */ }
    sidecarClient = null;
}

function startSidecarForPlatform(platform: SidecarPlatform, presence?: SidecarPresence): SidecarStatusSnapshot {
    if (presence) lastPresence = presence;
    const saved = getVaultToken(platform);
    if (!saved) {
        stopActiveSidecar();
        return {
            ...makeEmptySidecarStatus(),
            platform,
            state: "disconnected",
            lastError: `No validated token saved for ${platform}. Validate or mint a ${platform} token first.`,
        };
    }

    stopActiveSidecar();

    const client = new SidecarGatewayClient({
        platform,
        token: saved.token,
        tokenType: saved.record.tokenType,
        deviceVendorId: saved.record.deviceVendorId,
        initialPresence: lastPresence,
        onTokenRotated: newToken => {
            saveVaultToken(platform, newToken, {
                tokenType: saved.record.tokenType,
                deviceVendorId: saved.record.deviceVendorId,
                userId: saved.record.userId,
                username: saved.record.username,
                globalName: saved.record.globalName,
                scopes: saved.record.scopes,
            });
        },
    });
    sidecarClient = client;
    client.start();
    return client.getStatus();
}

function installHeaderSync() {
    if (headerHookInstalled) return;
    headerHookInstalled = true;

    activePlatform = getConfiguredSpoofPlatform();

    // Always install once so a renderer soft-reload (Ctrl+R) or sidecar token
    // validation can update header routing without restarting Electron main.
    // Uses <all_urls> because Testcord's webRequest multiplexer only expands
    // <all_urls> to match wss:// Gateway upgrades.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
        const mainPlatform = resolveMainClientPlatform(activePlatform, vaultHasPlatformToken(activePlatform));
        if (mainPlatform === "native" || mainPlatform === hostPlatform) {
            return callback({ requestHeaders: details.requestHeaders });
        }

        if (!shouldSpoofHeadersForUrl(details.url, mainPlatform)) {
            return callback({ requestHeaders: details.requestHeaders });
        }

        const nextHeaders = applySpoofedRequestHeaders(details.requestHeaders, mainPlatform, hostPlatform);
        callback({ requestHeaders: nextHeaders });
    });

    app.on("before-quit", () => {
        stopActiveSidecar("Application shutting down.");
    });
}

export function syncActivePlatform(_event: IpcMainInvokeEvent, platform: unknown): PlatformKey {
    activePlatform = normalizePlatformKey(platform);
    if (!isSidecarPlatform(activePlatform)) {
        stopActiveSidecar();
    }
    return activePlatform;
}

export function getSidecarStatus(_event: IpcMainInvokeEvent): SidecarStatusSnapshot {
    return sidecarClient ? sidecarClient.getStatus() : makeEmptySidecarStatus();
}

export function getVaultSummary(_event: IpcMainInvokeEvent): VaultPlatformSummary[] {
    const vault = readVault();
    const out: VaultPlatformSummary[] = [];
    for (const [key, record] of Object.entries(vault.entries)) {
        const normalized = normalizePlatformKey(key);
        if (!isSidecarPlatform(normalized) || !record) continue;
        // Confirm the secret is still decryptable before reporting it as configured.
        if (!decryptSecret(record)) continue;
        out.push({
            platform: normalized,
            tokenType: record.tokenType,
            userId: record.userId,
            username: record.username,
            globalName: record.globalName,
            validatedAt: record.validatedAt,
            scopes: record.scopes,
        });
    }
    return out;
}

export async function validateAndSaveToken(
    _event: IpcMainInvokeEvent,
    platformRaw: unknown,
    rawToken: string
): Promise<PlatformValidationResult> {
    const platform = normalizePlatformKey(platformRaw);
    if (!isSidecarPlatform(platform)) {
        return {
            ok: false,
            platform: "android",
            error: "Token validation is only needed for Mobile, VR, Xbox, or PlayStation platforms.",
        };
    }

    const normalized = normalizeTokenInput(String(rawToken ?? ""));
    if (!normalized) {
        return {
            ok: false,
            platform,
            error: "Token is empty or contains invalid spaces/newlines.",
        };
    }

    const existing = readVault().entries[platform];
    const deviceVendorId = existing?.deviceVendorId ?? randomUUID();
    const validation = await validatePlatformToken(platform, rawToken, { deviceVendorId });
    if (!validation.ok) return validation;

    saveVaultToken(platform, normalized.token, {
        tokenType: validation.tokenType ?? normalized.tokenType,
        deviceVendorId,
        userId: validation.userId ?? null,
        username: validation.username ?? null,
        globalName: validation.globalName ?? null,
        scopes: validation.scopes,
    });

    if (activePlatform === platform) {
        startSidecarForPlatform(platform);
    }

    return validation;
}

export async function loginForPlatform(
    _event: IpcMainInvokeEvent,
    platformRaw: unknown,
    login: string,
    password: string
): Promise<PlatformLoginResult> {
    const platform = normalizePlatformKey(platformRaw);
    if (!isSidecarPlatform(platform)) {
        return {
            status: "error",
            platform: "android",
            message: "Platform login is only used for Android, iOS, or VR.",
        };
    }

    const existing = readVault().entries[platform];
    const deviceVendorId = existing?.deviceVendorId ?? randomUUID();
    const result = await performPlatformLogin(platform, String(login ?? ""), String(password ?? ""), {
        deviceVendorId,
    });

    if (result.status === "authenticated" && result.token) {
        saveVaultToken(platform, result.token, {
            tokenType: "user",
            deviceVendorId,
            userId: result.userId ?? null,
            username: result.username ?? null,
            globalName: result.globalName ?? null,
        });
        if (activePlatform === platform) {
            startSidecarForPlatform(platform);
        }
    }

    // Never return the raw token back to the renderer process.
    const { token: _stripped, ...safeResult } = result;
    return safeResult;
}

export async function submitPlatformMfa(
    _event: IpcMainInvokeEvent,
    platformRaw: unknown,
    ticket: string,
    code: string,
    fingerprint?: string
): Promise<PlatformLoginResult> {
    const platform = normalizePlatformKey(platformRaw);
    if (!isSidecarPlatform(platform)) {
        return {
            status: "error",
            platform: "android",
            message: "MFA verification is only used for Android, iOS, or VR.",
        };
    }

    const existing = readVault().entries[platform];
    const deviceVendorId = existing?.deviceVendorId ?? randomUUID();
    const result = await performPlatformMfa(
        platform,
        String(ticket ?? ""),
        String(code ?? ""),
        typeof fingerprint === "string" ? fingerprint : undefined,
        { deviceVendorId }
    );

    if (result.status === "authenticated" && result.token) {
        saveVaultToken(platform, result.token, {
            tokenType: "user",
            deviceVendorId,
            userId: result.userId ?? null,
            username: result.username ?? null,
            globalName: result.globalName ?? null,
        });
        if (activePlatform === platform) {
            startSidecarForPlatform(platform);
        }
    }

    const { token: _stripped, ...safeResult } = result;
    return safeResult;
}

export function clearPlatformToken(_event: IpcMainInvokeEvent, platformRaw: unknown): boolean {
    const platform = normalizePlatformKey(platformRaw);
    if (!isSidecarPlatform(platform)) return false;

    const vault = readVault();
    if (vault.entries[platform]) {
        delete vault.entries[platform];
        writeVault(vault);
    }

    if (sidecarClient && sidecarClient.getStatus().platform === platform) {
        stopActiveSidecar("Platform token cleared.");
    }
    return true;
}

export function connectSidecar(
    _event: IpcMainInvokeEvent,
    platformRaw: unknown,
    presence?: SidecarPresence
): SidecarStatusSnapshot {
    const platform = normalizePlatformKey(platformRaw);
    if (!isSidecarPlatform(platform)) {
        stopActiveSidecar();
        return makeEmptySidecarStatus();
    }
    activePlatform = platform;
    return startSidecarForPlatform(platform, presence);
}

export function disconnectSidecar(_event: IpcMainInvokeEvent): SidecarStatusSnapshot {
    stopActiveSidecar("Disconnected by user.");
    return makeEmptySidecarStatus();
}

export function updateSidecarPresence(
    _event: IpcMainInvokeEvent,
    presence: SidecarPresence
): SidecarStatusSnapshot {
    if (presence && typeof presence === "object") {
        lastPresence = presence;
        sidecarClient?.updatePresence(presence);
    }
    return sidecarClient ? sidecarClient.getStatus() : makeEmptySidecarStatus();
}

if (app.isReady()) installHeaderSync();
else app.whenReady().then(installHeaderSync);
