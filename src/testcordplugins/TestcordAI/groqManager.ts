/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * groqManager.ts — Shared Groq API key + fetch manager
 *
 * Features:
 * - groqFetch: native IPC fetch (bypasses CORS in Electron), falls back to fetch
 * - groqChat: real Groq API chat completions (requires user API key)
 * - Legacy Groq key storage (shared with voiceDictation Whisper transcription)
 */

import { DataStore } from "@api/index";
import { Settings } from "@api/Settings";
import { sleep } from "@utils/misc";

import type { NativeGroqResponse } from "./native";

// ── Native IPC fetch (bypasses CORS in Electron) ─────────────────────────────

let _nativeGroqFetch: ((url: string, method: string, headers: Record<string, string>, body?: string) => Promise<NativeGroqResponse>) | null = null;

function getNativeFetch() {
    if (_nativeGroqFetch) return _nativeGroqFetch;
    try {
        const vn = (globalThis as any).VencordNative;
        if (vn?.pluginHelpers?.TestcordAI?.groqFetch) {
            _nativeGroqFetch = vn.pluginHelpers.TestcordAI.groqFetch;
            return _nativeGroqFetch;
        }
    } catch { /* renderer-only mode */ }
    return null;
}

export async function groqFetch(url: string, method: string, headers: Record<string, string>, body?: string): Promise<Response> {
    const native = getNativeFetch();
    if (native) {
        const res = await native(url, method, headers, body);
        if (res.error) throw new Error(res.error);
        return new Response(res.body, {
            status: res.status,
            headers: res.headers ?? {},
        });
    }
    return fetch(url, { method, headers, body });
}

// ── DataStore Keys ───────────────────────────────────────────────────────────

const DS_GROQ_KEY = "groq-shared-api-key";

// ── Lightweight queue ────────────────────────────────────────────────────────

let queue = Promise.resolve();
const MIN_DELAY_MS = 100;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(() => fn());
    queue = result.then(
        () => sleep(MIN_DELAY_MS),
        () => sleep(MIN_DELAY_MS),
    );
    return result;
}

// ── Groq key management ──────────────────────────────────────────────────────

let _settingsFallback: (() => string) | null = null;
export function registerSettingsFallback(fn: () => string) {
    _settingsFallback = fn;
}

export async function getGroqKey(): Promise<string> {
    const key = await DataStore.get(DS_GROQ_KEY) as string | null;
    if (key?.trim()) return key.trim();
    const settingsKey = (Settings.plugins.TestcordAI as { groqApiKey?: string; } | undefined)?.groqApiKey?.trim();
    if (settingsKey) return settingsKey;
    if (_settingsFallback) {
        const fallback = _settingsFallback()?.trim();
        if (fallback) return fallback;
    }
    return "";
}

export async function setGroqKey(key: string): Promise<void> {
    await DataStore.set(DS_GROQ_KEY, key.trim());
}

// ── Groq chat (real Groq API, requires user API key) ─────────────────────────

export interface GroqChatMessage {
    role: "system" | "user" | "assistant";
    content: string | any[];
}

export interface GroqCallOptions {
    messages: GroqChatMessage[];
    apiKey: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
}

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

export async function groqChat(opts: GroqCallOptions): Promise<string> {
    return enqueue(async () => {
        const { messages, apiKey, model = "llama-3.3-70b-versatile", temperature = 0.7, maxTokens = 1000 } = opts;
        const key = apiKey.trim();
        if (!key) throw new Error("Missing Groq API key. Add one in TestcordAI settings.");

        const res = await groqFetch(GROQ_API_URL, "POST", {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
        }, JSON.stringify({
            model,
            temperature,
            max_tokens: maxTokens,
            messages,
        }));

        if (!res.ok) {
            const body = await res.text().catch(() => "");
            throw new Error(`Groq API ${res.status}: ${body.slice(0, 200)}`);
        }

        const data = await res.json();
        return data.choices?.[0]?.message?.content?.trim() ?? "(empty response)";
    });
}

export interface ReadProviderResponseOptions {
    res: Response;
    onError?: (status: number, body: string) => Error;
}

/** Reads a provider response, gracefully falling back to raw text on parse failure. */
export async function readProviderResponse(res: Response): Promise<string> {
    const text = await res.text();
    try {
        const data = JSON.parse(text);
        return data.choices?.[0]?.message?.content?.trim()
            ?? data.response
            ?? data.content
            ?? data.message
            ?? text;
    } catch {
        return text || "(empty response)";
    }
}
