/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordRequestCoordinator } from "@api/index";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { LogIcon } from "@components/Icons";
import SettingsPlugin from "@plugins/_core/settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { removeFromArray } from "@utils/misc";
import { isStartupFirstRenderComplete, runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import { Button, ChannelStore, FluxDispatcher, GuildStore, IconUtils, MessageActions, MessageStore, NavigationRouter, PermissionsBits, PermissionStore, React, RestAPI, SelectedChannelStore, showToast, Toasts, UserStore } from "@webpack/common";

import { buildCaptchaHeaders, extractRestError, formatCaptchaRejectionDetail, parseCaptchaChallenge } from "./captcha";
import { AutoRedeemLegalWarning } from "./captchaWarning";
import { warmupChannels } from "./channelWarmup";
import { isExternalClaimed, onExternalClaimRelease } from "./claimFence";
import { createMessageCodeState, GIFT_FAST_CHECK, type GiftCodeMessage, MIN_GIFT_URL_LENGTH } from "./giftCodes";
import {
    createCaptchaShield,
    decideRedeemRoute,
    getMessageFreshnessMs,
    inspectLocalGiftRecord,
    type LocalGiftStatus,
} from "./redeemStrategy";
import { addLog, loadLogs, type RedeemPath, type RedeemType } from "./store";
import type { CaptchaProvider, ClaimInfo, NightyGiftDetection, VoidSolverTaskResult } from "./types";
import { sendClaimWebhook, sendTestWebhook } from "./webhook";

const Native = VencordNative?.pluginHelpers?.AutoRedeem as PluginNative<typeof import("./native")> | undefined;
const GiftCodeStore = findStoreLazy("GiftCodeStore") as { get?(code: string): unknown; } | undefined;

const logger = new Logger("AutoRedeem");

const messageCodeState = createMessageCodeState();
const captchaShield = createCaptchaShield();
const SETTINGS_KEY = "autoredeem_logs";
let altListenerId = 0;
let voidSolverTask: VoidSolverTaskResult | undefined;
let logsHydrationPromise: Promise<void> = Promise.resolve();
let interceptorInstalled = false;

interface IMessageCreate {
    type: "MESSAGE_CREATE";
    optimistic: boolean;
    channelId: string;
    guildId: string;
    message: Message;
}

interface GiftPrecheckBody {
    redeemed?: boolean;
    uses?: number | null;
    max_uses?: number | null;
    expires_at?: string | null;
}

function classifyGift(data: unknown): RedeemType {
    const value = data as { subscription_plan?: { name?: unknown; }; store_listing?: { sku?: { name?: unknown; }; }; } | null;
    const rawName = value?.subscription_plan?.name ?? value?.store_listing?.sku?.name;
    const name = typeof rawName === "string" ? rawName.toLowerCase() : "";
    if (name.includes("nitro") || name.includes("boost")) return "nitro";
    if (name.includes("decoration") || name.includes("avatar") || name.includes("profile")) return "decoration";
    return "other";
}

function getCaptchaProviderLabel(provider: CaptchaProvider): string {
    switch (provider) {
        case "voidsolver": return "VoidSolver";
        case "nocaptchaai": return "NoCaptchaAI";
        default: return "NoneCap";
    }
}

function handleCaptchaKeyChanged() {
    if (!getCaptchaApiKey()) return;
    clearCaptchaRetry();
    captchaRetryAttempt = 0;
    if (!captchaPaused) return;
    captchaPaused = false;
    pauseToastShown = false;
    pumpQueue();
    requestWarmup();
}

function TestCaptchaSolverButton() {
    const { captchaProvider, noneCapApiKey, noCaptchaAiApiKey, voidSolverApiKey } = settings.use([
        "captchaProvider",
        "noneCapApiKey",
        "noCaptchaAiApiKey",
        "voidSolverApiKey",
    ]);
    const [testing, setTesting] = React.useState(false);

    const provider = captchaProvider as CaptchaProvider;
    const apiKey = (
        provider === "voidsolver" ? voidSolverApiKey
            : provider === "nocaptchaai" ? noCaptchaAiApiKey
                : noneCapApiKey
    ).trim();
    const disabled = testing || !Native || apiKey.length === 0;

    return (
        <Button
            disabled={disabled}
            onClick={() => {
                if (!Native) {
                    showToast("CAPTCHA solver testing requires desktop native support.", Toasts.Type.FAILURE);
                    return;
                }
                setTesting(true);
                void Native.testCaptchaSolver(provider, apiKey)
                    .then(result => {
                        if (result.success) {
                            showToast(result.message || `${getCaptchaProviderLabel(provider)} connected.`, Toasts.Type.SUCCESS);
                        } else {
                            showToast(result.error || `${getCaptchaProviderLabel(provider)} test failed.`, Toasts.Type.FAILURE);
                        }
                    })
                    .catch((error: unknown) => {
                        showToast(error instanceof Error ? error.message : "Failed to test CAPTCHA solver.", Toasts.Type.FAILURE);
                    })
                    .finally(() => setTesting(false));
            }}
        >
            {testing ? "Testing CAPTCHA Solver..." : "Test CAPTCHA Solver"}
        </Button>
    );
}

function TestWebhookButton() {
    const { webhookUrl } = settings.use(["webhookUrl"]);
    const disabled = webhookUrl.trim().length === 0;

    return (
        <Button
            disabled={disabled}
            onClick={() => {
                void sendTestWebhook(webhookUrl)
                    .then(() => showToast("Test webhook sent successfully.", Toasts.Type.SUCCESS))
                    .catch((error: unknown) => showToast(error instanceof Error ? error.message : "Failed to send test webhook.", Toasts.Type.FAILURE));
            }}
        >
            Send Test Webhook
        </Button>
    );
}

const settings = definePluginSettings({
    fastFreshRedeem: {
        type: OptionType.BOOLEAN,
        description: "Smart Fast-Path (Recommended): skip the extra GET precheck on fresh, plausible live drops (<15s old) to claim in 1 round-trip instead of 2, while prevalidating stale/warmup/suspicious links.",
        default: false,
    },
    captchaShield: {
        type: OptionType.BOOLEAN,
        description: "Adaptive CAPTCHA Shield: automatically falls back to safe prevalidation for suspicious/fake codes, multi-code messages, repeat invalid-code authors/channels, or after recent invalid/CAPTCHA hits.",
        default: false,
    },
    keepConnectionWarm: {
        type: OptionType.BOOLEAN,
        description: "Keep Discord's API TLS/HTTP2 connection warm in the background so live drops don't pay a cold handshake.",
        default: true,
        onChange(value) {
            if (!started) return;
            if (value) startConnectionKeepalive();
            else stopConnectionKeepalive();
        },
    },
    speedMode: {
        type: OptionType.BOOLEAN,
        description: "Blazing fast mode: parallel redemption with higher concurrency and no inter-request delay. Disable prevalidate too to skip all safety checks (raises captcha risk).",
        default: false,
    },
    maxConcurrency: {
        type: OptionType.SLIDER,
        description: "How many gifts to redeem at once while a fast mode is active.",
        default: 5,
        markers: [1, 5, 10, 15, 20],
        stickToMarkers: false,
    },
    instantMode: {
        type: OptionType.BOOLEAN,
        description: "Instant Internet Mode: load one newest page from every readable channel and redeem with a rolling worker pool (still prevalidates cold warmup history when prevalidate is enabled).",
        default: false,
        onChange(value) {
            if (value) requestWarmup();
        },
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Ignore gifts sent by yourself",
        default: true,
    },
    ignoreBots: {
        type: OptionType.BOOLEAN,
        description: "Ignore gifts sent by bots",
        default: false,
    },
    prevalidate: {
        type: OptionType.BOOLEAN,
        description: "Pre-check cold, stale, warmup, and suspicious gift codes before redeeming (and all codes when Smart Fast-Path is off or CAPTCHA Shield triggers).",
        default: true,
    },
    notifyOnRedeem: {
        type: OptionType.BOOLEAN,
        description: "Show a desktop notification when successfully redeeming a gift",
        default: true,
    },
    notifyOnFail: {
        type: OptionType.BOOLEAN,
        description: "Show a desktop notification when failing to redeem a gift",
        default: true,
    },
    captchaProvider: {
        type: OptionType.SELECT,
        description: "Service used to solve gift redemption hCaptchas.",
        options: [
            { label: "NoneCap", value: "nonecap", default: true },
            { label: "VoidSolver", value: "voidsolver" },
        ],
        onChange: handleCaptchaKeyChanged,
    },
    noneCapApiKey: {
        type: OptionType.STRING,
        description: "NoneCap API key for automatically solving CAPTCHAs. Leave empty to retry challenged gifts with backoff.",
        default: "",
        placeholder: "nc_live_...",
        hidden: () => settings.store.captchaProvider !== "nonecap",
        componentProps: {
            type: "password",
            autoComplete: "new-password",
        },
        restartNeeded: false,
        onChange: handleCaptchaKeyChanged,
    },
    noneCapProxy: {
        type: OptionType.STRING,
        description: "Optional sticky proxy sent to NoneCap in http://user:pass@ip:port format.",
        default: "",
        placeholder: "http://user:pass@ip:port",
        hidden: () => settings.store.captchaProvider !== "nonecap",
    },
    noCaptchaAiApiKey: {
        type: OptionType.STRING,
        description: "Legacy NoCaptchaAI API key (unsupported for hCaptcha token tasks).",
        default: "",
        placeholder: "nocap_...",
        hidden: true,
        componentProps: {
            type: "password",
            autoComplete: "new-password",
        },
        restartNeeded: false,
        onChange: handleCaptchaKeyChanged,
    },
    voidSolverApiKey: {
        type: OptionType.STRING,
        description: "VoidSolver API key for automatically solving CAPTCHAs. Leave empty to retry challenged gifts with backoff.",
        default: "",
        placeholder: "VoidSolver API key",
        hidden: () => settings.store.captchaProvider !== "voidsolver",
        componentProps: {
            type: "password",
            autoComplete: "new-password",
        },
        restartNeeded: false,
        onChange: handleCaptchaKeyChanged,
    },
    voidSolverProxy: {
        type: OptionType.STRING,
        description: "Optional proxy sent to VoidSolver in http://user:pass@ip:port format.",
        default: "",
        placeholder: "http://user:pass@ip:port",
        hidden: () => settings.store.captchaProvider !== "voidsolver",
    },
    testCaptchaSolver: {
        type: OptionType.COMPONENT,
        description: "Verify your CAPTCHA solver API key and check remaining balance.",
        component: TestCaptchaSolverButton,
    },
    webhookUrl: {
        type: OptionType.STRING,
        description: "Discord webhook URL to notify after each redeem attempt. Leave empty to disable.",
        default: "",
        restartNeeded: false,
    },
    testWebhook: {
        type: OptionType.COMPONENT,
        description: "Send a test message to the configured webhook.",
        component: TestWebhookButton,
    },
    watchNightyAlts: {
        type: OptionType.BOOLEAN,
        description: "Also claim gift codes your Nighty alt accounts detect. Windows only, and needs Nighty's Nitro Sniper log to exist.",
        default: false,
    },
});

function getCaptchaProvider(): CaptchaProvider {
    return settings.store.captchaProvider as CaptchaProvider;
}

function getCaptchaApiKey() {
    switch (settings.store.captchaProvider) {
        case "nocaptchaai": return settings.store.noCaptchaAiApiKey.trim();
        case "voidsolver": return settings.store.voidSolverApiKey.trim();
        default: return settings.store.noneCapApiKey.trim();
    }
}

function getCaptchaProxy(): string | undefined {
    switch (settings.store.captchaProvider) {
        case "voidsolver": return settings.store.voidSolverProxy.trim() || undefined;
        case "nonecap": return settings.store.noneCapProxy.trim() || undefined;
        default: return undefined;
    }
}

const TERMINAL_CAP = 5000;
const UNCERTAIN_TTL = 10 * 60_000;
const terminalCodes = new Set<string>();
const uncertainUntil = new Map<string, number>();
const uncertainMessages = new Map<string, string>();
interface ActiveJob {
    jobId: number;
    generation: number;
}
const activeJobs = new Map<string, ActiveJob>();
let nextJobId = 1;

function codeKey(code: string) {
    return code.toUpperCase();
}

function rememberTerminal(code: string, uncertain = false, messageId?: string) {
    const key = codeKey(code);
    terminalCodes.delete(key);
    terminalCodes.add(key);
    if (uncertain && messageId) {
        uncertainUntil.set(key, Date.now() + UNCERTAIN_TTL);
        uncertainMessages.set(key, messageId);
    } else {
        uncertainUntil.delete(key);
        uncertainMessages.delete(key);
    }
    while (terminalCodes.size > TERMINAL_CAP) {
        const oldest = terminalCodes.values().next().value;
        if (oldest === undefined) break;
        terminalCodes.delete(oldest);
        uncertainUntil.delete(oldest);
        const messageId = uncertainMessages.get(oldest);
        if (messageId) messageCodeState.release(messageId, oldest);
        uncertainMessages.delete(oldest);
    }
}

function isKnownCode(code: string) {
    const key = codeKey(code);
    const expiry = uncertainUntil.get(key);
    if (expiry !== undefined) {
        if (expiry > Date.now()) return true;
        uncertainUntil.delete(key);
        const messageId = uncertainMessages.get(key);
        if (messageId) messageCodeState.release(messageId, code);
        uncertainMessages.delete(key);
        terminalCodes.delete(key);
    }
    return terminalCodes.has(key) || activeJobs.has(key);
}

const QUEUE_CAP = 1000;
const queue: QueueItem[] = [];
const DEFERRED_CAP = 2000;
type DeferredMessage = { message: Message; guildId?: string; };
const deferredMessages = new Map<string, DeferredMessage>();
const pendingObservations = new Map<string, DeferredMessage>();
let drainingDeferred = false;
let running = 0;
let generation = 0;
let started = false;
let nextSerialStart = 0;
let pumpTimer: ReturnType<typeof setTimeout> | undefined;
let pumpTimerAt = 0;
let captchaPaused = false;
const CAPTCHA_RETRY_DELAYS = [5_000, 15_000, 60_000, 300_000];
// Cap on the retry delay while a *fresh* code is still waiting. A gift disappears from a
// sniper's reach in seconds, so the long escalation only makes sense for a cold backlog.
const FRESH_CAPTCHA_RETRY_MS = 2_000;
let captchaRetryTimer: ReturnType<typeof setTimeout> | undefined;
let captchaRetryAttempt = 0;
let blockedUntil = 0;
let pauseToastShown = false;
let resumeTimer: ReturnType<typeof setTimeout> | undefined;
let queueFullWarningShown = false;
let deferredLimitWarningShown = false;
type CaptchaSolveResult = { success: boolean; token?: string; error?: string; task?: VoidSolverTaskResult; };
let captchaSolvePromise: Promise<CaptchaSolveResult> | null = null;

interface QueueItem {
    jobId: number;
    generation: number;
    code: string;
    source: "discord" | "nighty";
    channelId?: string;
    messageId?: string;
    guildId?: string;
    authorId?: string;
    authorBot?: boolean;
    readyAt?: number;
    submitted?: boolean;
    uncertain?: boolean;
    immediate?: boolean;
    messageAgeMs?: number | null;
    codesInMessage?: number;
    detectedAt?: number;
    localGiftStatus?: LocalGiftStatus;
    prechecked?: boolean;
    path?: RedeemPath;
    nighty?: NightyGiftDetection;
}

const LIVE_FAST_LANE_CONCURRENCY = 3;

function isPaused() {
    return captchaPaused || blockedUntil > Date.now();
}

function schedulePump(delay = 0) {
    const target = Date.now() + Math.max(0, delay);
    if (pumpTimer !== undefined) {
        if (target >= pumpTimerAt) return;
        clearTimeout(pumpTimer);
    }
    pumpTimerAt = target;
    pumpTimer = setTimeout(() => {
        pumpTimer = undefined;
        pumpTimerAt = 0;
        pumpQueue();
    }, Math.max(0, target - Date.now()));
}

function getConcurrency() {
    if (!settings.store.instantMode && !settings.store.speedMode) return 1;
    return Math.max(1, Math.min(20, Math.round(settings.store.maxConcurrency)));
}

function getEffectiveConcurrency(hasReadyImmediate: boolean) {
    const base = getConcurrency();
    return hasReadyImmediate ? Math.max(base, LIVE_FAST_LANE_CONCURRENCY) : base;
}

function pumpQueue() {
    if (!started || isPaused()) return;

    while (queue.length > 0) {
        const now = Date.now();
        const isReady = (item: QueueItem) => !item.readyAt || item.readyAt <= now;
        // A gift that just landed in chat must not queue behind a channel warmup sweep or deferred drain.
        let index = queue.findIndex(item => item.immediate && isReady(item));
        const hasReadyImmediate = index >= 0;
        if (running >= getEffectiveConcurrency(hasReadyImmediate)) break;

        if (!hasReadyImmediate) {
            if (running >= getConcurrency()) break;
            index = queue.findIndex(isReady);
        }
        if (index < 0) {
            let nextReady = Infinity;
            for (const candidate of queue) {
                if (candidate.readyAt != null && candidate.readyAt > now && candidate.readyAt < nextReady) {
                    nextReady = candidate.readyAt;
                }
            }
            if (Number.isFinite(nextReady)) schedulePump(nextReady - now);
            return;
        }

        const candidate = queue[index];
        // The serial pacing only exists to look human when draining a backlog. A code that
        // just appeared in chat is racing other snipers, and a 1-1200ms random delay here is
        // the difference between winning it and losing it.
        const fast = settings.store.instantMode || settings.store.speedMode;
        if (!fast && !candidate.immediate && running === 0) {
            const wait = nextSerialStart - Date.now();
            if (wait > 0) {
                schedulePump(wait);
                return;
            }
            nextSerialStart = Date.now() + jitter(1, 1200);
        }

        const [item] = queue.splice(index, 1);
        running++;
        void handleRedeem(item, item.generation)
            .catch(error => logger.error("AutoRedeem worker failed:", error))
            .finally(() => {
                if (item.generation === generation) {
                    running--;
                    drainDeferredMessages();
                    pumpQueue();
                } else {
                    if (activeJobs.get(codeKey(item.code))?.jobId === item.jobId) {
                        if (item.uncertain) rememberTerminal(item.code, true, item.messageId);
                        activeJobs.delete(codeKey(item.code));
                    }
                    if (started) {
                        drainDeferredMessages();
                        pumpQueue();
                    }
                }
            });
    }
    if (queue.length === 0) {
        queueFullWarningShown = false;
        if (!drainingDeferred && (deferredMessages.size > 0 || pendingObservations.size > 0)) {
            drainDeferredMessages();
        }
    }
}

function requeueItem(item: QueueItem, readyAt: number) {
    if (!started || item.generation !== generation) return;
    item.readyAt = Math.max(item.readyAt ?? 0, readyAt);
    if (queue.length + running > QUEUE_CAP) logger.debug("AutoRedeem retry temporarily exceeds the queue budget.");
    queue.push(item);
    schedulePump(Math.max(0, item.readyAt - Date.now()));
}

function finishItem(item: QueueItem) {
    if (activeJobs.get(codeKey(item.code))?.jobId === item.jobId) {
        activeJobs.delete(codeKey(item.code));
        rememberTerminal(item.code, item.uncertain === true, item.messageId);
    }
}

function jitter(minMs: number, maxMs: number) {
    return minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs));
}

