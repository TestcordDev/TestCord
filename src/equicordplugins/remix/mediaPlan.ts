/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface UploadAction<T> {
    type: string;
    draftType?: number;
    files?: unknown;
    [key: string]: unknown;
}

export interface UploadClaim<T> {
    action: UploadAction<T>;
    target: T;
    files: T[];
}

export function claimUpload<T>(
    action: UploadAction<T>,
    channelMessageDraft: number,
    canEdit: (file: T) => boolean,
    approved: ReadonlySet<T>
): UploadClaim<T> | null {
    if (action.type !== "UPLOAD_ATTACHMENT_ADD_FILES" || action.draftType !== channelMessageDraft || !Array.isArray(action.files)) return null;
    const files = action.files as T[];
    if (!files.length || files.some(file => file == null || typeof file !== "object")) return null;
    const target = files.find(file => !approved.has(file) && canEdit(file));
    return target === undefined ? null : { action, target, files: [...files] };
}

export interface UploadDecision<T> {
    sendOriginal(): boolean;
    sendEdited(replacement: T): boolean;
    cancel(): boolean;
    fail(): boolean;
}

export function createUploadDecision<T>(
    claim: UploadClaim<T>,
    deliver: (files: T[]) => void,
    cleanup: () => void
): UploadDecision<T> {
    let settled = false;
    const resolve = (files: T[] | null, fallback = false): boolean => {
        if (settled) return false;
        settled = true;
        try {
            if (files) deliver(files);
        } catch (error) {
            if (fallback) {
                try {
                    deliver(claim.files);
                } catch { /* delivery failure cannot be repaired locally */ }
            } else {
                throw error;
            }
        } finally {
            cleanup();
        }
        return true;
    };

    return {
        sendOriginal: () => resolve(claim.files, true),
        sendEdited: replacement => resolve(claim.files.map(file => file === claim.target ? replacement : file), true),
        cancel: () => resolve(null),
        fail: () => resolve(claim.files, true)
    };
}

export type ImageLayout = "stretch" | "contain" | "cover";

export interface ImageExportPlan {
    width: number;
    height: number;
    layout: ImageLayout;
    format: "image/png" | "image/jpeg" | "image/webp";
    quality: number;
    censorBlock: number;
}

export function planImageExport(
    sourceWidth: number,
    sourceHeight: number,
    requestedWidth: number | undefined,
    requestedHeight: number | undefined,
    layout: ImageLayout,
    format: ImageExportPlan["format"],
    quality: number,
    censorBlock: number
): ImageExportPlan {
    if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1) throw new RangeError("Invalid source dimensions");
    const width = requestedWidth ?? sourceWidth;
    const height = requestedHeight ?? sourceHeight;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) throw new RangeError("Output dimensions must be between 1 and 8192 pixels");
    if (!["stretch", "contain", "cover"].includes(layout)) throw new TypeError("Unsupported image layout");
    if (!["image/png", "image/jpeg", "image/webp"].includes(format)) throw new TypeError("Unsupported image format");
    if (!Number.isFinite(quality) || quality < 0 || quality > 1) throw new RangeError("Quality must be between 0 and 1");
    if (!Number.isInteger(censorBlock) || censorBlock < 1 || censorBlock > 256) throw new RangeError("Censor block must be between 1 and 256 pixels");
    return { width, height, layout, format, quality, censorBlock };
}

export function planTrimRange(duration: number, requestedStart: number, requestedEnd: number, frameRate?: number) {
    if (![duration, requestedStart, requestedEnd].every(Number.isFinite) || duration <= 0) throw new RangeError("Invalid media range");
    const start = Math.max(0, Math.min(duration, requestedStart));
    const end = Math.max(0, Math.min(duration, requestedEnd));
    if (end <= start) throw new RangeError("Trim end must be after trim start");
    if (frameRate !== undefined && (!Number.isFinite(frameRate) || frameRate <= 0)) throw new RangeError("Invalid frame rate");
    return {
        start,
        end,
        ...(frameRate === undefined ? {} : { startFrame: Math.floor(start * frameRate), endFrame: Math.ceil(end * frameRate) })
    };
}
