/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface CaptchaChallenge {
    service: string;
    sitekey?: string;
    rqdata?: string;
    rqtoken?: string;
    sessionId?: string;
}

export interface RestErrorInfo {
    status: number;
    body?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    message?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readField(body: Record<string, unknown>, key: string): string | undefined {
    const value = body[key];
    return typeof value === "string" && value.length > 0 && !/[\r\n]/.test(value) ? value : undefined;
}

function parseJsonObject(text: unknown): Record<string, unknown> | undefined {
    if (typeof text !== "string" || !text.trim()) return undefined;
    try {
        const parsed = JSON.parse(text);
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

export function extractRestError(error: unknown): RestErrorInfo {
    if (!isRecord(error)) return { status: 0 };

    const response = isRecord(error.response) ? error.response : undefined;
    const body = isRecord(error.body)
        ? error.body
        : response && isRecord(response.body)
            ? response.body
            : parseJsonObject(error.text) ?? (response ? parseJsonObject(response.text) : undefined);

    const rawStatus = error.status ?? response?.status;
    const parsedStatus = Number(rawStatus);
    const status = Number.isFinite(parsedStatus) && parsedStatus > 0 ? parsedStatus : 0;

    const headers = isRecord(error.headers)
        ? error.headers
        : response && isRecord(response.headers)
            ? response.headers
            : undefined;

    const message = typeof body?.message === "string" && body.message
        ? body.message
        : typeof error.message === "string" && error.message
            ? error.message
            : undefined;

    return { status, body, headers, message };
}

export function parseCaptchaChallenge(body: unknown, status: number): CaptchaChallenge | null {
    if (!isRecord(body) || (status !== 400 && status !== 0)) return null;
    const hasCaptchaKey = Array.isArray(body.captcha_key);
    const sitekey = readField(body, "captcha_sitekey");
    if (!hasCaptchaKey && !sitekey) return null;
    return {
        service: (readField(body, "captcha_service") ?? "hcaptcha").toLowerCase(),
        sitekey,
        rqdata: readField(body, "captcha_rqdata"),
        rqtoken: readField(body, "captcha_rqtoken"),
        sessionId: readField(body, "captcha_session_id"),
    };
}

export function buildCaptchaHeaders(token: string, challenge: CaptchaChallenge): Record<string, string> {
    if (!token || /[\r\n]/.test(token)) throw new Error("Invalid CAPTCHA token.");
    const headers: Record<string, string> = { "X-Captcha-Key": token };
    if (challenge.sessionId) headers["X-Captcha-Session-Id"] = challenge.sessionId;
    if (challenge.rqtoken) headers["X-Captcha-Rqtoken"] = challenge.rqtoken;
    return headers;
}

export function formatCaptchaRejectionDetail(body: unknown, status: number, challenge: CaptchaChallenge): string {
    const parts: string[] = [];
    if (status > 0) parts.push(`HTTP ${status}`);

    if (isRecord(body) && Array.isArray(body.captcha_key)) {
        const keys = body.captcha_key
            .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
            .map(entry => entry.replace(/[\r\n]+/g, " ").trim().slice(0, 80));
        if (keys.length > 0) parts.push(`keys=${keys.join(",")}`);
    }

    const fields = [
        `sitekey=${Boolean(challenge.sitekey)}`,
        `rqdata=${Boolean(challenge.rqdata)}`,
        `rqtoken=${Boolean(challenge.rqtoken)}`,
        `sessionId=${Boolean(challenge.sessionId)}`,
    ];
    parts.push(fields.join(" "));
    return parts.join("; ");
}

