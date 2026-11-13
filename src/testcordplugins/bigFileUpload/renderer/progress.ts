/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Progress tracking system for file uploads
 * Manages upload progress state for the progress bar component
 */

import { pluginLogger as log } from "../logging";

export interface UploadProgress {
    uploadId: string;
    fileName: string;
    loaded: number;
    total: number;
    percent: number;
    speed: number;
    eta: number;
    transferred: number;
}

// Global progress state for multiple uploads
// Maps uploadId to progress
export const activeUploads = new Map<string, UploadProgress>();

// Currently displayed upload (for single progress bar view)
export let currentUploadId: string | null = null;

// Completion state - used to show "Upload Complete" briefly before hiding
export let isComplete = false;
let completionLogReported = false;

// Dispatched state - URL has been pasted into chat
export let isDispatched = false;

// Force hide state - used to immediately hide on error
export let forceHide = false;

// Total number of files being uploaded
export let totalFiles = 0;
export let completedFiles = 0;

// Reference to Native helpers
const Native = VencordNative?.pluginHelpers?.BigFileUpload as any;

// Store polling interval ID for cleanup
let progressPollingInterval: ReturnType<typeof setInterval> | null = null;
let batchActive = false;
const completedUploadIds = new Set<string>();
let forceHideResetTimer: ReturnType<typeof setTimeout> | null = null;
const activityListeners = new Set<() => void>();

function notifyActivityListeners(): void {
    for (const listener of activityListeners) {
        try {
            listener();
        } catch (error) {
            log.error("Upload activity listener error:", error);
        }
    }
}

export function hasActiveUploadWork(): boolean {
    return batchActive || activeUploads.size > 0;
}

export function subscribeUploadActivity(listener: () => void): () => void {
    activityListeners.add(listener);
    return () => {
        activityListeners.delete(listener);
    };
}

/**
 * Start polling for progress updates from the native layer
 * The progress bar component will read from currentProgress
 * Returns a cleanup function to stop polling
 */
export function startProgressPolling(): () => void {
    if (typeof window === "undefined") return () => {};

    if (!hasActiveUploadWork()) {
        return () => stopProgressPolling();
    }

    // Don't start multiple polling intervals
    if (progressPollingInterval !== null) {
        log.debug("Progress polling already running, skipping duplicate start");
        return () => stopProgressPolling();
    }

    log.debug("Starting progress polling...");

    // Poll for progress updates every 1000ms (1 second)
    // Avoids rate limits and reduces overhead
    progressPollingInterval = setInterval(async () => {
        if (!hasActiveUploadWork()) {
            stopProgressPolling();
            return;
        }

        const progress = await Native?.getLatestProgress?.();

        if (progress) {
            const existing = activeUploads.get(progress.uploadId);

            // Optimization: Only update state if progress changed significantly (>1%)
            // or if this is a new upload. This reduces unnecessary re-renders.
            const isNewUpload = !existing;
            const percentChange = existing ? Math.abs(progress.percent - existing.percent) : 100;
            const isSignificantChange = percentChange >= 1;

            // Also update on completion (100%) or when starting (0%)
            const isCompletionOrStart = progress.percent >= 100 || progress.percent === 0;

            let updated = false;
            if (isNewUpload || isSignificantChange || isCompletionOrStart) {
                activeUploads.set(progress.uploadId, {
                    ...progress,
                    transferred: progress.loaded
                });
                updated = true;

                if (isNewUpload) {
                    log.debug(`New upload tracked: ${progress.uploadId}`);
                }
            }

            // If no current upload is selected, set this as current
            if (!currentUploadId || !activeUploads.has(currentUploadId)) {
                currentUploadId = progress.uploadId;
                updated = true;
            }

            if (updated) {
                notifyActivityListeners();
            }
        } else if (!isComplete && activeUploads.size === 0) {
            // No progress and no active uploads
            currentUploadId = null;
            if (!batchActive && !forceHide) {
                stopProgressPolling();
            }
        }
    }, 1000);

    // Return cleanup function
    return () => stopProgressPolling();
}

/**
 * Stop progress polling (cleanup function)
 */
export function stopProgressPolling(): void {
    if (progressPollingInterval !== null) {
        clearInterval(progressPollingInterval);
        progressPollingInterval = null;
    }
}

/**
 * Complete an upload and show completion state briefly
 */