// Keep the same-origin credentialed TLS 1.3 / HTTP/2 socket to Discord's API warm so
// live gift drops never pay a cold TCP+TLS handshake (50-150ms+). Uses the unauthenticated
// /api/v9/gateway endpoint with same-origin credentials mode so Chromium reuses the exact
// socket pool as RestAPI without touching user-scoped rate-limit buckets.
const CONNECTION_WARMUP_STALE_MS = 35_000;
const CONNECTION_KEEPALIVE_INTERVAL_MS = 45_000;
let lastConnectionWarmupAt = 0;
let lastApiActivityAt = 0;
let connectionKeepaliveTimer: ReturnType<typeof setInterval> | undefined;

function markApiActivity() {
    lastApiActivityAt = Date.now();
}

function resolveDiscordApiGatewayUrl(): string | null {
    try {
        const apiEndpoint = (window as unknown as { GLOBAL_ENV?: { API_ENDPOINT?: string; }; }).GLOBAL_ENV?.API_ENDPOINT;
        if (typeof apiEndpoint === "string" && apiEndpoint.length > 0) {
            const base = apiEndpoint.startsWith("//")
                ? `${location.protocol}${apiEndpoint}`
                : apiEndpoint.startsWith("/")
                    ? `${location.origin}${apiEndpoint}`
                    : apiEndpoint;
            return `${base.replace(/\/+$/, "")}/v9/gateway`;
        }
        if (location.protocol === "https:") {
            return `${location.origin}/api/v9/gateway`;
        }
    } catch {
        // Fall through to RestAPI fallback.
    }
    return null;
}

