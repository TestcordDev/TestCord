/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";
import { isIPv4 } from "net";

export interface NativeGroqResponse {
    status: number;
    body: string;
    error?: string;
    headers?: Record<string, string>;
}

export async function groqFetch(
    _: IpcMainInvokeEvent,
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: string
): Promise<NativeGroqResponse> {
    try {
        const target = new URL(url);
        const configured = RendererSettings.store.plugins?.TestcordAI?.customBaseUrl;
        const base = typeof configured === "string" ? configured.trim().replace(/\/+$/, "") : "";
        const loopback = target.hostname === "localhost" || target.hostname === "[::1]"
            || (isIPv4(target.hostname) && target.hostname.startsWith("127."));
        const local = loopback && (target.protocol === "http:" || target.protocol === "https:")
            && !target.username && !target.password && !target.search && !target.hash
            && ((method === "GET" && url === `${base}/models`) || (method === "POST" && url === `${base}/chat/completions`));
        const options: RequestInit = {
            method,
            headers: {
                "Content-Type": "application/json",
                ...headers,
            },
            body,
        };
        const response = local
            ? await fetch(target, { ...options, redirect: "error" })
            : await safeFetch(url, options);
        return {
            status: response.status,
            body: await response.text(),
            headers: Object.fromEntries(response.headers.entries()),
        };
    } catch (error) {
        return {
            status: -1,
            body: "",
            error: error instanceof Error ? error.message : String(error),
        };
    }
}
