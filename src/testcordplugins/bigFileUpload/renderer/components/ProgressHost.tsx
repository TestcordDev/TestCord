/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Manages the upload progress bar injection into the chat input area
 */

import { createRoot, React } from "@webpack/common";
import type { Root } from "react-dom/client";

import { pluginLogger as log } from "../../logging";
import { hasActiveUploadWork, startProgressPolling, stopProgressPolling, subscribeUploadActivity } from "../progress";
import { UploadProgressBar } from "./UploadProgressBar";

let progressBarRoot: Root | null = null;
let progressBarContainer: HTMLElement | null = null;
let resizeObserver: ResizeObserver | null = null;
let reinjectInterval: ReturnType<typeof setInterval> | null = null;
let unsubscribeActivity: (() => void) | null = null;
let dimensionRafId: number | null = null;
let lastObservedFormWidth = -1;
let lastAppliedDimensions = "";

function cancelPendingDimensionRaf() {
    if (dimensionRafId !== null) {
        cancelAnimationFrame(dimensionRafId);
        dimensionRafId = null;
    }
}

function scheduleUpdateProgressBarDimensions() {
    if (dimensionRafId !== null) return;
    dimensionRafId = requestAnimationFrame(() => {
        dimensionRafId = null;
        updateProgressBarDimensions();
    });
}

function syncReinjectPolling() {
    if (hasActiveUploadWork()) {
        startProgressPolling();
        if (!progressBarContainer || !document.contains(progressBarContainer)) {
            injectProgressBar();
        }
        if (reinjectInterval === null) {
            reinjectInterval = setInterval(() => {
                if (!hasActiveUploadWork()) {
                    if (reinjectInterval !== null) {
                        clearInterval(reinjectInterval);
                        reinjectInterval = null;
                    }
                    return;
                }
                if (!progressBarContainer || !document.contains(progressBarContainer)) {
                    injectProgressBar();
                }
            }, 5000);
        }
    } else if (reinjectInterval !== null) {
        clearInterval(reinjectInterval);
        reinjectInterval = null;
    }
}

/**
 * Initialize the progress bar by injecting it into the DOM above the chat input
 */
export function initProgressBar() {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", injectProgressBar);
    } else {
        injectProgressBar();
    }

    unsubscribeActivity?.();
    unsubscribeActivity = subscribeUploadActivity(syncReinjectPolling);
    syncReinjectPolling();
}

/**
 * Update the progress bar container to match chat form dimensions
 */
function updateProgressBarDimensions() {
    if (!progressBarContainer) return;

    // Target the specific Discord chat form element
    const chatForm = document.querySelector("form.form_f75fb0") as HTMLElement ||
        document.querySelector('form[class*="form_"]') as HTMLElement ||
        document.querySelector('form[class*="form"]') as HTMLElement;

    if (!chatForm) return;

    // Read layout first before any DOM style writes
    const computedStyle = window.getComputedStyle(chatForm);
    const fullWidth = parseFloat(computedStyle.width);
    if (!Number.isFinite(fullWidth) || fullWidth <= 0) return;

    const halfWidth = Math.round(fullWidth * 0.5);
    const { marginLeft, paddingLeft, left } = computedStyle;
    const nextSignature = `${halfWidth}|${marginLeft}|${paddingLeft}|${left}`;
    if (nextSignature === lastAppliedDimensions) return;
    lastAppliedDimensions = nextSignature;

    // Set to 1/2 width, aligned to left side
    progressBarContainer.style.width = `${halfWidth}px`;
    progressBarContainer.style.marginLeft = marginLeft;
    progressBarContainer.style.paddingLeft = paddingLeft;
    progressBarContainer.style.left = left;
    progressBarContainer.style.marginRight = "0";
    progressBarContainer.style.paddingRight = "0";
}

/**
 * Inject the progress bar container into the chat area
 */
function injectProgressBar() {
    // Don't inject multiple times
    if (progressBarContainer && document.contains(progressBarContainer)) {
        scheduleUpdateProgressBarDimensions();
        return;
    }

    // Target the specific Discord chat form element
    const chatForm = document.querySelector("form.form_f75fb0") as HTMLElement ||
        document.querySelector('form[class*="form_"]') as HTMLElement ||
        document.querySelector('form[class*="form"]') as HTMLElement;

    if (!chatForm) {
        // Chat area not found yet, will retry on next mutation
        return;
    }

    cancelPendingDimensionRaf();
    lastObservedFormWidth = -1;
    lastAppliedDimensions = "";

    // Clean up any existing root before creating new one to prevent memory leak
    if (progressBarRoot) {
        try {
            progressBarRoot.unmount();
        } catch {
            // Ignore unmount errors
        }
        progressBarRoot = null;
    }

    // Clean up old container if it exists but was removed from DOM
    if (progressBarContainer) {
        progressBarContainer.remove();
        progressBarContainer = null;
    }

    // Clean up old resize observer
    if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
    }

    // Remove old resize listener before adding new one to prevent accumulation
    window.removeEventListener("resize", scheduleUpdateProgressBarDimensions);

    // Create container for progress bar
    progressBarContainer = document.createElement("div");
    progressBarContainer.id = "vc-bigfileupload-progress-bar";
    progressBarContainer.style.cssText = `
        position: relative;
        box-sizing: border-box;
        z-index: 10;
    `;

    // Insert before the chat form (above chat input)
    chatForm.parentElement?.insertBefore(progressBarContainer, chatForm);

    // Schedule initial dimensions measurement & apply in rAF
    scheduleUpdateProgressBarDimensions();

    // Render React component into container
    progressBarRoot = createRoot(progressBarContainer);
    progressBarRoot.render(React.createElement(UploadProgressBar));

    // Watch for chat form width changes without synchronous read+write feedback loops
    resizeObserver = new ResizeObserver(entries => {
        const width = entries[0]?.contentRect.width;
        if (width !== undefined) {
            if (Math.abs(width - lastObservedFormWidth) < 0.5) return;
            lastObservedFormWidth = width;
        }
        scheduleUpdateProgressBarDimensions();
    });
    resizeObserver.observe(chatForm);

    // Also update on window resize
    window.addEventListener("resize", scheduleUpdateProgressBarDimensions);

    log.debug("Progress bar injected into chat area");
}

/**
 * Clean up the progress bar when plugin is disabled
 */
export function cleanupProgressBar() {
    cancelPendingDimensionRaf();
    lastObservedFormWidth = -1;
    lastAppliedDimensions = "";

    unsubscribeActivity?.();
    unsubscribeActivity = null;

    document.removeEventListener("DOMContentLoaded", injectProgressBar);

    if (progressBarRoot) {
        progressBarRoot.unmount();
        progressBarRoot = null;
    }

    if (progressBarContainer) {
        progressBarContainer.remove();
        progressBarContainer = null;
    }

    if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
    }

    if (reinjectInterval) {
        clearInterval(reinjectInterval);
        reinjectInterval = null;
    }

    // Remove window resize listener
    window.removeEventListener("resize", scheduleUpdateProgressBarDimensions);

    // Stop progress polling to prevent memory leak
    stopProgressPolling();

    log.debug("Progress bar cleaned up");
}