function warmupConnection(force = false) {
    if (!force && !settings.store.keepConnectionWarm) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (!force && isPaused()) return;
    const now = Date.now();
    if (!force && now - Math.max(lastConnectionWarmupAt, lastApiActivityAt) < CONNECTION_WARMUP_STALE_MS) return;
    lastConnectionWarmupAt = now;

    const gatewayUrl = resolveDiscordApiGatewayUrl();
    if (gatewayUrl && typeof fetch === "function") {
        void fetch(gatewayUrl, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
        }).catch(error => logger.debug("AutoRedeem connection keepalive failed:", error));
        return;
    }

    TestcordRequestCoordinator.request({
        key: "discord:warmup:gateway",
        ttlMs: 10_000,
        run: () => RestAPI.get({ url: "/gateway", retries: 0 }),
    }).catch(error => logger.debug("AutoRedeem connection warmup failed:", error));
}

let cancelDeferredKeepalive: (() => void) | undefined;

function startConnectionKeepalive() {
    stopConnectionKeepalive();
    if (!settings.store.keepConnectionWarm) return;
    if (!isStartupFirstRenderComplete()) {
        const jobGeneration = generation;
        cancelDeferredKeepalive = runAfterFirstRender(() => {
            cancelDeferredKeepalive = undefined;
            if (started && jobGeneration === generation && settings.store.keepConnectionWarm) {
                startConnectionKeepalive();
            }
        }, { delayMs: 1000, fallbackMs: 12_000 });
        return;
    }
    warmupConnection(true);
    connectionKeepaliveTimer = setInterval(() => {
        if (!started || !settings.store.keepConnectionWarm) return;
        warmupConnection(false);
    }, CONNECTION_KEEPALIVE_INTERVAL_MS);
}

function stopConnectionKeepalive() {
    cancelDeferredKeepalive?.();
    cancelDeferredKeepalive = undefined;
    if (connectionKeepaliveTimer !== undefined) {
        clearInterval(connectionKeepaliveTimer);
        connectionKeepaliveTimer = undefined;
    }
}

function handleWindowFocus() {
    warmupConnection();
}

function handleWindowOnline() {
    warmupConnection(true);
}

function getRetryAt(error: unknown): number {
    const { body, headers } = extractRestError(error);
    const retryAfterHeader = headers?.["retry-after"] ?? headers?.["Retry-After"];
    const retryAfter = Number(body?.retry_after ?? retryAfterHeader ?? 0);
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.max(retryAfter * 1000, 1000) : 1000;
    return Date.now() + waitMs;
}

function clearPendingQueue() {
    for (const item of queue) cancelItem(item);
    queue.length = 0;
}

function clearCaptchaRetry() {
    if (captchaRetryTimer !== undefined) clearTimeout(captchaRetryTimer);
    captchaRetryTimer = undefined;
}

function pauseForCaptcha(reason: string, retryLater: boolean) {
    captchaPaused = true;
    if (!pauseToastShown) {
        pauseToastShown = true;
        showToast(`AutoRedeem paused: ${reason}`, Toasts.Type.FAILURE);
        logger.warn(`Paused: ${reason}`);
    }
    if (!retryLater || captchaRetryTimer !== undefined) return;

    // Failed CAPTCHA codes are marked terminal via failItem so we don't hammer Discord's
    // endpoint; this timer only unpauses the queue for *subsequent* codes after a cooldown.
    // Keep the cooldown short while a fresh code is waiting in the queue.
    const delay = queue.some(item => item.immediate)
        ? Math.min(FRESH_CAPTCHA_RETRY_MS, CAPTCHA_RETRY_DELAYS[captchaRetryAttempt] ?? Infinity)
        : CAPTCHA_RETRY_DELAYS[Math.min(captchaRetryAttempt, CAPTCHA_RETRY_DELAYS.length - 1)];
    captchaRetryAttempt++;
    captchaRetryTimer = setTimeout(() => {
        captchaRetryTimer = undefined;
        if (!started || !captchaPaused) return;
        captchaPaused = false;
        pauseToastShown = false;
        pumpQueue();
        requestWarmup();
    }, delay);
}

function notifyPaused(reason: string, resumeAt: number) {
    const pauseGeneration = generation;
    blockedUntil = Math.max(blockedUntil, resumeAt);

    if (!pauseToastShown) {
        pauseToastShown = true;
        showToast(`AutoRedeem paused: ${reason}`, Toasts.Type.FAILURE);
        logger.warn(`Paused: ${reason}`);
    }

    if (resumeTimer !== undefined) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
        resumeTimer = undefined;
        if (!started || pauseGeneration !== generation) return;
        if (Date.now() < blockedUntil) {
            notifyPaused(reason, blockedUntil);
            return;
        }
        blockedUntil = 0;
        if (!captchaPaused) pauseToastShown = false;
        pumpQueue();
        if (!captchaPaused) requestWarmup();
    }, Math.max(0, blockedUntil - Date.now()));
}

