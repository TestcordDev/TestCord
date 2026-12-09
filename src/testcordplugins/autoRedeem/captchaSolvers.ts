/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { setTimeout as sleep } from "timers/promises";

import type { NativeCaptchaResponse, NativeCaptchaTestResponse, VoidSolverTaskResult } from "./types";

export const NONECAP_BASE_URL = "https://api.nonecap.com";
export const NONECAP_SOLVES_URL = `${NONECAP_BASE_URL}/v1/solves`;
export const VOIDSOLVER_URL = "https://api.voidsolver.com";

const MAX_RESPONSE_BYTES = 64 * 1024;
const UNSUPPORTED_NOCAPTCHAAI_ERROR = "NoCaptchaAI does not support hCaptcha token tasks (/createTask). Switch AutoRedeem's CAPTCHA service to NoneCap or VoidSolver.";

export interface SolverDeps {
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SolveCaptchaInput {
    provider: string;
    apiKey: string;
    proxy?: string;
    sitekey: string;
    rqdata?: string;
    pageUrl: string;
    userAgent: string;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return sleep(ms, undefined, signal ? { signal } : undefined);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

export function validatePageUrl(pageUrl: string): string | null {
    if (pageUrl.length > 2048) return null;
    try {
        const url = new URL(pageUrl);
        if (url.protocol !== "https:") return null;
        const host = url.hostname.toLowerCase();
        const isDiscordHost = host === "discord.com"
            || host.endsWith(".discord.com")
            || host === "discordapp.com"
            || host.endsWith(".discordapp.com");
        if (!isDiscordHost) return null;
        return url.toString();
    } catch {
        return null;
    }
}

export function sanitizeUserAgent(userAgent: string): string | undefined {
    const trimmed = userAgent.trim();
    if (!trimmed) return undefined;
    // Discord Desktop's Electron UA causes hCaptcha Enterprise mismatches or rejections on
    // browser-based solvers; omit it so the solver uses its own standard browser UA.
    if (/\b(?:Electron|discord)\//i.test(trimmed)) return undefined;
    return trimmed;
}

function getErrorMessage(body: unknown, fallback: string): string {
    if (!isRecord(body)) return fallback;
    if (typeof body.error === "string" && body.error) return body.error;
    if (isRecord(body.error) && typeof body.error.message === "string" && body.error.message) return body.error.message;
    if (isRecord(body.error) && typeof body.error.code === "string" && body.error.code) return body.error.code;
    if (typeof body.errorDescription === "string" && body.errorDescription) return body.errorDescription;
    if (typeof body.msg === "string" && body.msg) return body.msg;
    if (typeof body.message === "string" && body.message) return body.message;
    return fallback;
}

async function readJson(response: Response): Promise<unknown> {
    if (!response.body) {
        const text = await response.text();
        if (text.length > MAX_RESPONSE_BYTES) throw new Error("Response is too large.");
        return text ? JSON.parse(text) : null;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
            await reader.cancel();
            throw new Error("Response is too large.");
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    const text = new TextDecoder().decode(bytes);
    return text ? JSON.parse(text) : null;
}

async function requestNoneCap(
    fetchImpl: typeof fetch,
    url: string,
    apiKey: string,
    signal: AbortSignal,
    body?: string
) {
    const response = await fetchImpl(url, {
        method: body ? "POST" : "GET",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(body ? { "Content-Type": "application/json" } : {})
        },
        body,
        redirect: "error",
        signal
    });
    const data = await readJson(response);
    if (!response.ok) {
        throw new Error(getErrorMessage(data, `NoneCap returned status ${response.status}.`));
    }
    return data;
}

export function parseNoneCapSolve(data: unknown) {
    if (!isRecord(data)) throw new Error("NoneCap returned an invalid response.");
    const payload = isRecord(data.data) ? data.data : data;
    const solution = isRecord(payload.solution) ? payload.solution : isRecord(data.solution) ? data.solution : null;
    const nestedToken = solution && typeof solution.token === "string" ? solution.token : null;
    const rawStatus = typeof payload.status === "string"
        ? payload.status.toLowerCase()
        : typeof data.status === "string"
            ? data.status.toLowerCase()
            : null;
    const status = rawStatus === "processing" || rawStatus === "queued" ? "solving"
        : rawStatus === "completed" || rawStatus === "ready" || rawStatus === "success" ? "solved"
            : rawStatus;
    return {
        id: typeof payload.id === "string" ? payload.id
            : typeof data.id === "string" ? data.id
                : typeof payload.solve_id === "string" ? payload.solve_id
                    : typeof data.solve_id === "string" ? data.solve_id
                        : typeof payload.taskId === "string" ? payload.taskId
                            : typeof data.taskId === "string" ? data.taskId
                                : null,
        status,
        token: typeof payload.token === "string" ? payload.token : typeof data.token === "string" ? data.token : nestedToken,
        error: getErrorMessage(payload, getErrorMessage(data, "NoneCap could not solve the CAPTCHA."))
    };
}

async function requestVoidSolver(
    fetchImpl: typeof fetch,
    path: string,
    apiKey: string,
    signal: AbortSignal,
    body?: Record<string, unknown>
) {
    const response = await fetchImpl(`${VOIDSOLVER_URL}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(body ? { "Content-Type": "application/json" } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "error",
        signal
    });
    const data = await readJson(response);
    if (!response.ok) {
        throw new Error(getErrorMessage(data, `VoidSolver returned status ${response.status}.`));
    }
    return data;
}

export function parseVoidSolverTask(data: unknown) {
    if (!isRecord(data)) throw new Error("VoidSolver returned an invalid response.");
    const payload = isRecord(data.data) ? data.data : data;
    const taskIdValue = payload.taskId ?? payload.task_id ?? payload.id;
    const taskId = typeof taskIdValue === "string"
        ? taskIdValue
        : typeof taskIdValue === "number" && Number.isFinite(taskIdValue)
            ? String(taskIdValue)
            : null;

    const rawStatus = typeof payload.status === "string"
        ? payload.status
        : typeof data.status === "string"
            ? data.status
            : null;
    const normalizedStatus = rawStatus?.toLowerCase() ?? null;

    return {
        taskId,
        status: rawStatus,
        normalizedStatus,
        token: typeof payload.solvedToken === "string"
            ? payload.solvedToken
            : typeof payload.uuid === "string"
                ? payload.uuid
                : typeof payload.token === "string"
                    ? payload.token
                    : null,
        externalTaskId: typeof payload.externalTaskId === "string" ? payload.externalTaskId : undefined,
        solveTime: typeof payload.solveTime === "number" && Number.isFinite(payload.solveTime) ? payload.solveTime : undefined,
        site: typeof payload.site === "string" ? payload.site : undefined,
        createdAt: typeof payload.createdAt === "string" ? payload.createdAt : undefined,
        updatedAt: typeof payload.updatedAt === "string" ? payload.updatedAt : undefined,
        error: getErrorMessage(payload, getErrorMessage(data, "VoidSolver could not solve the CAPTCHA."))
    };
}

function toVoidSolverTaskResult(task: ReturnType<typeof parseVoidSolverTask>, taskId: string): VoidSolverTaskResult {
    return {
        taskId: task.taskId ?? taskId,
        externalTaskId: task.externalTaskId,
        status: task.status ?? "unknown",
        solveTime: task.solveTime,
        site: task.site,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
    };
}

function isVoidSolverPending(status: string | null): boolean {
    return status === "solving"
        || status === "pending"
        || status === "processing"
        || status === "queued"
        || status === "idle";
}

function isVoidSolverSolved(status: string | null): boolean {
    return status === "success" || status === "solved" || status === "ready" || status === "completed";
}

function isVoidSolverFailed(status: string | null): boolean {
    return status === "failed" || status === "error" || status === "expired" || status === "cancelled";
}

async function solveWithNoneCap(
    apiKey: string,
    proxy: string | undefined,
    sitekey: string,
    rqdata: string | undefined,
    url: string,
    userAgent: string,
    signal: AbortSignal,
    fetchImpl: typeof fetch,
    sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>
): Promise<NativeCaptchaResponse> {
    const cleanUserAgent = sanitizeUserAgent(userAgent);
    let solve = parseNoneCapSolve(await requestNoneCap(
        fetchImpl,
        `${NONECAP_SOLVES_URL}?wait=90`,
        apiKey,
        signal,
        JSON.stringify({
            type: rqdata ? "hcaptcha_enterprise" : "hcaptcha",
            sitekey,
            url,
            ...(rqdata ? { rqdata } : {}),
            ...(proxy ? { proxy } : {}),
            ...(cleanUserAgent ? { user_agent: cleanUserAgent } : {})
        })
    ));

    const solveId = solve.id && solve.id.length <= 256 && !/[\r\n]/.test(solve.id) ? solve.id : null;

    if (solve.status === "failed" || solve.status === "cancelled" || solve.status === "expired") {
        return { success: false, error: solve.error };
    }

    while (solve.status === "pending" || solve.status === "solving") {
        if (!solveId) return { success: false, error: "NoneCap returned an invalid solve ID." };
        await sleepImpl(1000, signal);
        solve = parseNoneCapSolve(await requestNoneCap(
            fetchImpl,
            `${NONECAP_SOLVES_URL}/${encodeURIComponent(solveId)}?wait=15`,
            apiKey,
            signal
        ));
        if (solve.status === "failed" || solve.status === "cancelled" || solve.status === "expired") {
            return { success: false, error: solve.error };
        }
    }

    if (solve.status !== "solved" || !solve.token) {
        return { success: false, error: solve.error };
    }

    return { success: true, token: solve.token };
}

async function solveWithVoidSolver(
    apiKey: string,
    proxy: string | undefined,
    sitekey: string,
    rqdata: string | undefined,
    url: string,
    signal: AbortSignal,
    fetchImpl: typeof fetch,
    sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>
): Promise<NativeCaptchaResponse> {
    let task = parseVoidSolverTask(await requestVoidSolver(fetchImpl, "/createtask", apiKey, signal, {
        site_url: url,
        site_key: sitekey,
        ...(proxy ? { proxy } : {}),
        ...(rqdata ? { rqdata } : {}),
        pow_type: "hsw"
    }));

    if (isVoidSolverSolved(task.normalizedStatus) && task.token && task.taskId) {
        return { success: true, token: task.token, task: toVoidSolverTaskResult(task, task.taskId) };
    }

    if (isVoidSolverFailed(task.normalizedStatus)) {
        return { success: false, error: task.error, task: task.taskId ? toVoidSolverTaskResult(task, task.taskId) : undefined };
    }

    const taskId = task.taskId?.trim();
    if (!taskId || taskId.length > 256 || /[\r\n]/.test(taskId)) return { success: false, error: task.error };

    do {
        // VoidSolver requires at least 2s between polls to avoid temporary IP bans.
        await sleepImpl(2000, signal);
        task = parseVoidSolverTask(await requestVoidSolver(
            fetchImpl,
            `/gettaskresult?taskid=${encodeURIComponent(taskId)}`,
            apiKey,
            signal
        ));
    } while (isVoidSolverPending(task.normalizedStatus));

    if (!isVoidSolverSolved(task.normalizedStatus) || !task.token) {
        return { success: false, error: task.error, task: toVoidSolverTaskResult(task, taskId) };
    }

    return { success: true, token: task.token, task: toVoidSolverTaskResult(task, taskId) };
}

export function getProviderLabel(provider: string): string {
    if (provider === "nocaptchaai") return "NoCaptchaAI";
    if (provider === "voidsolver") return "VoidSolver";
    return "NoneCap";
}

export async function solveCaptchaRequest(
    input: SolveCaptchaInput,
    signal: AbortSignal,
    deps: SolverDeps = {}
): Promise<NativeCaptchaResponse> {
    const { provider, apiKey, proxy, sitekey, rqdata, pageUrl, userAgent } = input;
    if (provider === "nocaptchaai") {
        return { success: false, error: UNSUPPORTED_NOCAPTCHAAI_ERROR };
    }
    if (provider !== "nonecap" && provider !== "voidsolver") {
        return { success: false, error: "CAPTCHA service is invalid." };
    }

    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    const url = typeof pageUrl === "string" ? validatePageUrl(pageUrl) : null;
    if (!key || key.length > 512 || /[\r\n]/.test(key)) return { success: false, error: "CAPTCHA API key is invalid." };
    if (typeof sitekey !== "string" || !sitekey || sitekey.length > 256) return { success: false, error: "CAPTCHA site key is invalid." };
    if (proxy !== undefined && (typeof proxy !== "string" || proxy.length > 2048 || /[\r\n]/.test(proxy))) return { success: false, error: "CAPTCHA proxy is invalid." };
    if (rqdata !== undefined && (typeof rqdata !== "string" || rqdata.length > 20_000)) return { success: false, error: "CAPTCHA request data is invalid." };
    if (!url) return { success: false, error: "Discord page URL is invalid." };
    if (typeof userAgent !== "string" || userAgent.length > 512 || /[\r\n]/.test(userAgent)) return { success: false, error: "User agent is invalid." };

    const fetchImpl = deps.fetchImpl ?? fetch;
    const sleepImpl = deps.sleepImpl ?? defaultSleep;

    try {
        if (provider === "voidsolver") {
            return await solveWithVoidSolver(key, proxy?.trim() || undefined, sitekey, rqdata, url, signal, fetchImpl, sleepImpl);
        }
        return await solveWithNoneCap(key, proxy?.trim() || undefined, sitekey, rqdata, url, userAgent, signal, fetchImpl, sleepImpl);
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error && error.name === "AbortError"
                ? `${getProviderLabel(provider)} solve timed out.`
                : error instanceof Error
                    ? error.message
                    : "CAPTCHA solve failed."
        };
    }
}

export async function testCaptchaSolverRequest(
    provider: string,
    apiKey: string,
    signal: AbortSignal,
    deps: SolverDeps = {}
): Promise<NativeCaptchaTestResponse> {
    if (provider === "nocaptchaai") {
        return { success: false, error: UNSUPPORTED_NOCAPTCHAAI_ERROR };
    }
    if (provider !== "nonecap" && provider !== "voidsolver") {
        return { success: false, error: "CAPTCHA service is invalid." };
    }
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!key || key.length > 512 || /[\r\n]/.test(key)) {
        return { success: false, error: "CAPTCHA API key is invalid." };
    }

    const fetchImpl = deps.fetchImpl ?? fetch;
    try {
        if (provider === "voidsolver") {
            const data = await requestVoidSolver(fetchImpl, "/api/balance", key, signal);
            const balance = isRecord(data) && typeof data.balance === "number" && Number.isFinite(data.balance)
                ? data.balance
                : undefined;
            return {
                success: true,
                message: balance !== undefined
                    ? `VoidSolver connected (balance: $${balance.toFixed(2)}).`
                    : "VoidSolver connected."
            };
        }

        const data = await requestNoneCap(fetchImpl, `${NONECAP_BASE_URL}/v1/me`, key, signal);
        const credits = isRecord(data) && typeof data.credits_balance === "number" && Number.isFinite(data.credits_balance)
            ? data.credits_balance
            : undefined;
        const plan = isRecord(data) && isRecord(data.plan) ? data.plan : null;
        const remainingToday = plan && typeof plan.remaining_today === "number" && Number.isFinite(plan.remaining_today)
            ? plan.remaining_today
            : undefined;

        const details = [
            credits !== undefined ? `${credits} credits` : null,
            remainingToday !== undefined ? `${remainingToday} plan solves left today` : null
        ].filter(Boolean).join(", ");

        return {
            success: true,
            message: details ? `NoneCap connected (${details}).` : "NoneCap connected."
        };
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error && error.name === "AbortError"
                ? `${getProviderLabel(provider)} connection test timed out.`
                : error instanceof Error
                    ? error.message
                    : "CAPTCHA solver test failed."
        };
    }
}
