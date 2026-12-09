/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";

import { solveCaptchaRequest, testCaptchaSolverRequest } from "./captchaSolvers";
import type { NativeCaptchaResponse, NativeCaptchaTestResponse } from "./types";

export { startNightyAltDetection, stopNightyAltDetection, waitForNightyGiftCode } from "./nightyAlts";

const SOLVE_TIMEOUT_MS = 115_000;
const TEST_TIMEOUT_MS = 15_000;
const activeSolves = new Set<AbortController>();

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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SOLVE_TIMEOUT_MS);
    activeSolves.add(controller);

    try {
        return await solveCaptchaRequest(
            { provider, apiKey, proxy, sitekey, rqdata, pageUrl, userAgent },
            controller.signal
        );
    } finally {
        clearTimeout(timeout);
        activeSolves.delete(controller);
    }
}

export async function testCaptchaSolver(
    _: IpcMainInvokeEvent,
    provider: string,
    apiKey: string
): Promise<NativeCaptchaTestResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);

    try {
        return await testCaptchaSolverRequest(provider, apiKey, controller.signal);
    } finally {
        clearTimeout(timeout);
    }
}

export function cancelCaptchaSolves() {
    for (const controller of activeSolves) controller.abort();
    activeSolves.clear();
}

export async function sendWebhook(_: IpcMainInvokeEvent, webhookUrl: string, payload: string): Promise<{ status: number; data: string }> {
    try {
        const url = new URL(webhookUrl);
        url.searchParams.set("wait", "true");
        const response = await safeFetch(url.toString(), {
            allowedHosts: ["discord.com", "discordapp.com"],
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload
        });
        return { status: response.status, data: await response.text() };
    } catch (error) {
        return { status: -1, data: error instanceof Error ? error.message : String(error) };
    }
}

export async function cancelAll() {
    cancelCaptchaSolves();
}
