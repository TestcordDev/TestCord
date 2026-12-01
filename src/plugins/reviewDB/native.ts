/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readCappedText, safeFetch } from "@main/utils/safeFetch";
import { IpcMainInvokeEvent } from "electron";

const API_URL = "https://manti.vendicated.dev/api/reviewdb";
const ALLOWED_HOSTS = ["manti.vendicated.dev"] as const;

type RequestMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export async function requestReviewDb(
    _: IpcMainInvokeEvent,
    path: string,
    method: RequestMethod,
    token: string,
    body?: string
) {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("://")) {
        throw new Error("Invalid ReviewDB API path");
    }

    try {
        const headers: Record<string, string> = {
            Accept: "application/json",
        };

        if (token) headers.Authorization = token;
        if (body !== undefined) headers["Content-Type"] = "application/json";

        const res = await safeFetch(API_URL + path, {
            method,
            headers,
            body,
            allowedHosts: ALLOWED_HOSTS,
        });

        return {
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            body: await readCappedText(res),
        };
    } catch (error) {
        return {
            ok: false,
            status: 0,
            statusText: "Network Error",
            body: JSON.stringify({ message: String(error) }),
        };
    }
}
