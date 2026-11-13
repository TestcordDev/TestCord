/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readCappedText, safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";
import { setTimeout as sleep } from "timers/promises";

import type { NativeCaptchaResponse, VoidSolverTaskResult } from "./types";

export { startNightyAltDetection, stopNightyAltDetection, waitForNightyGiftCode } from "./nightyAlts";

const NONECAP_SOLVES_URL = "https://api.nonecap.com/v1/solves";
const NOCAPTCHAAI_URL = "https://api.nocaptchaai.com";
const VOIDSOLVER_URL = "https://api.voidsolver.tech";
const MAX_RESPONSE_BYTES = 64 * 1024;
const SOLVE_TIMEOUT_MS = 115_000;
const activeSolves = new Set<AbortController>();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function validatePageUrl(pageUrl: string) {
    if (pageUrl.length > 2048) return null;
    try {
        const url = new URL(pageUrl);
        if (url.protocol !== "https:" || url.hostname !== "discord.com" && !url.hostname.endsWith(".discord.com")) return null;
        return url.toString();
    } catch {
        return null;
    }
}

function getErrorMessage(body: unknown, fallback: string) {
    if (!isRecord(body)) return fallback;
    if (typeof body.error === "string") return body.error;
    if (isRecord(body.error) && typeof body.error.message === "string") return body.error.message;
    if (isRecord(body.error) && typeof body.error.code === "string") return body.error.code;
    if (typeof body.errorDescription === "string") return body.errorDescription;
    if (typeof body.msg === "string") return body.msg;
    if (typeof body.message === "string") return body.message;
    return fallback;
}

