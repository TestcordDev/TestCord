/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";

import {
    normalizeTokenInput,
    type PlatformLoginResult,
    type PlatformValidationResult,
    SIDECAR_PROFILES,
    type SidecarConnectionState,
    type SidecarPlatform,
    type SidecarPresence,
    type SidecarProfileIds,
    type SidecarStatusSnapshot,
    type SidecarTokenType,
} from "./profiles";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const ZLIB_SUFFIX = Buffer.from([0x00, 0x00, 0xff, 0xff]);
const MAX_WS_MESSAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_API_BASE = "https://discord.com/api/v9";
const DEFAULT_GATEWAY_URL = "wss://gateway.discord.gg/?v=9&encoding=json&compress=zlib-stream";

const FATAL_GATEWAY_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

export interface PlatformHttpOptions {
    apiBaseUrl?: string;
    deviceVendorId?: string;
    clientLaunchId?: string;
    timeoutMs?: number;
}

export interface PlatformHttpResponse {
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    bodyText: string;
    json: any;
}

export function buildPlatformSuperPropertiesBase64(
    platform: SidecarPlatform,
    ids?: Partial<SidecarProfileIds>
): string {
    const profile = SIDECAR_PROFILES[platform];
    const resolvedIds: SidecarProfileIds = {
        deviceVendorId: ids?.deviceVendorId ?? randomUUID(),
        clientLaunchId: ids?.clientLaunchId ?? randomUUID(),
        heartbeatSessionId: ids?.heartbeatSessionId,
    };
    return Buffer.from(JSON.stringify(profile.buildProperties(resolvedIds)), "utf8").toString("base64");
}

export function buildCleanPlatformHeaders(
    platform: SidecarPlatform,
    opts?: {
        deviceVendorId?: string;
        clientLaunchId?: string;
        authorization?: string;
        fingerprint?: string;
        hasJsonBody?: boolean;
    }
): Record<string, string> {
    const profile = SIDECAR_PROFILES[platform];
    const headers: Record<string, string> = {
        "User-Agent": profile.userAgent,
        "X-Super-Properties": buildPlatformSuperPropertiesBase64(platform, {
            deviceVendorId: opts?.deviceVendorId,
            clientLaunchId: opts?.clientLaunchId,
        }),
        "X-Discord-Locale": "en-US",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept": "application/json",
        "Accept-Encoding": "gzip, deflate",
    };

    if (profile.origin) {
        headers.Origin = profile.origin;
        headers.Referer = `${profile.origin}/`;
        if (profile.secChUa) headers["Sec-CH-UA"] = profile.secChUa;
        if (profile.secChUaPlatform) headers["Sec-CH-UA-Platform"] = profile.secChUaPlatform;
        headers["Sec-CH-UA-Mobile"] = "?0";
    }
    if (opts?.hasJsonBody) {
        headers["Content-Type"] = "application/json";
    }
    if (opts?.authorization) {
        headers.Authorization = opts.authorization;
    }
    if (opts?.fingerprint) {
        headers["X-Fingerprint"] = opts.fingerprint;
    }

    return headers;
}

function decodeHttpBody(buf: Buffer, encoding: string | undefined): string {
    const enc = (encoding ?? "").toLowerCase();
    try {
        if (enc.includes("gzip")) return zlib.gunzipSync(buf).toString("utf8");
        if (enc.includes("deflate")) return zlib.inflateSync(buf).toString("utf8");
        if (enc.includes("br")) return zlib.brotliDecompressSync(buf).toString("utf8");
    } catch {
        // Fall through to raw UTF-8 if server mislabeled encoding.
    }
    return buf.toString("utf8");
}

export function platformHttpRequest(
    platform: SidecarPlatform,
    method: "GET" | "POST",
    path: string,
    opts?: PlatformHttpOptions & {
        authorization?: string;
        fingerprint?: string;
        body?: Record<string, any>;
    }
): Promise<PlatformHttpResponse> {
    const base = (opts?.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, "");
    const targetUrl = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
    const payload = opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers = buildCleanPlatformHeaders(platform, {
        deviceVendorId: opts?.deviceVendorId,
        clientLaunchId: opts?.clientLaunchId,
        authorization: opts?.authorization,
        fingerprint: opts?.fingerprint,
        hasJsonBody: payload !== undefined,
    });
    if (payload !== undefined) {
        headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
    }

    const transport = targetUrl.protocol === "http:" ? http : https;
    const timeoutMs = opts?.timeoutMs ?? 15000;

    return new Promise((resolve, reject) => {
        const req = transport.request(
            {
                protocol: targetUrl.protocol,
                hostname: targetUrl.hostname,
                port: targetUrl.port ? Number(targetUrl.port) : (targetUrl.protocol === "http:" ? 80 : 443),
                path: `${targetUrl.pathname}${targetUrl.search}`,
                method,
                headers,
            },
            res => {
                const chunks: Buffer[] = [];
                res.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
                res.on("end", () => {
                    const bodyText = decodeHttpBody(Buffer.concat(chunks), res.headers["content-encoding"]);
                    let json: any = null;
                    try {
                        json = bodyText ? JSON.parse(bodyText) : null;
                    } catch {
                        json = null;
                    }
                    resolve({
                        statusCode: res.statusCode ?? 0,
                        headers: res.headers,
                        bodyText,
                        json,
                    });
                });
            }
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
        });
        req.on("error", reject);

        if (payload !== undefined) {
            req.write(payload);
        }
        req.end();
    });
}

