/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { IpcMainInvokeEvent, net } from "electron";

import type { NativeCordCatResult, NativeCordCatResultOk } from "./types";

const FETCH_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function getPluginSettings() {
    return RendererSettings.store.plugins?.DsaWarnings;
}

function getCordBaseUrl() {
    return getPluginSettings()?.cordCatApiBaseUrl || "https://api.cord.cat";
}

function getSafeCordQueryUrl(parsedId: string) {
    const url = new URL(`/api/v2/query/${encodeURIComponent(parsedId)}`, getCordBaseUrl());
    if (url.protocol !== "https:") throw new Error("CordCat API URL must use https.");
    return url.toString();
}

async function readCappedText(response: Response) {
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error("Response was too large.");

    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw new Error("Response was too large.");
    return text;
}

async function tryDirectFetch(url: string, headers: Record<string, string>): Promise<NativeCordCatResultOk> {
    const response = await net.fetch(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    return {
        ok: true,
        status: response.status,
        body: await readCappedText(response)
    };
}

async function tryNodeFetch(url: string, headers: Record<string, string>): Promise<NativeCordCatResultOk> {
    const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    return {
        ok: true,
        status: response.status,
        body: await readCappedText(response)
    };
}

function isLikelyTruncatedKey(key: string) {
    return key.startsWith("cc_") && /^[0-9a-f]+$/i.test(key.slice(3)) && key.slice(3).length % 2 !== 0;
}

function buildAuthError(status: number, apiKey: string): NativeCordCatResult {
    const hint = isLikelyTruncatedKey(apiKey)
        ? " Your saved key appears truncated (odd hex length). Copy the full key again from https://cord.cat/dashboard."
        : " Check or regenerate your key at https://cord.cat/dashboard.";
    return {
        ok: false,
        authError: true,
        error: `CordCat API key was rejected (HTTP ${status}).${hint}`
    };
}

export async function fetchCordCatQuery(_: IpcMainInvokeEvent, parsedId: string): Promise<NativeCordCatResult> {
    if (typeof parsedId !== "string" || !parsedId.trim()) {
        return { ok: false, error: "Invalid lookup ID." };
    }

    const url = getSafeCordQueryUrl(parsedId);
    const apiKey = getPluginSettings()?.cordCatApiKey;
    const trimmedKey = typeof apiKey === "string" ? apiKey.trim() : "";

    if (!trimmedKey) {
        return {
            ok: false,
            authError: true,
            error: "No CordCat API key configured. Open plugin settings and add your key from https://cord.cat/dashboard."
        };
    }

    const headers: Record<string, string> = {
        "Accept": "application/json",
        "X-API-Key": trimmedKey
    };

    const directResult = await tryDirectFetch(url, headers).catch(() => null);
    if (directResult) {
        if (directResult.status === 401) return buildAuthError(401, trimmedKey);
        if (directResult.status === 403 && !directResult.body.trimStart().startsWith("<")) {
            return buildAuthError(403, trimmedKey);
        }
        if (directResult.status !== 403) return directResult;
    }

    const nodeResult = await tryNodeFetch(url, headers).catch(() => null);
    if (nodeResult) {
        if (nodeResult.status === 401 || nodeResult.status === 403) {
            return buildAuthError(nodeResult.status, trimmedKey);
        }
        return nodeResult;
    }

    return {
        ok: false,
        error: `Could not reach CordCat at ${url}.`
    };
}
