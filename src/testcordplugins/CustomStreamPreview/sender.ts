/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { findStoreLazy } from "@webpack";
import { ApplicationStreamingStore, FluxDispatcher, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

import { describePayload, encodeCanvasMaxQuality, getPayload, type PreviewPayload } from "./pipeline";
import { getConfig } from "./settings";
import { buildCurrentStreamKey, getStreamingState } from "./utilities";

const logger = new Logger("CustomStreamPreviewPlus");

// findStoreLazy is safe at module level (it only resolves on first use), same as StreamEnhancer.
const channelRtcStore = findStoreLazy("ChannelRTCStore") as { getParticipants?(channelId: string): any[]; } | undefined;

// ── Original CustomStreamPreview timing (used when the enhanced pipeline is off) ──
/** Resend the preview every 5 minutes while the stream is live. */
const LEGACY_RESEND_MS = 300_000;
/** Discord allows a preview update at most once per 60s; add a 10s safety buffer. */
const LEGACY_RATE_LIMIT_MS = 70_000;

// ── Enhanced pipeline timing ──────────────────────────────────────────────────
/** First post shortly after the stream starts, so the custom preview is there before Discord's own. */
const FIRST_POST_DELAY_MS = 1_000;
/** Minimum spacing between two scheduled posts, whatever the refresh setting says. */
const AUTO_MIN_GAP_MS = 30_000;
/** Minimum spacing after a manual "Send now" or a settings change. A 429 backoff still wins. */
const USER_MIN_GAP_MS = 10_000;
/** Settings changes are debounced so dragging through menu entries doesn't spam uploads. */
const CHANGE_DEBOUNCE_MS = 2_000;
const RATE_LIMIT_FALLBACK_MS = 15_000;
/** Statuses that mean "Discord does not like this payload" (as opposed to auth / rate limit / outage). */
const PAYLOAD_REJECTED_STATUSES = new Set([400, 413, 415, 422]);

// ── State ─────────────────────────────────────────────────────────────────────
let active = false;
/** Bumped on every start/stop so late results from an old loop are ignored. */
let generation = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlightGeneration = -1;
let lastPostedAt = 0;
let blockedUntil = 0;
/** Set after Discord rejects an enhanced payload: stay on the original format for this stream. */
let forceLegacy = false;
let trackedStreamKey: string | null = null;
/**
 * What Discord's own preview uploader should post instead of a real frame. Kept in a plain
 * variable because the patched call site is synchronous and cannot await the renderer.
 */
let interceptPayload: PreviewPayload | null = null;
/** Discord's own "capture a frame and upload it" callback, grabbed by a patch (used by Send in real-frame mode). */
let nativeUploadTrigger: (() => unknown) | null = null;

// ── Stream bookkeeping (called from the Flux handlers) ────────────────────────
export const onOwnStreamCreated = (streamKey: string): void => {
    trackedStreamKey = streamKey;
    forceLegacy = false;
};

export const isOwnStreamTracked = (streamKey: string): boolean => trackedStreamKey === streamKey;

export const onOwnStreamDeleted = (): void => {
    trackedStreamKey = null;
    stopSendingPreview();
};

/** Settings changed: give the enhanced pipeline another chance. */
export const resetSenderFallback = (): void => {
    forceLegacy = false;
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const isLegacyMode = (): boolean => !getConfig().enhanced || forceLegacy;

const resolveStreamKey = (): string | null => trackedStreamKey ?? buildCurrentStreamKey();

const getStatus = (error: unknown): number | null => {
    const status = (error as { status?: unknown; } | null)?.status;
    return typeof status === "number" ? status : null;
};

const getRetryAfterMs = (error: unknown): number => {
    const seconds = (error as { body?: { retry_after?: unknown; }; } | null)?.body?.retry_after;
    return typeof seconds === "number" && seconds > 0 ? Math.ceil(seconds * 1000) : RATE_LIMIT_FALLBACK_MS;
};

const clearTimer = (): void => {
    if (timer !== null) {
        clearTimeout(timer);
        timer = null;
    }
};

const schedule = (delayMs: number): void => {
    clearTimer();
    const owner = generation;
    timer = setTimeout(() => {
        timer = null;
        if (owner !== generation || !active) return;
        void tick();
    }, Math.max(delayMs, 0));
};

/** How long to wait before a user-triggered (or settings-triggered) post may go out. */
const computeResendWait = (immediate: boolean): number => {
    const gap = isLegacyMode() ? LEGACY_RATE_LIMIT_MS : USER_MIN_GAP_MS;
    return Math.max(
        immediate ? 0 : CHANGE_DEBOUNCE_MS,
        lastPostedAt + gap - Date.now(),
        blockedUntil - Date.now(),
        0
    );
};

/** Renders the payload the loop would send right now, so the native-upload hook always has it ready. */
const warmInterceptPayload = async (): Promise<void> => {
    const owner = generation;
    try {
        const payload = await getPayload(isLegacyMode());
        if (payload && active && owner === generation) interceptPayload = payload;
    } catch (error) {
        logger.warn("Could not prepare the preview for Discord's own uploader.", error);
    }
};

// ── Upload ────────────────────────────────────────────────────────────────────
const postThumbnail = async (streamKey: string, thumbnail: string): Promise<void> => {
    // RestAPI injects the auth token + super-properties headers for us, so we
    // never touch the token manually. The colons in the key are URL-encoded.
    await RestAPI.post({
        url: `/streams/${encodeURIComponent(streamKey)}/preview`,
        body: { thumbnail }
    });
};

const markPosted = (payload: PreviewPayload): void => {
    lastPostedAt = Date.now();
    logger.info(`Custom stream preview sent (${payload.kind}, ${describePayload(payload)}).`);
};

/**
 * One upload attempt. Returns the delay until the next attempt, or null to keep the
 * regular cadence the tick already scheduled.
 */
const postOnce = async (): Promise<number | null> => {
    const cfg = getConfig();
    const legacyMode = !cfg.enhanced || forceLegacy;

    const streamKey = resolveStreamKey();
    if (!streamKey) {
        logger.warn("No active voice stream; skipping preview upload.");
        return null;
    }

    const payload = await getPayload(legacyMode);
    if (!payload) {
        logger.warn("No preview image available; skipping upload.");
        return null;
    }
    if (active) interceptPayload = payload;

    try {
        await postThumbnail(streamKey, payload.dataUrl);
        markPosted(payload);
        return null;
    } catch (error) {
        const status = getStatus(error);
        logger.error(`Failed to send custom stream preview${status != null ? ` (HTTP ${status})` : ""}.`, error);

        // Original behaviour: no special handling, the next regular tick simply tries again.
        if (legacyMode) return null;

        // The enhanced image was rejected: immediately send the original-format image instead,
        // and stay on it for the rest of this stream (until the settings change).
        if (payload.kind === "enhanced" && status != null && PAYLOAD_REJECTED_STATUSES.has(status)) {
            const legacy = await getPayload(true);
            if (legacy) {
                try {
                    await postThumbnail(streamKey, legacy.dataUrl);
                    markPosted(legacy);
                    forceLegacy = true;
                    if (active) interceptPayload = legacy;
                    showToast("Discord rejected the enhanced preview. Using the original preview format.", Toasts.Type.MESSAGE);
                    return LEGACY_RESEND_MS;
                } catch (fallbackError) {
                    logger.error("The original-format fallback failed as well.", fallbackError);
                }
            }
        }

        if (status === 429) blockedUntil = Date.now() + getRetryAfterMs(error);
        return Math.max(cfg.retryMs, blockedUntil - Date.now());
    }
};

const tick = async (): Promise<void> => {
    const owner = generation;
    const cfg = getConfig();
    const regularDelay = cfg.enhanced && !forceLegacy ? Math.max(cfg.refreshMs, AUTO_MIN_GAP_MS) : LEGACY_RESEND_MS;

    // Safety net: the next attempt is already queued, even if this upload never settles.
    schedule(regularDelay);

    if (inFlightGeneration === owner) return;
    inFlightGeneration = owner;

    let nextDelay: number | null = null;
    try {
        nextDelay = await postOnce();
    } catch (error) {
        logger.error("Unexpected error while sending the custom stream preview.", error);
    } finally {
        if (inFlightGeneration === owner) inFlightGeneration = -1;
    }

    if (owner !== generation || !active) return;
    if (nextDelay != null) schedule(nextDelay);
};

// ── Public API ────────────────────────────────────────────────────────────────
/**
 * Start sending the saved preview for the current stream: one upload soon
 * (respecting Discord's rate limit), then regularly until stopped.
 */
export const startSendingPreview = (): void => {
    stopSendingPreview();
    active = true;

    const wait = isLegacyMode()
        ? Math.max(lastPostedAt + LEGACY_RATE_LIMIT_MS - Date.now(), 0)
        : Math.max(FIRST_POST_DELAY_MS, lastPostedAt + USER_MIN_GAP_MS - Date.now(), blockedUntil - Date.now());

    schedule(wait);
    void warmInterceptPayload();
};

/** Stop the loop and cancel any pending (rate-limited) upload. */
export const stopSendingPreview = (): void => {
    generation++;
    active = false;
    interceptPayload = null;
    clearTimer();
};

/** True while a preview sender (pending or running) is active. */
export const isSendingPreview = (): boolean => active;

/** A setting that affects the picture or timing changed: re-send soon (debounced). No-op when not sending. */
export const requestPreviewResend = (): void => {
    if (!active) return;
    void warmInterceptPayload();
    schedule(computeResendWait(false));
};

/** Send as soon as Discord's rate limit allows. Starts the loop if it was stopped. Returns the wait in ms. */
export const requestPreviewNow = (): number => {
    if (!active) startSendingPreview();
    else void warmInterceptPayload();
    const wait = computeResendWait(true);
    schedule(wait);
    return wait;
};

/** Full teardown, used when the plugin stops. */
export const resetSender = (): void => {
    stopSendingPreview();
    nativeUploadTrigger = null;
    trackedStreamKey = null;
    forceLegacy = false;
    blockedUntil = 0;
};

// ── Real-frame mode: "Use my custom image" off + "Maximum quality" on ────────────────────────────
// No custom image is sent. Discord's own uploader keeps posting real frames of your stream; the
// hooks below only make it capture a bigger frame and encode it at maximum quality.
/** Frame size requested from Discord's capture in real-frame mode (the encoder shrinks it to fit the limit). */
const CAPTURE_WIDTH = 1920;
const CAPTURE_HEIGHT = 1080;

const realFrameBoostActive = (): boolean => {
    const cfg = getConfig();
    return cfg.maxQuality && !cfg.useCustom && (trackedStreamKey != null || getStreamingState());
};

/**
 * Patched into Discord's uploader where it sizes its capture canvas. `native` is the value Discord
 * would have used, returned unchanged unless real-frame mode is active.
 */
export function getCaptureWidth(native: number): number {
    try {
        return realFrameBoostActive() ? CAPTURE_WIDTH : native;
    } catch {
        return native;
    }
}

export function getCaptureHeight(native: number): number {
    try {
        return realFrameBoostActive() ? CAPTURE_HEIGHT : native;
    } catch {
        return native;
    }
}

/** Discord's own upload timers: only changed in real-frame mode, otherwise Discord's values pass through. */
export function getNativeRefreshMs(native: number): number {
    try {
        return realFrameBoostActive() ? getConfig().refreshMs : native;
    } catch {
        return native;
    }
}

export function getNativeRetryMs(native: number): number {
    try {
        return realFrameBoostActive() ? getConfig().retryMs : native;
    } catch {
        return native;
    }
}

/** Patched in next to Discord's timer set-up so we hold its capture-and-upload callback. */
export function captureUploadTrigger(callback: unknown): void {
    nativeUploadTrigger = typeof callback === "function" ? callback as () => unknown : null;
}

/** Asks Discord's own uploader for a fresh frame right now (the "Force Refresh Preview" of StreamEnhancer). */
const dispatchPreviewRefresh = (): boolean => {
    try {
        const user = UserStore.getCurrentUser();
        const userId = user?.id != null ? String(user.id) : null;
        if (!userId) return false;

        const streams: any[] = (ApplicationStreamingStore as any).getAllActiveStreams?.() ?? [];
        const own = streams.find(stream => stream.ownerId != null && String(stream.ownerId) === userId);
        if (!own || own.channelId == null) return false;

        const participants: any[] = channelRtcStore?.getParticipants?.(own.channelId) ?? [];
        const me = participants.find(participant =>
            participant.stream && participant.streamId != null && participant.user?.id != null && String(participant.user.id) === userId
        );

        const streamId = me?.streamId ?? own.streamId ?? null;
        if (streamId == null) return false;

        FluxDispatcher.dispatch({
            type: "RTC_CONNECTION_VIDEO",
            guildId: own.guildId ?? null,
            channelId: own.channelId,
            userId: user.id,
            streamId: String(streamId),
            context: "stream"
        });
        return true;
    } catch (error) {
        logger.warn("Could not request a fresh preview from Discord.", error);
        return false;
    }
};

/** "Send" in real-frame mode. Returns false when Discord's uploader could not be reached. */
export function requestNativePreview(): boolean {
    try {
        if (nativeUploadTrigger) {
            nativeUploadTrigger();
            return true;
        }
    } catch (error) {
        logger.warn("Discord's preview upload callback failed; trying a stream refresh instead.", error);
    }

    return dispatchPreviewRefresh();
}

/**
 * Called from the patched Discord preview uploader (see `patches` in index.tsx) in place of
 * `canvas.toDataURL("image/jpeg")`, i.e. instead of the real frame of your stream.
 *
 *  - While this plugin is sending a custom preview, Discord's periodic upload posts the same custom
 *    image rather than overwriting it, which is what made the preview flip between custom and real.
 *  - In real-frame mode (custom image off, Maximum quality on) the real frame is re-encoded at
 *    maximum quality.
 *
 * In every other situation (not sending, setting off, anything unexpected) it returns exactly what
 * Discord would have posted.
 */
export function getNativeUploadDataUrl(canvas: HTMLCanvasElement): string {
    try {
        if (active && interceptPayload && getConfig().interceptNative) {
            logger.info("Discord's own preview upload replaced with the custom preview.");
            return interceptPayload.dataUrl;
        }

        if (realFrameBoostActive()) {
            const result = encodeCanvasMaxQuality(canvas);
            logger.info(`Real stream frame uploaded at maximum quality (${result.width}×${result.height}, ${Math.max(1, Math.round(result.bytes / 1024))} KB).`);
            return result.dataUrl;
        }
    } catch (error) {
        logger.error("Could not substitute Discord's preview upload; letting it post its own frame.", error);
    }

    return canvas.toDataURL("image/jpeg");
}