function extractDiscordErrorMessage(json: any, statusCode: number): string {
    if (json && typeof json === "object") {
        if (typeof json.message === "string" && json.message) {
            if (json.errors && typeof json.errors === "object") {
                const details: string[] = [];
                const walk = (node: any, prefix: string) => {
                    if (!node || typeof node !== "object") return;
                    if (Array.isArray(node._errors)) {
                        for (const e of node._errors) {
                            if (typeof e?.message === "string") {
                                details.push(prefix ? `${prefix}: ${e.message}` : e.message);
                            }
                        }
                    }
                    for (const [k, v] of Object.entries(node)) {
                        if (k !== "_errors") walk(v, prefix ? `${prefix}.${k}` : k);
                    }
                };
                walk(json.errors, "");
                if (details.length > 0) return `${json.message} (${details.join("; ")})`;
            }
            return json.message;
        }
        if (typeof json.error_description === "string" && json.error_description) {
            return json.error_description;
        }
        if (typeof json.error === "string" && json.error) {
            return json.error;
        }
    }
    return `HTTP ${statusCode}`;
}

export async function validatePlatformToken(
    platform: SidecarPlatform,
    rawToken: string,
    opts?: PlatformHttpOptions
): Promise<PlatformValidationResult> {
    const normalized = normalizeTokenInput(rawToken);
    if (!normalized) {
        return { ok: false, platform, error: "Token is empty or contains invalid whitespace/newlines." };
    }

    const authHeader = normalized.tokenType === "bearer"
        ? `Bearer ${normalized.token}`
        : normalized.token;

    try {
        if (normalized.tokenType === "bearer") {
            const oauthRes = await platformHttpRequest(platform, "GET", "/oauth2/@me", {
                ...opts,
                authorization: authHeader,
            });
            if (oauthRes.statusCode >= 200 && oauthRes.statusCode < 300 && oauthRes.json) {
                const scopes: string[] = Array.isArray(oauthRes.json.scopes)
                    ? oauthRes.json.scopes.filter((s: unknown): s is string => typeof s === "string")
                    : [];
                const hasIdentify = scopes.includes("identify");
                const hasGatewayScope = scopes.includes("gateway.connect") || scopes.includes("voice");
                if (scopes.length > 0 && (!hasIdentify || !hasGatewayScope)) {
                    return {
                        ok: false,
                        platform,
                        tokenType: "bearer",
                        scopes,
                        statusCode: oauthRes.statusCode,
                        error: `OAuth2 token is missing required Gateway scopes (needs "identify" + "gateway.connect" or "voice"; found: ${scopes.join(", ")}).`,
                    };
                }
                const user = oauthRes.json.user ?? {};
                return {
                    ok: true,
                    platform,
                    tokenType: "bearer",
                    userId: typeof user.id === "string" ? user.id : undefined,
                    username: typeof user.username === "string" ? user.username : undefined,
                    globalName: typeof user.global_name === "string" ? user.global_name : null,
                    scopes,
                    statusCode: oauthRes.statusCode,
                };
            }
            return {
                ok: false,
                platform,
                tokenType: "bearer",
                statusCode: oauthRes.statusCode,
                error: `Bearer token validation failed: ${extractDiscordErrorMessage(oauthRes.json, oauthRes.statusCode)}`,
            };
        }

        const meRes = await platformHttpRequest(platform, "GET", "/users/@me", {
            ...opts,
            authorization: authHeader,
        });
        if (meRes.statusCode >= 200 && meRes.statusCode < 300 && meRes.json?.id) {
            return {
                ok: true,
                platform,
                tokenType: "user",
                userId: String(meRes.json.id),
                username: typeof meRes.json.username === "string" ? meRes.json.username : undefined,
                globalName: typeof meRes.json.global_name === "string" ? meRes.json.global_name : null,
                statusCode: meRes.statusCode,
            };
        }

        return {
            ok: false,
            platform,
            tokenType: "user",
            statusCode: meRes.statusCode,
            error: `Token rejected by Discord: ${extractDiscordErrorMessage(meRes.json, meRes.statusCode)}`,
        };
    } catch (err: any) {
        return {
            ok: false,
            platform,
            tokenType: normalized.tokenType,
            error: `Network error validating token: ${err?.message ?? String(err)}`,
        };
    }
}

