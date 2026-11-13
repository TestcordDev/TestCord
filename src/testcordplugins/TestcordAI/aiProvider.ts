/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Settings } from "@api/Settings";

import { getGroqKey, groqChat, groqFetch } from "./groqManager";

// ── Provider registry ────────────────────────────────────────────────────────
// Groq is the kept provider. Kilo Code and Cline are added via live model discovery.

export const PROVIDER_OPTIONS = [
    { label: "Groq (API key)", value: "groq" },
] as const;

export const LOCAL_PROVIDER_OPTIONS = [
    { label: "Use TestcordAI settings", value: "testcord" },
    ...PROVIDER_OPTIONS,
] as const;

export const GROQ_MODEL_OPTIONS = [
    { label: "Llama 3.3 70B Versatile", value: "llama-3.3-70b-versatile", default: true },
    { label: "Llama 3.1 8B Instant", value: "llama-3.1-8b-instant" },
    { label: "Gemma 2 9B", value: "gemma2-9b-it" },
] as const;

// ── Types ────────────────────────────────────────────────────────────────────

export interface ChatMessage {
    role: "system" | "user" | "assistant";
    content: string | any[];
}

export interface TestcordChatOptions {
    messages: ChatMessage[];
    provider?: string;
    groqModel?: string;
    temperature?: number;
    maxTokens?: number;
    forceModel?: string;
}

interface TestcordAISettings {
    provider?: string;
    model?: string;
    groqModel?: string;
    groqApiKey?: string;
    temperature?: number;
}

// ── Live model discovery (subscription providers) ────────────────────────────

const KILO_MODELS_URL = "https://app.kilo.ai/config.json";
const CLINE_MODELS_URL = "https://api.cline.bot/api/v1/models";

interface DiscoveredModel {
    id: string;
    name?: string;
    contextWindow?: number;
    supportsImages?: boolean;
    inputPrice?: number;
    outputPrice?: number;
    free?: boolean;
}

interface ModelSource {
    label: string;
    fetch: () => Promise<DiscoveredModel[]>;
}

async function fetchKiloModels(): Promise<DiscoveredModel[]> {
    const res = await fetch(KILO_MODELS_URL, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw new Error(`Kilo models ${res.status}`);
    const data = await res.json();
    const models: any[] = data?.models ?? data ?? [];
    return models.map((m: any) => ({
        id: m.id ?? m.name ?? "",
        name: m.name ?? m.id ?? "",
        contextWindow: m.context_window ?? m.contextWindow ?? m.maxTokens,
        supportsImages: m.supports_images ?? m.supportsImages ?? false,
        inputPrice: m.input_price ?? m.inputPrice,
        outputPrice: m.output_price ?? m.outputPrice,
        free: Boolean(m.free) || m.price === 0,
    }));
}

async function fetchClineModels(): Promise<DiscoveredModel[]> {
    const res = await fetch(CLINE_MODELS_URL, {
        method: "GET",
        headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw new Error(`Cline models ${res.status}`);
    const data = await res.json();
    const models: any[] = data?.models ?? data ?? [];
    return models.map((m: any) => ({
        id: m.id ?? m.name ?? "",
        name: m.name ?? m.id ?? "",
        contextWindow: m.context_window ?? m.contextWindow ?? m.maxTokens,
        supportsImages: m.supports_images ?? m.supportsImages ?? false,
        inputPrice: m.input_price ?? m.inputPrice,
        outputPrice: m.output_price ?? m.outputPrice,
        free: m.free ?? false,
    }));
}

const MODEL_SOURCES: ModelSource[] = [
    { label: "Kilo Code", fetch: fetchKiloModels },
    { label: "Cline", fetch: fetchClineModels },
];

let _discoveryCache: { models: DiscoveredModel[]; ts: number } | null = null;
const DISCOVERY_TTL_MS = 5 * 60 * 1000;

export interface DiscoveredModelChoice {
    label: string;
    value: string;
}

/** Discovers live models from subscription providers (Kilo Code, Cline). */
export async function discoverModels(): Promise<DiscoveredModelChoice[]> {
    const now = Date.now();
    if (_discoveryCache && now - _discoveryCache.ts < DISCOVERY_TTL_MS) {
        return _discoveryCache.models.map(m => ({ label: m.name || m.id, value: m.id }));
    }

    const results: DiscoveredModel[] = [];
    await Promise.allSettled(MODEL_SOURCES.map(async source => {
        try {
            const found = await source.fetch();
            results.push(...found);
        } catch (e) {
            console.warn(`[TestcordAI] model discovery failed for ${source.label}:`, e);
        }
    }));

    // Deduplicate by id, keeping the first source that listed it.
    const seen = new Set<string>();
    const unique = results.filter(m => {
        if (!m.id || seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
    });

    const choices = unique.map(m => ({
        label: `${m.name || m.id}${m.free ? " (free)" : ""}`,
        value: m.id,
    }));

    _discoveryCache = { models: unique, ts: now };
    return choices;
}

/** Clears the model discovery cache so the next call re-fetches. */
export function resetModelDiscovery(): void {
    _discoveryCache = null;
}

// ── Provider option resolution ───────────────────────────────────────────────

export function resolveProviderOptions(opts: TestcordChatOptions): {
    provider: string;
    model: string;
    groqModel: string;
    groqApiKey: string;
    temperature?: number;
} {
    const testcord = Settings.plugins.TestcordAI as TestcordAISettings | undefined;
    const useTestcord = !opts.provider || opts.provider === "testcord";
    const provider = useTestcord ? testcord?.provider ?? "groq" : opts.provider ?? "groq";
    const groqModel = (useTestcord ? testcord?.groqModel : opts.groqModel?.trim() || testcord?.groqModel) || "llama-3.3-70b-versatile";
    return {
        provider,
        model: opts.forceModel ?? testcord?.model ?? "",
        groqModel,
        groqApiKey: (testcord?.groqApiKey ?? "").trim(),
        temperature: opts.temperature ?? (useTestcord ? testcord?.temperature : undefined),
    };
}

// ── Chat dispatch ────────────────────────────────────────────────────────────

export async function testcordChat(opts: TestcordChatOptions): Promise<string> {
    const resolved = resolveProviderOptions(opts);
    const temperature = resolved.temperature ?? 0.7;

    if (resolved.provider === "groq") {
        const apiKey = resolved.groqApiKey || await getGroqKey();
        return groqChat({
            messages: opts.messages,
            apiKey,
            model: opts.forceModel || resolved.groqModel,
            temperature,
            maxTokens: opts.maxTokens,
        });
    }

    throw new Error(`Unknown AI provider: ${resolved.provider}`);
}

export function effectiveProviderRequiresGroqKey(provider?: string): boolean {
    return resolveProviderOptions({ messages: [], provider }).provider === "groq";
}

export type Provider = typeof PROVIDER_OPTIONS[number]["value"];

export { groqChat, groqFetch };