function resumeAfterCaptcha() {
    clearCaptchaRetry();
    captchaRetryAttempt = 0;
    captchaPaused = false;
    captchaSolvePromise = null;
    pauseToastShown = false;
    pumpQueue();
    requestWarmup();
}

async function trySolveCaptcha(sitekey: string, rqdata: string | undefined, pageUrl: string): Promise<CaptchaSolveResult> {
    const provider = getCaptchaProvider();
    if (provider === "nocaptchaai") {
        return {
            success: false,
            error: "NoCaptchaAI does not support hCaptcha token tasks (/createTask). Switch AutoRedeem's CAPTCHA service to NoneCap or VoidSolver.",
        };
    }

    const apiKey = getCaptchaApiKey();
    if (!apiKey) return { success: false, error: "" };
    if (!Native) {
        return { success: false, error: "Automatic CAPTCHA solving requires desktop native support." };
    }

    return Native.solveCaptcha(
        provider,
        apiKey,
        getCaptchaProxy(),
        sitekey,
        rqdata,
        pageUrl,
        navigator.userAgent
    );
}

function buildClaimInfo(item: QueueItem): ClaimInfo {
    const currentUser = UserStore.getCurrentUser();
    if (item.nighty) {
        return {
            code: item.code,
            source: "nighty",
            channelName: item.nighty.channelName,
            guildName: item.nighty.guildName,
            authorName: item.nighty.authorName,
            detectedAccount: item.nighty.accountName,
        };
    }

    const author = item.authorId ? UserStore.getUser(item.authorId) : undefined;
    return {
        code: item.code,
        source: "discord",
        channelId: item.channelId,
        channelName: item.channelId ? ChannelStore.getChannel(item.channelId)?.name : undefined,
        messageId: item.messageId,
        guildId: item.guildId,
        guildName: item.guildId ? GuildStore.getGuild(item.guildId)?.name : undefined,
        authorId: item.authorId,
        authorName: author?.globalName ?? author?.username,
        authorAvatarUrl: author ? IconUtils.getUserAvatarURL(author, false, 128) : undefined,
        detectedAccount: currentUser?.globalName ?? currentUser?.username,
        detectedAccountId: currentUser?.id,
    };
}

function notifyClaimWebhook(result: "claimed" | "failed", item: QueueItem, giftType: string | null, error?: string, task?: VoidSolverTaskResult) {
    if (!settings.store.webhookUrl.trim()) return;
    void sendClaimWebhook(settings.store.webhookUrl, result, buildClaimInfo(item), giftType, error, task)
        .catch(webhookError => logger.debug("AutoRedeem webhook failed:", webhookError));
}

function checkLocalGiftStore(code: string): LocalGiftStatus {
    try {
        return inspectLocalGiftRecord(GiftCodeStore?.get?.(code));
    } catch {
        return "unknown";
    }
}

function getItemLatencyMs(item: QueueItem): number | undefined {
    if (item.detectedAt === undefined) return undefined;
    return Math.max(0, Math.round(performance.now() - item.detectedAt));
}

async function precheckGift(code: string): Promise<{ ok: boolean; data?: GiftPrecheckBody; reason?: string; retryAt?: number; captcha?: boolean; }> {
    markApiActivity();
    try {
        const { body } = await TestcordRequestCoordinator.request<{ body?: GiftPrecheckBody; }>({
            key: `discord:gift-precheck:${code}`,
            ttlMs: 60_000,
            run: () => RestAPI.get({
                url: `/entitlements/gift-codes/${code}?with_application=false&with_subscription_plan=false`,
                retries: 0,
                rejectWithError: true,
            }) as Promise<{ body?: GiftPrecheckBody; }>,
        });
        if (body?.redeemed) return { ok: false, data: body, reason: "already claimed" };
        if (body?.uses != null && body?.max_uses != null && body.uses >= body.max_uses) {
            return { ok: false, data: body, reason: "already claimed" };
        }
        if (body?.expires_at && Date.parse(body.expires_at) < Date.now()) {
            return { ok: false, data: body, reason: "expired" };
        }
        return { ok: true, data: body };
    } catch (error: unknown) {
        const { body, status } = extractRestError(error);
        if (parseCaptchaChallenge(body, status)) {
            return { ok: true, captcha: true, reason: "captcha required" };
        }
        const msg = typeof body?.message === "string" ? body.message : "";
        const codeName = typeof body?.code === "string" ? body.code : "";
        if (status === 429 || status >= 500) {
            return { ok: false, reason: "precheck rate limited", retryAt: getRetryAt(error) };
        }
        if (status === 404 || /unknown/i.test(msg) || /invalid/i.test(msg)) {
            return { ok: false, reason: "invalid code" };
        }
        return { ok: true, reason: codeName || msg || undefined };
    }
}

function isCurrentJob(item: QueueItem, jobGeneration: number) {
    return started && jobGeneration === generation && item.generation === generation;
}

function getErrorMessage(error: unknown): string {
    return extractRestError(error).message ?? "Unknown error";
}

function buildNotificationClick(item: QueueItem) {
    if (!item.channelId || !item.messageId) return undefined;
    const target = `/channels/${item.guildId ?? "@me"}/${item.channelId}/${item.messageId}`;
    return () => NavigationRouter.transitionTo(target);
}

async function completeRedeem(item: QueueItem, body: unknown, jobGeneration: number) {
    if (!isCurrentJob(item, jobGeneration)) {
        finishItem(item);
        return;
    }
    const { code, channelId, messageId } = item;
    const giftType = classifyGift(body);
    const latencyMs = getItemLatencyMs(item);
    captchaShield.recordSuccess();
    clearCaptchaRetry();
    captchaRetryAttempt = 0;
    finishItem(item);
    const fast = settings.store.speedMode || settings.store.instantMode;
    try {
        addLog({ code, status: "success", type: giftType, channelId, messageId, latencyMs, path: item.path });
        if (!fast) showToast(`Redeemed gift: ${code}`, Toasts.Type.SUCCESS);
        logger.info(`Redeemed gift code: ${code}${latencyMs !== undefined ? ` (${latencyMs}ms via ${item.path ?? "direct"})` : ""}`);
        if (!fast && settings.store.notifyOnRedeem) {
            const user = UserStore.getCurrentUser();
            showNotification({
                title: "Gift Redeemed! 🎉",
                body: `Successfully redeemed: ${code}`,
                color: "#57F287",
                icon: user?.getAvatarURL(),
                onClick: buildNotificationClick(item),
            });
        }
        notifyClaimWebhook("claimed", item, giftType, undefined, voidSolverTask);
    } catch (error) {
        logger.error("AutoRedeem post-success side effects failed:", error);
    }
}

async function failItem(item: QueueItem, reason: string, jobGeneration: number) {
    if (!isCurrentJob(item, jobGeneration)) return;
    const { code, channelId, messageId } = item;
    const latencyMs = getItemLatencyMs(item);
    finishItem(item);
    const fast = settings.store.speedMode || settings.store.instantMode;
    try {
        addLog({ code, status: "failed", type: "other", error: reason, channelId, messageId, latencyMs, path: item.path });
        if (!fast && settings.store.notifyOnFail) {
            showToast(`Failed to redeem ${code}: ${reason}`, Toasts.Type.FAILURE);
        }
        logger.warn(`Failed to redeem ${code}: ${reason}${latencyMs !== undefined ? ` (${latencyMs}ms via ${item.path ?? "direct"})` : ""}`);
        if (!fast && settings.store.notifyOnFail) {
            const user = UserStore.getCurrentUser();
            showNotification({
                title: "Redeem Failed ❌",
                body: `${code}: ${reason}`,
                color: "#ED4245",
                icon: user?.getAvatarURL(),
                onClick: buildNotificationClick(item),
            });
        }
        notifyClaimWebhook("failed", item, "other", reason, voidSolverTask);
    } catch (error) {
        logger.error("AutoRedeem failure side effects failed:", error);
    }
}