export async function fetchPlatformFingerprint(
    platform: SidecarPlatform,
    opts?: PlatformHttpOptions
): Promise<string | undefined> {
    try {
        const res = await platformHttpRequest(platform, "GET", "/experiments", opts);
        if (res.statusCode >= 200 && res.statusCode < 300 && typeof res.json?.fingerprint === "string") {
            return res.json.fingerprint;
        }
    } catch {
        // Non-fatal: proceed without X-Fingerprint if /experiments is unreachable.
    }
    return undefined;
}

export async function loginForPlatform(
    platform: SidecarPlatform,
    login: string,
    password: string,
    opts?: PlatformHttpOptions
): Promise<PlatformLoginResult & { token?: string; }> {
    const profile = SIDECAR_PROFILES[platform];
    if (!profile.supportsPasswordLogin) {
        return {
            status: "error",
            platform,
            message: `${profile.label} consoles authenticate via PSN/Xbox Live first-party OAuth2 (requiring Sony/Microsoft's private client_secret), not /auth/login. Paste a console OAuth2 Bearer token or separate sidecar token instead.`,
        };
    }

    const trimmedLogin = login.trim();
    if (!trimmedLogin || !password) {
        return {
            status: "error",
            platform,
            message: "Email/phone and password are required.",
        };
    }

    const deviceVendorId = opts?.deviceVendorId ?? randomUUID();
    const clientLaunchId = opts?.clientLaunchId ?? randomUUID();
    const reqOpts: PlatformHttpOptions = { ...opts, deviceVendorId, clientLaunchId };

    try {
        const fingerprint = await fetchPlatformFingerprint(platform, reqOpts);
        const res = await platformHttpRequest(platform, "POST", "/auth/login", {
            ...reqOpts,
            fingerprint,
            body: {
                login: trimmedLogin,
                password,
                undelete: false,
                login_source: null,
                gift_code_sku_id: null,
            },
        });

        const data = res.json;
        if (data?.captcha_key) {
            return {
                status: "captcha_required",
                platform,
                captchaService: typeof data.captcha_service === "string" ? data.captcha_service : "hcaptcha",
                message: "Discord requested a CAPTCHA challenge for password login. Use the \"Paste & Validate Token\" tab with a token from your phone/VR session instead.",
            };
        }

        if (data?.mfa && typeof data.ticket === "string") {
            return {
                status: "mfa_required",
                platform,
                ticket: data.ticket,
                fingerprint,
                totp: Boolean(data.totp),
                sms: Boolean(data.sms),
                backup: Boolean(data.backup),
                message: "Two-factor authentication (2FA) code required.",
            };
        }

        if (res.statusCode >= 200 && res.statusCode < 300 && typeof data?.token === "string" && data.token) {
            const validated = await validatePlatformToken(platform, data.token, reqOpts);
            if (!validated.ok) {
                return {
                    status: "error",
                    platform,
                    message: validated.error ?? "Token was issued but failed validation.",
                };
            }
            return {
                status: "authenticated",
                platform,
                token: data.token,
                userId: validated.userId,
                username: validated.username,
                globalName: validated.globalName,
            };
        }

        return {
            status: "error",
            platform,
            message: extractDiscordErrorMessage(data, res.statusCode),
        };
    } catch (err: any) {
        return {
            status: "error",
            platform,
            message: `Network error during ${profile.label} login: ${err?.message ?? String(err)}`,
        };
    }
}

export async function submitPlatformMfa(
    platform: SidecarPlatform,
    ticket: string,
    code: string,
    fingerprint?: string,
    opts?: PlatformHttpOptions
): Promise<PlatformLoginResult & { token?: string; }> {
    const cleanCode = code.trim().replace(/\s+/g, "");
    if (!ticket || !cleanCode) {
        return {
            status: "error",
            platform,
            message: "MFA ticket and 2FA code are required.",
        };
    }

    const deviceVendorId = opts?.deviceVendorId ?? randomUUID();
    const clientLaunchId = opts?.clientLaunchId ?? randomUUID();
    const reqOpts: PlatformHttpOptions = { ...opts, deviceVendorId, clientLaunchId };

    try {
        const res = await platformHttpRequest(platform, "POST", "/auth/mfa/totp", {
            ...reqOpts,
            fingerprint,
            body: {
                code: cleanCode,
                ticket,
                login_source: null,
                gift_code_sku_id: null,
            },
        });

        const data = res.json;
        if (res.statusCode >= 200 && res.statusCode < 300 && typeof data?.token === "string" && data.token) {
            const validated = await validatePlatformToken(platform, data.token, reqOpts);
            if (!validated.ok) {
                return {
                    status: "error",
                    platform,
                    message: validated.error ?? "MFA token failed validation.",
                };
            }
            return {
                status: "authenticated",
                platform,
                token: data.token,
                userId: validated.userId,
                username: validated.username,
                globalName: validated.globalName,
            };
        }

        return {
            status: "error",
            platform,
            message: extractDiscordErrorMessage(data, res.statusCode),
        };
    } catch (err: any) {
        return {
            status: "error",
            platform,
            message: `Network error during MFA verification: ${err?.message ?? String(err)}`,
        };
    }
}

