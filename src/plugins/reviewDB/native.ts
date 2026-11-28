/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";

const API_URL = "https://manti.vendicated.dev/api/reviewdb";

type RequestMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export async function requestReviewDb(
    _: IpcMainInvokeEvent,
    path: string,
    method: RequestMethod,
    token: string,
    body?: string
) {
    if (!path.startsWith("/") || path.includes("://")) {
        throw new Error("Invalid ReviewDB API path");
    }

    try {
        const headers: Record<string, string> = {
            Accept: "application/json",
        };

        if (token) headers.Authorization = token;
        if (body !== undefined) headers["Content-Type"] = "application/json";

        const res = await fetch(API_URL + path, {
            method,
            headers,
            body,
            redirect: "error",
        });

        return {
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            body: await res.text(),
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