async function handleRedeemError(item: QueueItem, error: unknown, jobGeneration: number, captchaAttempted = false) {
    const { body, status } = extractRestError(error);
    const challenge = parseCaptchaChallenge(body, status);
    const wasSubmitted = item.submitted === true;

    if (!isCurrentJob(item, jobGeneration)) {
        if (status === 429 || challenge || (wasSubmitted && status >= 400 && status < 500)) item.submitted = false;
        else if (wasSubmitted && (status === 0 || status >= 500)) item.uncertain = true;
        return;
    }

    const { code } = item;
    if (challenge) captchaShield.recordCaptcha();

    if (challenge && !captchaAttempted) {
        if (captchaPaused || captchaSolvePromise) {
            requeueItem(item, Date.now() + 1000);
            return;
        }

        const provider = getCaptchaProvider();
        const providerLabel = getCaptchaProviderLabel(provider);
        const apiKey = getCaptchaApiKey();

        // Without a usable solver, retrying the same code every 2s only escalates CAPTCHA
        // penalties on the account while the gift is already gone. Fail cleanly and engage
        // the CAPTCHA Shield cooldown instead of hammering Discord's endpoint.
        if (provider === "nocaptchaai") {
            const reason = "NoCaptchaAI does not support hCaptcha token tasks. Switch to NoneCap or VoidSolver.";
            pauseForCaptcha(reason, true);
            item.submitted = false;
            await failItem(item, reason, jobGeneration);
            return;
        }

        if (!apiKey) {
            const reason = "captcha required (no solver API key configured)";
            pauseForCaptcha(reason, true);
            item.submitted = false;
            await failItem(item, reason, jobGeneration);
            return;
        }

        if (challenge.service !== "hcaptcha") {
            const reason = `unsupported CAPTCHA service (${challenge.service})`;
            logger.warn(`Cannot auto-solve ${challenge.service} challenge for ${code}.`);
            pauseForCaptcha(reason, true);
            item.submitted = false;
            await failItem(item, reason, jobGeneration);
            return;
        }

        if (!challenge.sitekey) {
            const reason = "CAPTCHA challenge did not include a sitekey";
            logger.warn(`Discord CAPTCHA challenge for ${code} was missing captcha_sitekey.`);
            pauseForCaptcha(reason, true);
            item.submitted = false;
            await failItem(item, reason, jobGeneration);
            return;
        }

        // Pause additional queue dispatches while solving, without showing a premature failure toast.
        captchaPaused = true;
        logger.info(`Solving ${challenge.service} challenge for ${code} with ${providerLabel}...`);

        let solveResult: CaptchaSolveResult;
        const solvePromise = captchaSolvePromise ??= trySolveCaptcha(challenge.sitekey, challenge.rqdata, location.href);
        try {
            solveResult = await solvePromise;
        } catch (solveError) {
            const detail = solveError instanceof Error ? solveError.message : "unknown error";
            logger.warn(`${providerLabel} solve threw for ${code}:`, solveError);
            pauseToastShown = false;
            pauseForCaptcha(`${providerLabel} error: ${detail}`, true);
            item.submitted = false;
            await failItem(item, `${providerLabel} error: ${detail}`, jobGeneration);
            return;
        } finally {
            if (captchaSolvePromise === solvePromise) captchaSolvePromise = null;
        }

        if (!isCurrentJob(item, jobGeneration)) return;
        if (!isMessageCodeCurrent(item) || !isItemAllowed(item)) {
            cancelItem(item);
            resumeAfterCaptcha();
            return;
        }

        if (solveResult.success && solveResult.token) {
            voidSolverTask = solveResult.task;
            let headers: Record<string, string>;
            try {
                headers = buildCaptchaHeaders(solveResult.token, challenge);
            } catch (headerError) {
                const detail = headerError instanceof Error ? headerError.message : "invalid CAPTCHA token";
                logger.warn(`${providerLabel} returned an invalid CAPTCHA token for ${code}:`, headerError);
                pauseToastShown = false;
                pauseForCaptcha(`${providerLabel} returned invalid token: ${detail}`, true);
                item.submitted = false;
                await failItem(item, `${providerLabel} returned invalid token: ${detail}`, jobGeneration);
                return;
            }

            try {
                markApiActivity();
                const result = await RestAPI.post({
                    url: `/entitlements/gift-codes/${code}/redeem`,
                    retries: 0,
                    headers,
                    oldFormErrors: true,
                    rejectWithError: true,
                    body: { channel_id: item.channelId ?? null, gateway_checkout_context: null },
                });
                await completeRedeem(item, result.body, jobGeneration);
                if (isCurrentJob(item, jobGeneration)) resumeAfterCaptcha();
                return;
            } catch (retryError) {
                if (!isCurrentJob(item, jobGeneration)) return handleRedeemError(item, retryError, jobGeneration, true);
                captchaPaused = false;
                pauseToastShown = false;
                await handleRedeemError(item, retryError, jobGeneration, true);
                if (isCurrentJob(item, jobGeneration) && !isPaused()) {
                    clearCaptchaRetry();
                    captchaRetryAttempt = 0;
                    pumpQueue();
                    requestWarmup();
                }
                return;
            }
        }

        const reason = solveResult.error
            ? `${providerLabel} solve failed: ${solveResult.error}`
            : `${providerLabel} solve failed`;
        logger.warn(`${providerLabel} solve failed for ${code}: ${solveResult.error || "no token returned"}`);
        pauseToastShown = false;
        pauseForCaptcha(reason, true);
        item.submitted = false;
        await failItem(item, reason, jobGeneration);
        return;
    }

    if (status === 429) {
        item.submitted = false;
        const retryAt = getRetryAt(error);
        notifyPaused(`rate limited (retry at ${new Date(retryAt).toISOString()})`, retryAt);
        requeueItem(item, retryAt);
        return;
    }

    if (challenge) {
        const providerLabel = getCaptchaProviderLabel(getCaptchaProvider());
        const detail = captchaAttempted ? formatCaptchaRejectionDetail(body, status, challenge) : "";
        const reason = captchaAttempted
            ? `Discord rejected ${providerLabel}'s CAPTCHA token (${detail})`
            : "captcha required";
        if (captchaAttempted) {
            logger.warn(`${providerLabel} CAPTCHA token was rejected by Discord; retry was challenged again (${detail}).`);
        }
        pauseForCaptcha(reason, true);
        item.submitted = false;
        await failItem(item, reason, jobGeneration);
        return;
    }

    if (status === 0 || status >= 500) {
        item.uncertain = true;
        await failItem(item, `uncertain: ${getErrorMessage(error)}`, jobGeneration);
        return;
    }

    const errorMessage = getErrorMessage(error);
    if (status === 404 || /unknown|invalid/i.test(errorMessage)) {
        captchaShield.recordInvalid({
            channelId: item.channelId,
            authorId: item.authorId,
            wasDirect: !item.prechecked,
        });
    } else if (!item.prechecked) {
        captchaShield.recordDirectFailure();
    }

    item.submitted = false;
    await failItem(item, errorMessage, jobGeneration);
}

async function handleRedeem(item: QueueItem, jobGeneration: number) {
    if (!isCurrentJob(item, jobGeneration)) return;
    if (!isMessageCodeCurrent(item) || !isItemAllowed(item)) {
        cancelItem(item);
        return;
    }
    const { code, channelId } = item;

    // 0ms local GiftCodeStore check: skip already-claimed or expired codes with zero network calls.
    const localGiftStatus = item.localGiftStatus && item.localGiftStatus !== "unknown"
        ? item.localGiftStatus
        : checkLocalGiftStore(code);
    if (localGiftStatus === "claimed" || localGiftStatus === "expired") {
        item.path = "local-cache";
        await failItem(item, localGiftStatus === "claimed" ? "already claimed" : "expired", jobGeneration);
        return;
    }

    const shieldReason = settings.store.captchaShield
        ? captchaShield.getShieldReason({ channelId: item.channelId, authorId: item.authorId })
        : null;
    const route = decideRedeemRoute({
        code,
        immediate: item.immediate === true,
        messageAgeMs: item.messageAgeMs ?? null,
        codesInMessage: item.codesInMessage ?? 1,
        localGiftStatus,
        prevalidate: settings.store.prevalidate,
        fastFreshRedeem: settings.store.fastFreshRedeem,
        speedMode: settings.store.speedMode,
        captchaShieldEnabled: settings.store.captchaShield,
        shieldReason,
    });

    if (route.mode === "precheck") {
        item.prechecked = true;
        item.path = "precheck";
        const pre = await precheckGift(code);
        if (!isCurrentJob(item, jobGeneration)) return;
        if (pre.captcha) {
            captchaShield.recordCaptcha();
            const provider = getCaptchaProvider();
            if (provider === "nocaptchaai") {
                const reason = "NoCaptchaAI does not support hCaptcha token tasks. Switch to NoneCap or VoidSolver.";
                pauseForCaptcha(reason, true);
                await failItem(item, reason, jobGeneration);
                return;
            }
            if (!getCaptchaApiKey()) {
                const reason = "captcha required (no solver API key configured)";
                pauseForCaptcha(reason, true);
                await failItem(item, reason, jobGeneration);
                return;
            }
        } else if (!pre.ok) {
            if (pre.retryAt) {
                notifyPaused("precheck rate limited", pre.retryAt);
                requeueItem(item, pre.retryAt);
                return;
            }
            const reason = pre.reason ?? "unredeemable";
            if (reason === "invalid code") {
                captchaShield.recordInvalid({
                    channelId: item.channelId,
                    authorId: item.authorId,
                    wasDirect: false,
                });
            }
            await failItem(item, reason, jobGeneration);
            return;
        }
        if (!isMessageCodeCurrent(item) || !isItemAllowed(item)) {
            cancelItem(item);
            return;
        }
    } else {
        item.prechecked = false;
        item.path = "direct";
    }

    if (isPaused()) {
        requeueItem(item, Math.max(Date.now() + 1000, blockedUntil));
        return;
    }
    if (isExternalClaimed(code)) {
        requeueItem(item, Date.now() + 1000);
        return;
    }

    item.submitted = true;
    voidSolverTask = undefined;
    markApiActivity();
    try {
        const result = await RestAPI.post({
            url: `/entitlements/gift-codes/${code}/redeem`,
            retries: 0,
            // Match what Discord's own client sends (module 752215): channel_id is always
            // present (null when unknown), the checkout context is included, form errors are
            // parsed, and failures reject. Sending an empty body — or letting a rejected
            // response resolve because rejectWithError defaults to false — made redemption
            // fail outright on current builds.
            oldFormErrors: true,
            rejectWithError: true,
            body: { channel_id: channelId ?? null, gateway_checkout_context: null },
        });
        await completeRedeem(item, result.body, jobGeneration);
    } catch (error) {
        await handleRedeemError(item, error, jobGeneration);
    }
}