// --- RFC 6455 WebSocket Frame Codec ---

export function encodeClientFrame(opcode: number, payload: Buffer = Buffer.alloc(0)): Buffer {
    const len = payload.length;
    const mask = randomBytes(4);
    let headerLen = 2 + 4;
    if (len >= 126 && len < 65536) headerLen += 2;
    else if (len >= 65536) headerLen += 8;

    const frame = Buffer.allocUnsafe(headerLen + len);
    frame[0] = 0x80 | (opcode & 0x0f); // FIN=1

    let offset = 2;
    if (len < 126) {
        frame[1] = 0x80 | len;
    } else if (len < 65536) {
        frame[1] = 0x80 | 126;
        frame.writeUInt16BE(len, 2);
        offset = 4;
    } else {
        frame[1] = 0x80 | 127;
        frame.writeBigUInt64BE(BigInt(len), 2);
        offset = 10;
    }

    mask.copy(frame, offset);
    offset += 4;

    for (let i = 0; i < len; i++) {
        frame[offset + i] = payload[i] ^ mask[i & 3];
    }

    return frame;
}

export interface ParsedWsMessage {
    opcode: number;
    payload: Buffer;
}

export class WsFrameParser {
    private buffer: Buffer = Buffer.alloc(0);
    private fragmentedOpcode: number | null = null;
    private fragmentedChunks: Buffer[] = [];
    private fragmentedSize = 0;

    push(chunk: Buffer): ParsedWsMessage[] {
        if (chunk.length === 0) return [];
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        const messages: ParsedWsMessage[] = [];

        while (this.buffer.length >= 2) {
            const b0 = this.buffer[0];
            const b1 = this.buffer[1];
            const fin = (b0 & 0x80) !== 0;
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let payloadLen = b1 & 0x7f;
            let offset = 2;

            if (payloadLen === 126) {
                if (this.buffer.length < 4) break;
                payloadLen = this.buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (this.buffer.length < 10) break;
                const bigLen = this.buffer.readBigUInt64BE(2);
                if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
                    throw new Error(`WebSocket frame exceeds max allowed size (${bigLen.toString()} bytes)`);
                }
                payloadLen = Number(bigLen);
                offset = 10;
            }

            const maskLen = masked ? 4 : 0;
            if (this.buffer.length < offset + maskLen + payloadLen) break;

            let payload: Buffer;
            if (masked) {
                const mask = this.buffer.subarray(offset, offset + 4);
                const raw = this.buffer.subarray(offset + 4, offset + 4 + payloadLen);
                payload = Buffer.allocUnsafe(payloadLen);
                for (let i = 0; i < payloadLen; i++) {
                    payload[i] = raw[i] ^ mask[i & 3];
                }
            } else {
                payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
            }

            this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

            // Control frames (0x8..0xF) may be interleaved between fragmented data frames.
            if (opcode >= 0x08) {
                messages.push({ opcode, payload });
                continue;
            }

            if (opcode !== 0x00) {
                if (fin) {
                    messages.push({ opcode, payload });
                } else {
                    this.fragmentedOpcode = opcode;
                    this.fragmentedChunks = [payload];
                    this.fragmentedSize = payload.length;
                }
            } else if (this.fragmentedOpcode !== null) {
                this.fragmentedSize += payload.length;
                if (this.fragmentedSize > MAX_WS_MESSAGE_BYTES) {
                    throw new Error("Fragmented WebSocket message exceeds max allowed size");
                }
                this.fragmentedChunks.push(payload);
                if (fin) {
                    messages.push({
                        opcode: this.fragmentedOpcode,
                        payload: Buffer.concat(this.fragmentedChunks),
                    });
                    this.fragmentedOpcode = null;
                    this.fragmentedChunks = [];
                    this.fragmentedSize = 0;
                }
            }
        }

        return messages;
    }
}

export function parseCloseFramePayload(payload: Buffer): { code: number; reason: string; } {
    if (payload.length < 2) return { code: 1005, reason: "" };
    const code = payload.readUInt16BE(0);
    const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
    return { code, reason };
}

// --- Isolated Node Discord Gateway v9 Sidecar Client ---

export interface SidecarClientConfig {
    platform: SidecarPlatform;
    token: string;
    tokenType: SidecarTokenType;
    deviceVendorId?: string;
    gatewayUrl?: string;
    initialPresence?: SidecarPresence;
    maxReconnectAttempts?: number;
    onStatusChange?: (status: SidecarStatusSnapshot) => void;
    onTokenRotated?: (newToken: string) => void;
}