export function completeUpload(uploadId: string) {
    const before = { active: activeUploads.size, completed: completedFiles, total: totalFiles };

    // A very fast upload can finish before the first progress poll observes it.
    if (completedUploadIds.has(uploadId) || (!activeUploads.has(uploadId) && !batchActive)) {
        log.debug("completeUpload skipped (already completed)", { uploadId });
        return;
    }
    completedUploadIds.add(uploadId);
    activeUploads.delete(uploadId);

    // Increment completed files with validation
    completedFiles++;
    if (completedFiles > totalFiles && totalFiles > 0) {
        log.warn(`completedFiles (${completedFiles}) exceeds totalFiles (${totalFiles}), capping`);
        completedFiles = totalFiles;
    }

    const allFilesComplete = totalFiles > 0 ? completedFiles >= totalFiles : activeUploads.size === 0;
    // Sequential uploads may have no observed map entry between files.
    if (allFilesComplete) {
        batchActive = false;
        isComplete = true;
        // Non-atomic completions have no later dispatch step; let the UI hide.
        isDispatched = true;
        completionLogReported = false;
        // Clear native-side progress immediately to prevent re-polling stale data
        Native?.clearProgress?.();
        stopProgressPolling();
    } else {
        if (activeUploads.size === 0) Native?.clearProgress?.();
        // Switch to next upload if current one completed
        if (currentUploadId === uploadId) {
            const nextUpload = activeUploads.keys().next().value;
            currentUploadId = nextUpload || null;
        }
    }

    notifyActivityListeners();
    log.debug("completeUpload", { uploadId, before, after: { active: activeUploads.size, completed: completedFiles }, allDone: activeUploads.size === 0 });
}

/**
 * Atomically complete an upload AND mark as dispatched in a single operation.
 * This prevents race conditions where completion and dispatch happen separately,
 * which could leave the progress bar stuck if an error occurs between the two calls.
 * Use this for single-file uploads where the URL is sent to chat immediately after upload.
 */
export function completeAndDispatch(uploadId: string): void {
    const before = { active: activeUploads.size, completed: completedFiles, total: totalFiles };

    // A very fast upload can finish before the first progress poll observes it.
    if (completedUploadIds.has(uploadId) || (!activeUploads.has(uploadId) && !batchActive)) {
        log.debug("completeAndDispatch skipped (already completed)", { uploadId });
        return;
    }
    completedUploadIds.add(uploadId);
    activeUploads.delete(uploadId);

    // Increment completed files with validation
    completedFiles++;
    if (completedFiles > totalFiles && totalFiles > 0) {
        log.warn(`completedFiles (${completedFiles}) exceeds totalFiles (${totalFiles}), capping`);
        completedFiles = totalFiles;
    }

    const allFilesComplete = totalFiles > 0 ? completedFiles >= totalFiles : activeUploads.size === 0;
    // Set both states atomically (no timing gap between them)
    if (allFilesComplete) {
        batchActive = false;
        isComplete = true;
        isDispatched = true; // Set dispatch at same time to prevent race condition
        completionLogReported = false;
        // Clear native-side progress immediately
        Native?.clearProgress?.();
        stopProgressPolling();
    } else {
        if (activeUploads.size === 0) Native?.clearProgress?.();
        // Multiple files: switch to next upload, don't mark dispatched yet
        if (currentUploadId === uploadId) {
            const nextUpload = activeUploads.keys().next().value;
            currentUploadId = nextUpload || null;
        }
    }

    notifyActivityListeners();
    log.debug("completeAndDispatch", { uploadId, before, after: { active: activeUploads.size, completed: completedFiles }, dispatched: isDispatched });
}

// Export for progress bar component to access
export function getCurrentProgress(): UploadProgress | null {
    if (!currentUploadId) return null;
    return activeUploads.get(currentUploadId) || null;
}

const EMPTY_UPLOADS: UploadProgress[] = [];

// Get all active uploads
export function getAllUploads(): UploadProgress[] {
    if (activeUploads.size === 0) return EMPTY_UPLOADS;
    return Array.from(activeUploads.values());
}

// Export completion state
export function getIsComplete(): boolean {
    if (!isComplete) {
        completionLogReported = false;
        return false;
    }

    if (!completionLogReported) {
        log.debug(`getIsComplete() returning true (activeUploads: ${activeUploads.size}, completedFiles: ${completedFiles}/${totalFiles})`);
        completionLogReported = true;
    }
    return isComplete;
}