function isMessageCodeCurrent(item: QueueItem) {
    if (!item.messageId) return item.source === "nighty";
    return messageCodeState.hasCodeForMessage(item.messageId, item.code);
}

function cancelItem(item: QueueItem) {
    if (activeJobs.get(codeKey(item.code))?.jobId === item.jobId) {
        if (item.messageId) messageCodeState.release(item.messageId, item.code);
        activeJobs.delete(codeKey(item.code));
    }
}

function isItemAllowed(item: QueueItem) {
    if (item.source === "nighty") return true;

    let { authorId, authorBot } = item;
    if ((settings.store.ignoreBots || settings.store.ignoreSelf) && !authorId && item.channelId && item.messageId) {
        try {
            const message = MessageStore.getMessage(item.channelId, item.messageId);
            authorId = message?.author?.id ?? authorId;
            authorBot = message?.author?.bot ?? authorBot;
        } catch (error) {
            logger.debug("AutoRedeem could not refresh message author:", error);
        }
    }
    if (settings.store.ignoreBots && authorBot) return false;
    if (settings.store.ignoreSelf && authorId && authorId === UserStore.getCurrentUser()?.id) return false;
    return true;
}

function retainDeferredMessage(message: Message, guildId?: string) {
    if (deferredMessages.has(message.id)) {
        deferredMessages.set(message.id, { message, guildId });
        return;
    }
    if (deferredMessages.size >= DEFERRED_CAP) {
        if (!deferredLimitWarningShown) {
            deferredLimitWarningShown = true;
            logger.error("AutoRedeem deferred-message memory limit reached; new overflow messages will be dropped.");
        }
        return;
    }
    deferredMessages.set(message.id, { message, guildId });
}

function rememberPendingObservation(code: string, message: Message, guildId?: string) {
    pendingObservations.set(codeKey(code), { message, guildId });
}

function drainPendingObservations() {
    if (!started || isPaused() || pendingObservations.size === 0) return;
    for (const [code, observation] of [...pendingObservations]) {
        if (isPaused()) return;
        if (isExternalClaimed(code)) continue;
        const active = activeJobs.get(codeKey(code));
        if (active && active.generation !== generation) continue;
        pendingObservations.delete(code);
        enqueueGifts(observation.message, observation.guildId);
    }
}

function enqueueGifts(message: any, guildId?: string, immediate = false, isUpdate = false, detectedAt?: number) {
    if (!started || !message || message.deleted || message.state === "SENDING") return;
    if (!message.channel_id || !message.id) return;
    if (!Array.isArray(message.giftCodes) && typeof message.content !== "string") return;

    let { author } = message;
    if (!author && (settings.store.ignoreBots || settings.store.ignoreSelf)) {
        try {
            author = MessageStore.getMessage(message.channel_id, message.id)?.author;
        } catch (error) {
            logger.debug("AutoRedeem could not read message author:", error);
        }
    }
    if (settings.store.ignoreBots && author?.bot) return;
    if (settings.store.ignoreSelf && author?.id === UserStore.getCurrentUser()?.id) return;

    const currentCodes = messageCodeState.codesForMessage(message.id);
    for (const code of currentCodes) isKnownCode(code);
    const freshCodes = messageCodeState.sync(message as GiftCodeMessage, { emit: false });
    const observedCodes = new Set([...currentCodes, ...freshCodes]);
    const oldActiveCodes = [...observedCodes].filter(code => {
        const active = activeJobs.get(codeKey(code));
        return active && active.generation !== generation;
    });
    const externalCodes = freshCodes.filter(isExternalClaimed);
    if (oldActiveCodes.length > 0 || externalCodes.length > 0) {
        for (const code of [...oldActiveCodes, ...externalCodes]) rememberPendingObservation(code, message, guildId);
        return;
    }
    const candidates = freshCodes.filter(code => !isKnownCode(code));
    if (candidates.length === 0) {
        deferredMessages.delete(message.id);
        return;
    }
    if (captchaPaused) {
        retainDeferredMessage(message, guildId);
        return;
    }
    const available = Math.max(0, QUEUE_CAP - queue.length - running);
    const accepted = candidates.slice(0, available);
    if (accepted.length < candidates.length) {
        retainDeferredMessage(message, guildId);
        if (!queueFullWarningShown) {
            queueFullWarningShown = true;
            logger.warn(`AutoRedeem queue is full; deferred ${candidates.length - accepted.length} gift code(s)`);
        }
    }
    if (accepted.length === 0) return;
    if (accepted.length === candidates.length) deferredMessages.delete(message.id);

    const messageAgeMs = getMessageFreshnessMs(message, isUpdate);
    const codesInMessage = observedCodes.size;
    const timestamp = detectedAt ?? (immediate ? performance.now() : undefined);

    for (const code of accepted) {
        messageCodeState.claim(message.id, code);
        if (isKnownCode(code)) continue;
        const localGiftStatus = checkLocalGiftStore(code);
        if (localGiftStatus === "claimed" || localGiftStatus === "expired") {
            rememberTerminal(code, false, message.id);
            continue;
        }
        const jobId = nextJobId++;
        activeJobs.set(codeKey(code), { jobId, generation });
        queue.push({
            jobId,
            generation,
            code,
            source: "discord",
            channelId: message.channel_id,
            messageId: message.id,
            guildId: guildId ?? message.guild_id,
            authorId: author?.id,
            authorBot: author?.bot === true,
            immediate,
            messageAgeMs,
            codesInMessage,
            detectedAt: timestamp,
            localGiftStatus,
        });
    }
    pumpQueue();
}

function drainDeferredMessages() {
    if (!started || isPaused() || drainingDeferred) return;
    drainingDeferred = true;
    try {
        drainPendingObservations();
        if (isPaused()) return;
        for (const deferred of [...deferredMessages.values()]) {
            if (queue.length + running >= QUEUE_CAP) break;
            enqueueGifts(deferred.message, deferred.guildId);
        }
    } finally {
        drainingDeferred = false;
        if (deferredMessages.size < DEFERRED_CAP) deferredLimitWarningShown = false;
    }
}

function latestMessages(messages: Message[], limit: number) {
    return [...messages].sort((a, b) => a.id < b.id ? 1 : a.id > b.id ? -1 : 0).slice(0, limit);
}

function waitForMessages(channelId: string) {
    if (typeof MessageStore.isLoadingMessages !== "function" || !MessageStore.isLoadingMessages(channelId)) return Promise.resolve();
    return new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            warmupWaitTimers.delete(timeout);
            warmupWaitResolvers.delete(finish);
            resolve();
        };
        const timeout = setTimeout(finish, 5_000);
        warmupWaitTimers.add(timeout);
        warmupWaitResolvers.add(finish);
        try {
            MessageStore.whenReady(channelId, finish);
            if (!MessageStore.isLoadingMessages(channelId)) finish();
        } catch (error) {
            logger.debug(`AutoRedeem could not wait for channel ${channelId}:`, error);
            finish();
        }
    });
}