export class SidecarGatewayClient {
    private readonly platform: SidecarPlatform;
    private token: string;
    private readonly tokenType: SidecarTokenType;
    private readonly deviceVendorId: string;
    private readonly clientLaunchId: string;
    private readonly heartbeatSessionId: string;
    private readonly baseGatewayUrl: string;
    private readonly maxReconnectAttempts: number;
    private readonly onStatusChange?: (status: SidecarStatusSnapshot) => void;
    private readonly onTokenRotated?: (newToken: string) => void;

    private socket: net.Socket | tls.TLSSocket | null = null;
    private parser = new WsFrameParser();
    private inflater: zlib.Inflate | null = null;
    private inflateBuffers: Buffer[] = [];
    private pendingZlibChunks: Buffer[] = [];
    private handshakeDone = false;
    private handshakeBuf: Buffer = Buffer.alloc(0);
    private expectedAccept = "";

    private seq: number | null = null;
    private sessionId: string | null = null;
    private resumeGatewayUrl: string | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private heartbeatInitialTimer: ReturnType<typeof setTimeout> | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private heartbeatAcked = true;

    private stopped = false;
    private reconnectAttempts = 0;
    private close4003Count = 0;
    private presence: SidecarPresence;

    private state: SidecarConnectionState = "disconnected";
    private userId: string | null = null;
    private username: string | null = null;
    private lastCloseCode: number | null = null;
    private lastError: string | null = null;
    private connectedAt: number | null = null;

    constructor(config: SidecarClientConfig) {
        this.platform = config.platform;
        this.token = config.token;
        this.tokenType = config.tokenType;
        this.deviceVendorId = config.deviceVendorId ?? randomUUID();
        this.clientLaunchId = randomUUID();
        this.heartbeatSessionId = randomUUID();
        this.baseGatewayUrl = config.gatewayUrl ?? DEFAULT_GATEWAY_URL;
        this.maxReconnectAttempts = config.maxReconnectAttempts ?? 5;
        this.onStatusChange = config.onStatusChange;
        this.onTokenRotated = config.onTokenRotated;
        this.presence = config.initialPresence ?? {
            status: "online",
            since: 0,
            activities: [],
            afk: false,
        };
    }

    getStatus(): SidecarStatusSnapshot {
        return {
            state: this.state,
            platform: this.platform,
            tokenType: this.tokenType,
            userId: this.userId,
            username: this.username,
            sessionIdPrefix: this.sessionId ? this.sessionId.slice(0, 8) : null,
            lastCloseCode: this.lastCloseCode,
            lastError: this.lastError,
            connectedAt: this.connectedAt,
        };
    }

    start(): void {
        this.stopped = false;
        this.reconnectAttempts = 0;
        this.close4003Count = 0;
        this.lastError = null;
        this.lastCloseCode = null;

        if (this.presence.status === "invisible") {
            this.setState("paused_invisible");
            return;
        }

        this.openConnection(false);
    }

    stop(reason?: string): void {
        this.stopped = true;
        this.clearTimers();
        this.destroySocket(1000);
        this.sessionId = null;
        this.resumeGatewayUrl = null;
        this.seq = null;
        this.connectedAt = null;
        if (reason) this.lastError = reason;
        this.setState("disconnected");
    }

    updatePresence(next: SidecarPresence): void {
        this.presence = next;
        if (this.stopped || this.state === "auth_failed") return;

        if (next.status === "invisible") {
            this.clearTimers();
            this.destroySocket(1000);
            this.connectedAt = null;
            this.setState("paused_invisible");
            return;
        }

        if (this.state === "paused_invisible") {
            this.openConnection(false);
            return;
        }

        if (this.state === "connected" && this.socket && this.handshakeDone) {
            this.sendGatewayJson({
                op: 3,
                d: {
                    since: next.status === "idle" ? (next.since || Date.now()) : null,
                    activities: next.activities ?? [],
                    status: next.status,
                    afk: Boolean(next.afk),
                },
            });
        }
    }

    private setState(next: SidecarConnectionState): void {
        this.state = next;
        try {
            this.onStatusChange?.(this.getStatus());
        } catch { /* ignore */ }
    }