// Export dispatched state (URL has been pasted)
export function getIsDispatched(): boolean {
    return isDispatched;
}

// Mark URL as dispatched (pasted into chat)
export function markDispatched(): void {
    log.debug("markDispatched() called - URL has been pasted");
    isDispatched = true;
    notifyActivityListeners();
}

// Export force hide state
export function getForceHide(): boolean {
    return forceHide;
}

// Set force hide immediately (for error handling)
export function setForceHide(value: boolean): void {
    log.debug(`Setting forceHide to ${value}`);
    forceHide = value;
    notifyActivityListeners();
}

// Clear all global state (called when progress bar hides)
export function clearGlobalState(preserveForceHide = false): void {
    log.debug("clearGlobalState() called");
    batchActive = false;
    activeUploads.clear();
    completedUploadIds.clear();
    currentUploadId = null;
    isComplete = false;
    isDispatched = false;
    completionLogReported = false;
    if (!preserveForceHide) {
        forceHide = false; // Don't force hide by default
    }
    totalFiles = 0;
    completedFiles = 0;

    stopProgressPolling();
    // Also clear native progress to ensure clean state
    Native?.clearProgress?.();
    notifyActivityListeners();
}

// Clear state and force hide (for errors only)
export function clearAndForceHide(): void {
    forceHide = true; // Force immediate hide
    clearGlobalState(true);

    if (forceHideResetTimer !== null) {
        clearTimeout(forceHideResetTimer);
    }
    // Reset forceHide after a short delay to allow component to react
    forceHideResetTimer = setTimeout(() => {
        forceHide = false;
        forceHideResetTimer = null;
        notifyActivityListeners();
    }, 500);
}

// Start a new batch of uploads
export function startUploadBatch(fileCount: number): void {
    const previousState = { totalFiles, completedFiles, activeUploads: activeUploads.size, isComplete };
    const wasComplete = isComplete;

    if (forceHideResetTimer !== null) {
        clearTimeout(forceHideResetTimer);
        forceHideResetTimer = null;
    }

    // Clear any lingering completion state from previous uploads
    if (isComplete) {
        clearGlobalState();
    }

    batchActive = fileCount > 0;
    totalFiles = fileCount;
    completedFiles = 0;
    completedUploadIds.clear();
    isComplete = false;
    isDispatched = false;
    completionLogReported = false;
    forceHide = false; // Reset force hide when starting new upload

    if (batchActive) {
        startProgressPolling();
    }
    notifyActivityListeners();

    log.debug("startUploadBatch", { fileCount, previousState, clearedPrevious: wasComplete });
}

// Switch to viewing a different upload
export function switchToUpload(uploadId: string): void {
    if (activeUploads.has(uploadId)) {
        currentUploadId = uploadId;
        notifyActivityListeners();
    }
}

// Cancel an upload
export async function cancelUploadTracking(uploadId: string): Promise<boolean> {
    log.debug(`Cancelling upload: ${uploadId}`);

    try {
        if (!Native?.cancelUpload) return false;
        // Call native cancel function
        const result = await Native.cancelUpload(uploadId);

        if (result.success) {
            // Count cancellation as settled so a multi-file batch cannot wait forever.
            if (!completedUploadIds.has(uploadId)) {
                completedUploadIds.add(uploadId);
                completedFiles++;
                if (totalFiles > 0) completedFiles = Math.min(completedFiles, totalFiles);
            }
            activeUploads.delete(uploadId);

            // If this was the current upload, switch to next one or clear
            if (currentUploadId === uploadId) {
                const nextUpload = activeUploads.keys().next().value;
                currentUploadId = nextUpload || null;
            }

            if (activeUploads.size === 0 && (totalFiles === 0 || completedFiles >= totalFiles)) {
                clearGlobalState();
                log.info(`Upload ${uploadId} cancelled successfully`);
                return true;
            }

            notifyActivityListeners();
            log.info(`Upload ${uploadId} cancelled successfully`);
            return true;
        } else {
            log.error(`Failed to cancel upload ${uploadId}: ${result.error}`);
            return false;
        }
    } catch (error) {
        log.error(`Error cancelling upload ${uploadId}:`, error);
        return false;
    }
}