const WARMUP_CHANNEL_BUDGET = 50;
const WARMUP_STALE_MS = 5 * 60_000;
const WARMUP_CONCURRENCY = 1;
const WARMUP_REQUEST_DELAY_MS = 600;
const WARMUP_BATCH_DELAY_MS = 2_000;
let warmupRunning = false;
let warmupPending = false;
let warmupRunId = 0;
let activeWarmupRun = 0;
let warmupBlockedUntil = 0;
let warmupFailureStreak = 0;
let warmupRetryTimer: ReturnType<typeof setTimeout> | undefined;
let warmupBatchTimer: ReturnType<typeof setTimeout> | undefined;
let cancelDeferredWarmup: (() => void) | undefined;
const lastWarmedAt = new Map<string, number>();
const warmupWaitTimers = new Set<ReturnType<typeof setTimeout>>();
const warmupWaitResolvers = new Set<() => void>();
let warmupCursor = 0;
let warmupRunCurrentIncluded = false;

function pauseWarmup(retryAt: number) {
    const pauseGeneration = generation;
    const previousDeadline = warmupBlockedUntil;
    warmupBlockedUntil = Math.max(warmupBlockedUntil, retryAt);
    if (warmupRetryTimer !== undefined) clearTimeout(warmupRetryTimer);
    warmupRetryTimer = setTimeout(() => {
        warmupRetryTimer = undefined;
        if (!started || pauseGeneration !== generation) return;
        if (Date.now() < warmupBlockedUntil) {
            pauseWarmup(warmupBlockedUntil);
            return;
        }
        warmupBlockedUntil = 0;
        requestWarmup();
    }, Math.max(0, warmupBlockedUntil - Date.now()));
    if (warmupBlockedUntil > previousDeadline) logger.warn(`AutoRedeem channel warmup paused until ${new Date(warmupBlockedUntil).toISOString()}.`);
}

function scheduleNextWarmup() {
    if (!started || captchaPaused || !settings.store.instantMode || warmupBatchTimer !== undefined || warmupBlockedUntil > Date.now() || blockedUntil > Date.now()) return;
    try {
        if (warmupCursor >= ChannelStore.getChannelIds().length) return;
    } catch (error) {
        logger.debug("AutoRedeem could not count channels for warmup:", error);
        return;
    }
    const jobGeneration = generation;
    warmupBatchTimer = setTimeout(() => {
        warmupBatchTimer = undefined;
        if (started && jobGeneration === generation) requestWarmup();
    }, WARMUP_BATCH_DELAY_MS);
}

function requestWarmup() {
    if (!started || captchaPaused || !settings.store.instantMode || warmupBlockedUntil > Date.now() || blockedUntil > Date.now()) return;
    if (!isStartupFirstRenderComplete()) {
        if (!cancelDeferredWarmup) {
            const jobGeneration = generation;
            cancelDeferredWarmup = runAfterFirstRender(() => {
                cancelDeferredWarmup = undefined;
                if (started && jobGeneration === generation) requestWarmup();
            }, { delayMs: 600, fallbackMs: 12_000 });
        }
        return;
    }
    try {
        if (warmupCursor >= ChannelStore.getChannelIds().length) warmupCursor = 0;
    } catch (error) {
        logger.debug("AutoRedeem could not count channels for warmup:", error);
        return;
    }
    if (warmupRunning) {
        warmupPending = true;
        return;
    }
    void warmChannels(generation);
}

async function warmChannels(jobGeneration = generation) {
    if (!started || captchaPaused || jobGeneration !== generation || !settings.store.instantMode || warmupBlockedUntil > Date.now() || blockedUntil > Date.now()) return;
    if (warmupRunning) {
        warmupPending = true;
        return;
    }
    if (typeof MessageActions.fetchMessages !== "function") return;
    const runId = ++warmupRunId;
    activeWarmupRun = runId;
    warmupRunCurrentIncluded = false;
    warmupRunning = true;
    let attempted = 0;
    let unique = 0;
    let completed = false;
    try {
        await logsHydrationPromise;
        if (typeof ChannelStore.loadAllGuildAndPrivateChannelsFromDisk === "function") {
            await ChannelStore.loadAllGuildAndPrivateChannelsFromDisk();
        }
        if (!started || jobGeneration !== generation || !settings.store.instantMode) return;
        const result = await warmupChannels({
            enumerateChannels: function* () {
                const ids = ChannelStore.getChannelIds();
                const currentId = SelectedChannelStore.getChannelId();
                const hasCurrent = Boolean(currentId && ids.includes(currentId));
                warmupRunCurrentIncluded = hasCurrent;
                const otherIds = hasCurrent ? ids.filter(id => id !== currentId) : ids;
                const offset = otherIds.length > 0 ? warmupCursor % otherIds.length : 0;
                const rotated = otherIds.length > 0 ? [...otherIds.slice(offset), ...otherIds.slice(0, offset)] : otherIds;
                const ordered = hasCurrent && currentId ? [currentId, ...rotated] : rotated;
                for (let index = 0; index < ordered.length; index++) {
                    const id = ordered[index];
                    try {
                        const channel = ChannelStore.getChannel(id);
                        if (channel) yield channel;
                    } catch (error) {
                        logger.debug(`AutoRedeem could not inspect channel ${id}:`, error);
                    }
                }
            },
            getCurrentChannelId: () => SelectedChannelStore.getChannelId(),
            canReadChannel: channel => {
                if (channel.type === 4 || channel.type === 15) return false;
                if (!channel.guild_id) return true;
                return PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)
                    && PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, channel);
            },
            isChannelFetched: channelId => MessageStore.getMessages(channelId)?.hasFetched ?? false,
            isChannelLoading: channelId => MessageStore.isLoadingMessages(channelId),
            getPriority: channel => channel.id === SelectedChannelStore.getChannelId()
                ? 0
                : channel.guild_id ? 2 : 1,
            fetchMessages: async request => {
                let cached = MessageStore.getMessages(request.channelId);
                if (cached?.loadingMore) await waitForMessages(request.channelId);
                cached = MessageStore.getMessages(request.channelId);
                const lastWarmed = lastWarmedAt.get(request.channelId);
                const cacheIsFresh = lastWarmed !== undefined && Date.now() - lastWarmed < WARMUP_STALE_MS;
                if (cached?.loadingMore && (cached._array?.length ?? 0) > 0) return latestMessages(cached._array ?? [], request.limit);
                if (cached?.hasFetched && cacheIsFresh) return latestMessages(cached._array ?? [], request.limit);
                const fetchedOk = await MessageActions.fetchMessages({ channelId: request.channelId, limit: request.limit });
                if (fetchedOk === false) {
                    // Discord's MessageActions.fetchMessages catches HTTP errors (including 429)
                    // internally and resolves false rather than rejecting. Back off immediately.
                    warmupFailureStreak++;
                    const backoffMs = Math.min(60_000, 5_000 * 2 ** Math.min(warmupFailureStreak - 1, 4));
                    pauseWarmup(Date.now() + backoffMs);
                    throw new Error(`MessageActions.fetchMessages failed for channel ${request.channelId}`);
                }
                warmupFailureStreak = 0;
                if (started && jobGeneration === generation) lastWarmedAt.set(request.channelId, Date.now());
                return latestMessages(MessageStore.getMessages(request.channelId)?._array ?? [], request.limit);
            },
            onMessages: (channelId, messages) => {
                const guildId = ChannelStore.getChannel(channelId)?.guild_id;
                for (const message of messages) enqueueGifts(message, guildId);
            },
            onError: (_channelId, error) => {
                const { status, body } = extractRestError(error);
                if (status === 429 || body?.retry_after != null) pauseWarmup(getRetryAt(error));
            },
            isCurrent: () => started && jobGeneration === generation && settings.store.instantMode && !isPaused() && warmupBlockedUntil <= Date.now(),
            concurrency: WARMUP_CONCURRENCY,
            maxChannels: WARMUP_CHANNEL_BUDGET,
            delayMs: WARMUP_REQUEST_DELAY_MS,
            processFetched: true,
        });
        attempted = result.attempted;
        unique = result.unique;
        completed = !result.stopped;
        logger.debug(`AutoRedeem channel warmup finished: ${result.processed} processed, ${result.failed} failed`);
    } catch (error) {
        logger.debug("AutoRedeem channel warmup failed:", error);
    } finally {
        if (activeWarmupRun !== runId) return;
        warmupRunning = false;
        if (jobGeneration === generation) {
            const consumed = completed ? unique : attempted;
            if (consumed > 0) warmupCursor += consumed - (warmupRunCurrentIncluded ? 1 : 0);
            if (warmupPending && settings.store.instantMode) {
                warmupPending = false;
                void warmChannels(generation);
            } else {
                scheduleNextWarmup();
            }
        } else {
            warmupPending = false;
            if (started && settings.store.instantMode) {
                warmupPending = true;
                void warmChannels(generation);
            }
        }
    }
}