async function readJson(response: Response): Promise<unknown> {
    if (!response.body) return null;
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

async function requestNoneCap(url: string, apiKey: string, signal: AbortSignal, body?: string) {
    const response = await fetch(url, {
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

function parseSolve(data: unknown) {
    if (!isRecord(data)) throw new Error("NoneCap returned an invalid response.");
    const payload = isRecord(data.data) ? data.data : data;
    const solution = isRecord(payload.solution) ? payload.solution : isRecord(data.solution) ? data.solution : null;
    const nestedToken = solution && typeof solution.token === "string" ? solution.token : null;
    const rawStatus = typeof payload.status === "string" ? payload.status : typeof data.status === "string" ? data.status : null;
    // Normalize status vocabulary across possible API variants.
    const status = rawStatus === "processing" ? "solving"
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

async function requestNoCaptchaAI(path: string, apiKey: string, signal: AbortSignal, body: Record<string, unknown>) {
    const response = await fetch(`${NOCAPTCHAAI_URL}${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ clientKey: apiKey, ...body }),
        redirect: "error",
        signal
    });
    const data = await readJson(response);
    if (!response.ok) {
        throw new Error(getErrorMessage(data, `NoCaptchaAI returned status ${response.status}.`));
    }
    return data;
}

function parseNoCaptchaAI(data: unknown) {
    if (!isRecord(data)) throw new Error("NoCaptchaAI returned an invalid response.");
    const solution = isRecord(data.solution) ? data.solution : null;
    return {
        taskId: typeof data.taskId === "string" ? data.taskId : null,
        status: typeof data.status === "string" ? data.status : null,
        token: solution && typeof solution.token === "string" ? solution.token : null,
        errorId: typeof data.errorId === "number" ? data.errorId : 0,
        error: getErrorMessage(data, "NoCaptchaAI could not solve the CAPTCHA.")
    };
}

async function requestVoidSolver(path: string, apiKey: string, signal: AbortSignal, body?: Record<string, unknown>) {
    const response = await fetch(`${VOIDSOLVER_URL}${path}`, {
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

function parseVoidSolver(data: unknown) {
    if (!isRecord(data)) throw new Error("VoidSolver returned an invalid response.");
    const payload = isRecord(data.data) ? data.data : data;
    const taskIdValue = payload.taskId ?? payload.task_id ?? payload.id;
    const taskId = typeof taskIdValue === "string"
        ? taskIdValue
        : typeof taskIdValue === "number" && Number.isFinite(taskIdValue)
            ? String(taskIdValue)
            : null;

    return {
        taskId,
        status: typeof payload.status === "string" ? payload.status : typeof data.status === "string" ? data.status : null,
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

function toVoidSolverTaskResult(task: ReturnType<typeof parseVoidSolver>, taskId: string): VoidSolverTaskResult {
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

async function solveWithNoneCap(apiKey: string, sitekey: string, rqdata: string | undefined, url: string, userAgent: string, signal: AbortSignal): Promise<NativeCaptchaResponse> {
    let solve = parseSolve(await requestNoneCap(
        `${NONECAP_SOLVES_URL}?wait=90`,
        apiKey,
        signal,
        JSON.stringify({
            type: rqdata ? "hcaptcha_enterprise" : "hcaptcha",
            sitekey,
            url,
            ...(rqdata ? { rqdata } : {}),
            user_agent: userAgent
        })
    ));

    // The initial POST with ?wait=90 may itself return a terminal "solved" response; accept it directly.
    const solveId = solve.id && solve.id.length <= 256 && !/[\r\n]/.test(solve.id) ? solve.id : null;

    // Immediate failure detection.
    if (solve.status === "failed" || solve.status === "cancelled" || solve.status === "expired") {
        return { success: false, error: solve.error };
    }

    while (solve.status === "pending" || solve.status === "solving") {
        if (!solveId) return { success: false, error: "NoneCap returned an invalid solve ID." };
        await sleep(2000, undefined, { signal });
        solve = parseSolve(await requestNoneCap(
            `${NONECAP_SOLVES_URL}/${encodeURIComponent(solveId)}`,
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

async function solveWithNoCaptchaAI(apiKey: string, sitekey: string, rqdata: string | undefined, url: string, userAgent: string, signal: AbortSignal): Promise<NativeCaptchaResponse> {
    let task = parseNoCaptchaAI(await requestNoCaptchaAI("/createTask", apiKey, signal, {
        task: {
            type: "HCaptchaTaskProxyLess",
            websiteURL: url,
            websiteKey: sitekey,
            userAgent,
            ...(rqdata ? { enterprisePayload: { rqdata } } : {})
        }
    }));

    if (task.errorId) return { success: false, error: task.error };
    if (!task.taskId || task.taskId.length > 256 || /[\r\n]/.test(task.taskId)) {
        return { success: false, error: "NoCaptchaAI returned an invalid task ID." };
    }
    const { taskId } = task;

    while (task.status === "idle" || task.status === "processing") {
        await sleep(3000, undefined, { signal });
        task = parseNoCaptchaAI(await requestNoCaptchaAI("/getTaskResult", apiKey, signal, { taskId }));
        if (task.errorId) return { success: false, error: task.error };
    }

    if (task.status !== "ready" || !task.token) {
        return { success: false, error: task.error };
    }

    return { success: true, token: task.token };
}

async function solveWithVoidSolver(apiKey: string, proxy: string | undefined, sitekey: string, rqdata: string | undefined, url: string, signal: AbortSignal): Promise<NativeCaptchaResponse> {
    let task = parseVoidSolver(await requestVoidSolver("/createtask", apiKey, signal, {
        site_url: url,
        site_key: sitekey,
        ...(proxy ? { proxy } : {}),
        ...(rqdata ? { rqdata } : {}),
        pow_type: "hsw"
    }));

    if (task.status === "success" && task.token && task.taskId) {
        return { success: true, token: task.token, task: toVoidSolverTaskResult(task, task.taskId) };
    }

    const taskId = task.taskId?.trim();
    if (!taskId || taskId.length > 256 || /[\r\n]/.test(taskId)) return { success: false, error: task.error };

    do {
        await sleep(2000, undefined, { signal });
        task = parseVoidSolver(await requestVoidSolver(
            `/gettaskresult?taskid=${encodeURIComponent(taskId)}`,
            apiKey,
            signal
        ));
    } while (task.status === "solving");

    if (task.status !== "success" || !task.token) {
        return { success: false, error: task.error, task: toVoidSolverTaskResult(task, taskId) };
    }

    return { success: true, token: task.token, task: toVoidSolverTaskResult(task, taskId) };
}

function getProviderLabel(provider: string) {
    if (provider === "nocaptchaai") return "NoCaptchaAI";
    if (provider === "voidsolver") return "VoidSolver";
    return "NoneCap";
}

export async function solveCaptcha(
    _: IpcMainInvokeEvent,
    provider: string,
    apiKey: string,
    proxy: string | undefined,
    sitekey: string,
    rqdata: string | undefined,
    pageUrl: string,
    userAgent: string
): Promise<NativeCaptchaResponse> {
    if (provider !== "nonecap" && provider !== "nocaptchaai" && provider !== "voidsolver") return { success: false, error: "CAPTCHA service is invalid." };
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    const url = typeof pageUrl === "string" ? validatePageUrl(pageUrl) : null;
    if (!key || key.length > 512 || /[\r\n]/.test(key)) return { success: false, error: "CAPTCHA API key is invalid." };
    if (typeof sitekey !== "string" || !sitekey || sitekey.length > 256) return { success: false, error: "CAPTCHA site key is invalid." };
    if (proxy !== undefined && (typeof proxy !== "string" || proxy.length > 2048 || /[\r\n]/.test(proxy))) return { success: false, error: "CAPTCHA proxy is invalid." };
    if (rqdata !== undefined && (typeof rqdata !== "string" || rqdata.length > 20_000)) return { success: false, error: "CAPTCHA request data is invalid." };
    if (!url) return { success: false, error: "Discord page URL is invalid." };
    if (typeof userAgent !== "string" || userAgent.length > 512 || /[\r\n]/.test(userAgent)) return { success: false, error: "User agent is invalid." };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SOLVE_TIMEOUT_MS);
    activeSolves.add(controller);

    try {
        if (provider === "nocaptchaai") return await solveWithNoCaptchaAI(key, sitekey, rqdata, url, userAgent, controller.signal);
        if (provider === "voidsolver") return await solveWithVoidSolver(key, proxy, sitekey, rqdata, url, controller.signal);
        return await solveWithNoneCap(key, sitekey, rqdata, url, userAgent, controller.signal);
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error && error.name === "AbortError"
                ? `${getProviderLabel(provider)} solve timed out.`
                : error instanceof Error
                    ? error.message
                    : "CAPTCHA solve failed."
        };
    } finally {
        clearTimeout(timeout);
        activeSolves.delete(controller);
    }
}

export function cancelCaptchaSolves() {
    for (const controller of activeSolves) controller.abort();
    activeSolves.clear();
}

const WEBHOOK_PATH_REGEX = /^\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;
const MAX_WEBHOOK_PAYLOAD_LENGTH = 32_768;

export async function sendWebhook(_: IpcMainInvokeEvent, webhookUrl: string, payload: string): Promise<{ status: number; data: string }> {
    try {
        if (typeof webhookUrl !== "string" || webhookUrl.length > 2048) {
            return { status: -1, data: "Webhook URL is invalid." };
        }
        if (typeof payload !== "string" || payload.length > MAX_WEBHOOK_PAYLOAD_LENGTH) {
            return { status: -1, data: "Webhook payload is too large." };
        }
        const url = new URL(webhookUrl);
        if (!WEBHOOK_PATH_REGEX.test(url.pathname)) {
            return { status: -1, data: "Webhook URL path is invalid." };
        }
        url.searchParams.set("wait", "true");
        const response = await safeFetch(url.toString(), {
            allowedHosts: ["discord.com", "discordapp.com"],
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
            signal: AbortSignal.timeout(10_000)
        });
        return { status: response.status, data: await readCappedText(response, MAX_RESPONSE_BYTES) };
    } catch (error) {
        return { status: -1, data: error instanceof Error ? error.message : String(error) };
    }
}

export async function cancelAll() {
    cancelCaptchaSolves();
}