    private clearTimers(): void {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
        if (this.heartbeatInitialTimer) {
            clearTimeout(this.heartbeatInitialTimer);
            this.heartbeatInitialTimer = null;
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private destroySocket(closeCode?: number): void {
        const sock = this.socket;
        this.socket = null;
        this.handshakeDone = false;
        this.handshakeBuf = Buffer.alloc(0);
        this.pendingZlibChunks = [];
        this.inflateBuffers = [];
        if (this.inflater) {
            try { this.inflater.close(); } catch { /* ignore */ }
            this.inflater = null;
        }
        if (!sock) return;

        try {
            if (closeCode !== undefined && !sock.destroyed) {
                const payload = Buffer.allocUnsafe(2);
                payload.writeUInt16BE(closeCode, 0);
                sock.write(encodeClientFrame(0x08, payload));
            }
        } catch { /* ignore */ }

        try { sock.removeAllListeners(); } catch { /* ignore */ }
        try { sock.destroy(); } catch { /* ignore */ }
    }

    private openConnection(shouldResume: boolean): void {
        if (this.stopped) return;
        this.clearTimers();
        this.destroySocket();

        const targetStr = shouldResume && this.resumeGatewayUrl
            ? this.buildGatewayUrl(this.resumeGatewayUrl)
            : this.baseGatewayUrl;
        const url = new URL(targetStr);
        const isTls = url.protocol === "wss:" || url.protocol === "https:";
        const port = url.port ? Number(url.port) : (isTls ? 443 : 80);
        const pathWithQuery = `${url.pathname || "/"}${url.search || ""}`;
        const wsKey = randomBytes(16).toString("base64");
        this.expectedAccept = createHash("sha1").update(wsKey + WS_GUID).digest("base64");
        this.parser = new WsFrameParser();
        this.handshakeDone = false;
        this.handshakeBuf = Buffer.alloc(0);
        this.heartbeatAcked = true;
        this.initInflater();

        this.setState("connecting");

        const profile = SIDECAR_PROFILES[this.platform];
        const sock = isTls
            ? tls.connect({ host: url.hostname, port, servername: url.hostname })
            : net.connect({ host: url.hostname, port });
        this.socket = sock;

        const onConnect = () => {
            if (this.socket !== sock || this.stopped) return;
            const hostHeader = (isTls && port === 443) || (!isTls && port === 80)
                ? url.hostname
                : `${url.hostname}:${port}`;
            // Web (Chrome) includes Origin: https://discord.com; native mobile/VR/embedded
            // profiles send ZERO Origin, Referer, Sec-Fetch-*, or Sec-CH-UA* browser headers.
            const upgradeLines = [
                `GET ${pathWithQuery} HTTP/1.1`,
                `Host: ${hostHeader}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${wsKey}`,
                "Sec-WebSocket-Version: 13",
                ...(profile.origin ? [`Origin: ${profile.origin}`] : []),
                `User-Agent: ${profile.userAgent}`,
                "Accept-Encoding: gzip",
                "",
                "",
            ];
            sock.write(upgradeLines.join("\r\n"));
        };

        if (isTls) {
            sock.once("secureConnect", onConnect);
        } else {
            sock.once("connect", onConnect);
        }

        sock.on("data", (chunk: Buffer) => {
            if (this.socket !== sock) return;
            this.handleSocketData(chunk, shouldResume);
        });

        sock.on("error", (err: Error) => {
            if (this.socket !== sock) return;
            this.lastError = `Gateway socket error: ${err.message}`;
        });

        sock.on("close", () => {
            if (this.socket !== sock) return;
            this.socket = null;
            this.clearTimers();
            if (this.stopped || this.state === "auth_failed" || this.state === "paused_invisible") {
                return;
            }
            this.scheduleReconnect(false, "Gateway connection closed unexpectedly.");
        });
    }

    private buildGatewayUrl(rawBase: string): string {
        const parsed = new URL(rawBase);
        const orig = new URL(this.baseGatewayUrl);
        if (!parsed.search) {
            parsed.search = orig.search;
        }
        return parsed.toString();
    }

    private initInflater(): void {
        const inf = zlib.createInflate();
        this.inflater = inf;
        this.inflateBuffers = [];
        this.pendingZlibChunks = [];
        inf.on("data", (chunk: Buffer) => {
            this.inflateBuffers.push(chunk);
        });
        inf.on("error", err => {
            this.lastError = `Gateway zlib-stream inflate error: ${err.message}`;
            this.handleGatewayClose(1006, this.lastError);
        });
    }

    private handleSocketData(chunk: Buffer, shouldResume: boolean): void {
        if (!this.handshakeDone) {
            this.handshakeBuf = Buffer.concat([this.handshakeBuf, chunk]);
            const headerEnd = this.handshakeBuf.indexOf("\r\n\r\n");
            if (headerEnd === -1) {
                if (this.handshakeBuf.length > 16384) {
                    this.handleGatewayClose(1002, "WebSocket handshake header too large");
                }
                return;
            }

            const headerText = this.handshakeBuf.subarray(0, headerEnd).toString("latin1");
            const remaining = this.handshakeBuf.subarray(headerEnd + 4);
            this.handshakeBuf = Buffer.alloc(0);

            const lines = headerText.split("\r\n");
            const statusLine = lines[0] ?? "";
            if (!/^HTTP\/1\.[01]\s+101\b/i.test(statusLine)) {
                this.handleGatewayClose(1002, `WebSocket upgrade failed: ${statusLine}`);
                return;
            }

            let acceptHeader = "";
            for (let i = 1; i < lines.length; i++) {
                const colon = lines[i].indexOf(":");
                if (colon === -1) continue;
                const name = lines[i].slice(0, colon).trim().toLowerCase();
                if (name === "sec-websocket-accept") {
                    acceptHeader = lines[i].slice(colon + 1).trim();
                }
            }
            if (acceptHeader !== this.expectedAccept) {
                this.handleGatewayClose(1002, "WebSocket Sec-WebSocket-Accept mismatch");
                return;
            }

            this.handshakeDone = true;
            if (remaining.length > 0) {
                this.processWsBytes(remaining, shouldResume);
            }
            return;
        }

        this.processWsBytes(chunk, shouldResume);
    }

    private processWsBytes(bytes: Buffer, shouldResume: boolean): void {
        let frames: ParsedWsMessage[];
        try {
            frames = this.parser.push(bytes);
        } catch (err: any) {
            this.handleGatewayClose(1009, err?.message ?? "Invalid WebSocket frame");
            return;
        }

        for (const frame of frames) {
            if (frame.opcode === 0x09) {
                // Ping -> Pong
                this.writeRawFrame(0x0a, frame.payload);
            } else if (frame.opcode === 0x0a) {
                // Pong
            } else if (frame.opcode === 0x08) {
                const { code, reason } = parseCloseFramePayload(frame.payload);
                this.handleGatewayClose(code, reason);
                return;
            } else if (frame.opcode === 0x01) {
                this.handleGatewayText(frame.payload.toString("utf8"), shouldResume);
            } else if (frame.opcode === 0x02) {
                this.handleGatewayBinary(frame.payload, shouldResume);
            }
        }
    }

    private handleGatewayBinary(payload: Buffer, shouldResume: boolean): void {
        this.pendingZlibChunks.push(payload);
        if (payload.length < 4 || !payload.subarray(payload.length - 4).equals(ZLIB_SUFFIX)) {
            return;
        }

        const fullCompressed = Buffer.concat(this.pendingZlibChunks);
        this.pendingZlibChunks = [];
        const inf = this.inflater;
        if (!inf) return;

        inf.write(fullCompressed);
        inf.flush(zlib.constants.Z_SYNC_FLUSH, () => {
            if (this.inflater !== inf) return;
            const out = Buffer.concat(this.inflateBuffers).toString("utf8");
            this.inflateBuffers = [];
            if (out) {
                this.handleGatewayText(out, shouldResume);
            }
        });
    }

    private handleGatewayText(text: string, shouldResume: boolean): void {
        let packet: any;
        try {
            packet = JSON.parse(text);
        } catch {
            return;
        }

        if (typeof packet.s === "number") {
            this.seq = packet.s;
        }

        switch (packet.op) {
            case 10: { // HELLO
                const interval = Number(packet.d?.heartbeat_interval) || 41250;
                this.startHeartbeating(interval);
                if (shouldResume && this.sessionId && this.seq !== null) {
                    this.sendResume();
                } else {
                    this.sendIdentify();
                }
                break;
            }
            case 1: { // Server requested immediate HEARTBEAT
                this.sendHeartbeat();
                break;
            }
            case 11: { // HEARTBEAT_ACK
                this.heartbeatAcked = true;
                break;
            }
            case 7: { // RECONNECT
                this.scheduleReconnect(true, "Gateway requested reconnect (OP 7).", 500);
                break;
            }
            case 9: { // INVALID_SESSION
                const resumable = Boolean(packet.d);
                if (!resumable) {
                    this.sessionId = null;
                    this.seq = null;
                }
                this.scheduleReconnect(resumable, "Gateway invalid session (OP 9).", 2500);
                break;
            }
            case 0: { // DISPATCH
                this.handleDispatch(packet.t, packet.d);
                break;
            }
        }
    }

    private handleDispatch(eventName: string, data: any): void {
        if (eventName === "READY") {
            this.reconnectAttempts = 0;
            this.sessionId = typeof data?.session_id === "string" ? data.session_id : this.sessionId;
            this.resumeGatewayUrl = typeof data?.resume_gateway_url === "string"
                ? data.resume_gateway_url
                : this.resumeGatewayUrl;
            if (data?.user) {
                this.userId = typeof data.user.id === "string" ? data.user.id : this.userId;
                this.username = typeof data.user.username === "string" ? data.user.username : this.username;
            }
            if (typeof data?.auth_token === "string" && data.auth_token && data.auth_token !== this.token) {
                this.token = data.auth_token;
                try { this.onTokenRotated?.(data.auth_token); } catch { /* ignore */ }
            }
            this.connectedAt = Date.now();
            this.lastError = null;
            this.lastCloseCode = null;
            this.setState("connected");
        } else if (eventName === "RESUMED") {
            this.reconnectAttempts = 0;
            this.connectedAt = Date.now();
            this.lastError = null;
            this.setState("connected");
        }
    }

    private startHeartbeating(intervalMs: number): void {
        this.clearTimers();
        const jitter = Math.max(50, Math.floor(intervalMs * (0.2 + Math.random() * 0.5)));
        this.heartbeatInitialTimer = setTimeout(() => {
            this.heartbeatInitialTimer = null;
            this.sendHeartbeat();
            this.heartbeatTimer = setInterval(() => {
                if (!this.heartbeatAcked) {
                    this.scheduleReconnect(true, "Missed Gateway heartbeat ACK (zombie socket).", 1000);
                    return;
                }
                this.sendHeartbeat();
            }, intervalMs);
        }, jitter);
    }

    private sendHeartbeat(): void {
        this.heartbeatAcked = false;
        this.sendGatewayJson({ op: 1, d: this.seq });
    }

    private sendIdentify(): void {
        const profile = SIDECAR_PROFILES[this.platform];
        const properties = profile.buildProperties({
            deviceVendorId: this.deviceVendorId,
            clientLaunchId: this.clientLaunchId,
            heartbeatSessionId: this.heartbeatSessionId,
        });

        const formattedToken = this.tokenType === "bearer"
            ? `Bearer ${this.token}`
            : this.token;

        const d: Record<string, any> = {
            token: formattedToken,
            properties,
            presence: {
                status: this.presence.status === "invisible" ? "online" : this.presence.status,
                since: this.presence.status === "idle" ? (this.presence.since || Date.now()) : 0,
                activities: this.presence.activities ?? [],
                afk: Boolean(this.presence.afk),
            },
        };

        if (this.tokenType === "user") {
            // Match modern mobile/client user Gateway IDENTIFY (NO bot/OAuth2 `intents`!).
            d.capabilities = 30717;
            d.compress = false;
            d.client_state = { guild_versions: {} };
        }

        this.sendGatewayJson({ op: 2, d });
    }

    private sendResume(): void {
        const formattedToken = this.tokenType === "bearer"
            ? `Bearer ${this.token}`
            : this.token;

        this.sendGatewayJson({
            op: 6,
            d: {
                token: formattedToken,
                session_id: this.sessionId,
                seq: this.seq,
            },
        });
    }

    private sendGatewayJson(payload: Record<string, any>): void {
        const bytes = Buffer.from(JSON.stringify(payload), "utf8");
        this.writeRawFrame(0x01, bytes);
    }

    private writeRawFrame(opcode: number, payload: Buffer): void {
        if (!this.socket || this.socket.destroyed || !this.handshakeDone) return;
        try {
            this.socket.write(encodeClientFrame(opcode, payload));
        } catch { /* ignore */ }
    }

    private handleGatewayClose(code: number, reason: string): void {
        this.clearTimers();
        this.destroySocket();
        this.lastCloseCode = code;

        if (this.stopped || this.state === "paused_invisible") return;

        // Fatal auth/protocol codes: NEVER retry in a loop (prevents global token revocation).
        if (FATAL_GATEWAY_CLOSE_CODES.has(code)) {
            this.sessionId = null;
            this.connectedAt = null;
            this.lastError = `Gateway rejected sidecar token (${code}${reason ? `: ${reason}` : ""}). Stopped automatically; your main Desktop session is unaffected.`;
            this.setState("auth_failed");
            return;
        }

        // 4003 right after READY (or repeated 4003) means Discord revoked/invalidated the
        // sidecar session server-side — stop immediately instead of hammering into 4004.
        if (code === 4003) {
            this.close4003Count += 1;
            const postReadyRevocation = this.connectedAt !== null && (Date.now() - this.connectedAt) < 90_000;
            if (postReadyRevocation || this.close4003Count >= 2) {
                this.sessionId = null;
                this.connectedAt = null;
                this.lastError = `Discord invalidated the sidecar session (4003${reason ? `: ${reason}` : ""}). Stopped automatically; your main Desktop session is unaffected.`;
                this.setState("auth_failed");
                return;
            }
        }

        this.scheduleReconnect(false, `Gateway closed (${code}${reason ? `: ${reason}` : ""}).`);
    }

    private scheduleReconnect(shouldResume: boolean, reason: string, delayOverrideMs?: number): void {
        if (this.stopped || this.state === "auth_failed" || this.state === "paused_invisible") return;
        this.clearTimers();
        this.destroySocket();

        this.reconnectAttempts += 1;
        if (this.reconnectAttempts > this.maxReconnectAttempts) {
            this.lastError = `${reason} Max reconnect attempts (${this.maxReconnectAttempts}) reached.`;
            this.connectedAt = null;
            this.setState("error");
            return;
        }

        this.lastError = reason;
        const delayMs = delayOverrideMs ?? Math.min(30_000, 2000 * Math.pow(2, this.reconnectAttempts - 1));
        this.setState("connecting");
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.openConnection(shouldResume);
        }, delayMs);
    }
}