function enqueueNightyGift(detection: NightyGiftDetection) {
    if (!started) return;
    if (queue.length + running >= QUEUE_CAP) {
        logger.warn("AutoRedeem queue is full; a Nighty alt gift code was dropped.");
        return;
    }
    if (isKnownCode(detection.code)) return;
    const localGiftStatus = checkLocalGiftStore(detection.code);
    if (localGiftStatus === "claimed" || localGiftStatus === "expired") {
        rememberTerminal(detection.code);
        return;
    }

    const jobId = nextJobId++;
    activeJobs.set(codeKey(detection.code), { jobId, generation });
    queue.push({
        jobId,
        generation,
        code: detection.code,
        source: "nighty",
        nighty: detection,
        immediate: true,
        messageAgeMs: 0,
        codesInMessage: 1,
        detectedAt: performance.now(),
        localGiftStatus,
    });
    pumpQueue();
}

async function listenForNightyAlts() {
    if (!Native || !settings.store.watchNightyAlts) return;

    const listenerId = ++altListenerId;
    try {
        const error = await Native.startNightyAltDetection();
        if (error) {
            logger.warn(error);
            return;
        }

        while (listenerId === altListenerId) {
            const detection = await Native.waitForNightyGiftCode();
            if (!detection || listenerId !== altListenerId) return;
            enqueueNightyGift(detection);
        }
    } catch (error) {
        logger.error("Nighty alt gift detection failed.", error);
    }
}

function fluxInterceptor(event: any): false {
    if (!started || !event) return false;
    const { type } = event;
    if (type !== "MESSAGE_CREATE" && type !== "MESSAGE_UPDATE") return false;
    if (event.optimistic) return false;
    const { message } = event;
    if (!message) return false;
    if (
        !Array.isArray(message.giftCodes) &&
        (typeof message.content !== "string" || message.content.length < MIN_GIFT_URL_LENGTH || !GIFT_FAST_CHECK.test(message.content))
    ) {
        return false;
    }
    try {
        enqueueGifts(message, event.guildId, true, type === "MESSAGE_UPDATE", performance.now());
    } catch (error) {
        logger.debug("AutoRedeem Flux interceptor failed:", error);
    }
    return false;
}

function installFluxInterceptor() {
    uninstallFluxInterceptor();
    if (typeof FluxDispatcher.addInterceptor !== "function") return;
    FluxDispatcher.addInterceptor(fluxInterceptor);
    const list = FluxDispatcher._interceptors;
    if (Array.isArray(list)) {
        const idx = list.indexOf(fluxInterceptor);
        if (idx > 0) {
            list.splice(idx, 1);
            list.unshift(fluxInterceptor);
        }
    }
    interceptorInstalled = true;
}

function uninstallFluxInterceptor() {
    const list = FluxDispatcher._interceptors;
    if (Array.isArray(list)) {
        const idx = list.indexOf(fluxInterceptor);
        if (idx !== -1) list.splice(idx, 1);
    }
    interceptorInstalled = false;
}

function hydrateTerminalCodesFromLogs(startGen: number): Promise<void> {
    return loadLogs()
        .then(savedLogs => {
            if (!started || startGen !== generation) return;
            // Iterate oldest-to-newest so newer codes are retained if TERMINAL_CAP is reached.
            for (let i = savedLogs.length - 1; i >= 0; i--) {
                const entry = savedLogs[i];
                if (!entry?.code) continue;
                if (entry.status === "success" || !entry.error?.startsWith("uncertain:")) {
                    rememberTerminal(entry.code);
                }
            }
        })
        .catch(error => logger.debug("AutoRedeem failed to hydrate terminal codes from logs:", error));
}

onExternalClaimRelease(() => {
    if (!started) return;
    drainDeferredMessages();
    pumpQueue();
});

export default definePlugin({
    id: "AutoRedeem",
    name: "AutoRedeem",
    description: "Automatically redeems any Discord gift link (Nitro, decorations, etc.) sent in any channel.",
    authors: [
        TestcordDevs.x2b,
        TestcordDevs.irritably,
    ],
    tags: ["Chat", "Utility"],
    searchTerms: ["nitro", "gift", "redeem", "snipe"],
    settings,
    settingsAboutComponent: AutoRedeemLegalWarning,

    start() {
        started = true;
        generation++;
        const startGen = generation;
        running = 0;
        nextSerialStart = 0;
        queue.length = 0;
        drainingDeferred = false;
        clearCaptchaRetry();
        captchaRetryAttempt = 0;
        captchaPaused = false;
        blockedUntil = 0;
        pauseToastShown = false;
        queueFullWarningShown = false;
        warmupPending = false;
        warmupFailureStreak = 0;
        if (pumpTimer !== undefined) clearTimeout(pumpTimer);
        if (resumeTimer !== undefined) clearTimeout(resumeTimer);
        pumpTimer = undefined;
        pumpTimerAt = 0;
        resumeTimer = undefined;
        messageCodeState.reset();
        captchaShield.reset();
        installFluxInterceptor();
        drainDeferredMessages();
        pumpQueue();
        logsHydrationPromise = hydrateTerminalCodesFromLogs(startGen);
        startConnectionKeepalive();
        window.addEventListener("focus", handleWindowFocus);
        window.addEventListener("online", handleWindowOnline);
        void listenForNightyAlts();
        if (settings.store.instantMode) requestWarmup();
        if (!SettingsPlugin.customEntries.some(e => e.key === SETTINGS_KEY)) {
            SettingsPlugin.customEntries.push({
                key: SETTINGS_KEY,
                title: "AutoRedeem Logs",
                Component: require("./components/LogTab").default,
                Icon: LogIcon,
            });
        }
    },

    stop() {
        started = false;
        generation++;
        uninstallFluxInterceptor();
        stopConnectionKeepalive();
        clearPendingQueue();
        if (deferredMessages.size > 0) logger.debug(`AutoRedeem discarded ${deferredMessages.size} deferred message(s) while stopping.`);
        deferredMessages.clear();
        drainingDeferred = false;
        running = 0;
        clearCaptchaRetry();
        captchaRetryAttempt = 0;
        captchaPaused = false;
        blockedUntil = 0;
        pauseToastShown = false;
        captchaSolvePromise = null;
        captchaShield.reset();
        warmupPending = false;
        warmupFailureStreak = 0;
        lastWarmedAt.clear();
        warmupCursor = 0;
        warmupRunId++;
        warmupBlockedUntil = 0;
        if (warmupRetryTimer !== undefined) clearTimeout(warmupRetryTimer);
        warmupRetryTimer = undefined;
        for (const resolver of warmupWaitResolvers) resolver();
        warmupWaitResolvers.clear();
        for (const timer of warmupWaitTimers) clearTimeout(timer);
        warmupWaitTimers.clear();
        if (warmupBatchTimer !== undefined) clearTimeout(warmupBatchTimer);
        warmupBatchTimer = undefined;
        cancelDeferredWarmup?.();
        cancelDeferredWarmup = undefined;
        if (pumpTimer !== undefined) clearTimeout(pumpTimer);
        if (resumeTimer !== undefined) clearTimeout(resumeTimer);
        pumpTimer = undefined;
        pumpTimerAt = 0;
        resumeTimer = undefined;
        removeFromArray(SettingsPlugin.customEntries, e => e.key === SETTINGS_KEY);
        window.removeEventListener("focus", handleWindowFocus);
        window.removeEventListener("online", handleWindowOnline);
        altListenerId++;
        void Native?.stopNightyAltDetection();
        void Native?.cancelAll();
    },

    flux: {
        MESSAGE_CREATE({ optimistic, type, message, guildId }: IMessageCreate) {
            if (interceptorInstalled || optimistic || type !== "MESSAGE_CREATE") return;
            enqueueGifts(message, guildId, true, false, performance.now());
        },
        MESSAGE_UPDATE({ message, guildId }: { message: any; guildId?: string; }) {
            if (interceptorInstalled) return;
            enqueueGifts(message, guildId, true, true, performance.now());
        },
        MESSAGE_DELETE({ id }: { id: string; }) {
            deferredMessages.delete(id);
            for (const [code, observation] of pendingObservations) {
                if (observation.message.id === id) pendingObservations.delete(code);
            }
            messageCodeState.remove(id);
        },
        MESSAGE_DELETE_BULK({ ids }: { ids: string[]; }) {
            for (const id of ids) {
                deferredMessages.delete(id);
                for (const [code, observation] of pendingObservations) {
                    if (observation.message.id === id) pendingObservations.delete(code);
                }
                messageCodeState.remove(id);
            }
        },
    },
});
