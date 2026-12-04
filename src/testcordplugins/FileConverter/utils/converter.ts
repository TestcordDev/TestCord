/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { CloudUpload } from "@vencord/discord-types";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { ChannelStore, CloudUploader, DraftType, UploadAttachmentStore, UploadHandler, UploadManager } from "@webpack/common";

import { FFmpegService, nativeHelpers } from "../ffmpeg/FFmpegService";
import { detectMediaKind, normalizeOptions, PresetOptions } from "../ffmpeg/presets";
import { settings } from "../settings";

export const logger = new Logger("FileConverter", "#e86fa8");
export const ffmpeg = new FFmpegService();

export async function loadFFmpeg() {
    await ffmpeg.load();
}

export function getPresetOptions(): PresetOptions {
    return normalizeOptions(settings.store);
}

export function checkInputSize(size: number) {
    const configured = settings.store.maxInputSizeMB;
    const max = Number.isFinite(configured) && configured > 0 ? Math.min(500, configured) : 500;
    if (!Number.isFinite(size) || size < 0 || size > max * 1048576)
        throw new Error(`File exceeds the ${max} MB input limit (maximum 500 MB).`);
}

export async function queueUpload(file: File, channelId: string, draftType = DraftType.ChannelMessage) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) throw new Error("Channel not found");
    await UploadHandler.promptToUpload([file], channel, draftType);
}

export function replaceUpload(upload: CloudUpload, file: File, draftType = DraftType.ChannelMessage) {
    const { channelId } = upload;
    const uploads = UploadAttachmentStore?.getUploads(channelId, draftType) ?? [];
    const index = uploads.findIndex(u => u.id === upload.id);
    if (index < 0) throw new Error("The original attachment is no longer in this draft. Save the result instead.");
    if (typeof UploadManager.setUploads !== "function") throw new Error("Discord's upload queue API changed. Save the result instead.");
    const replacement = new CloudUploader({ file, platform: CloudUploadPlatform.WEB }, channelId);
    replacement.spoiler = upload.spoiler;
    replacement.description = upload.description;
    // Keep ordering and other files intact; never remove the original before a replacement exists.
    UploadManager.setUploads({ channelId, draftType, uploads: uploads.map((u, i) => i === index ? replacement : u) });
}

export async function fetchAttachment(url: string): Promise<Blob> {
    const configured = settings.store.maxInputSizeMB;
    const max = Number.isFinite(configured) && configured > 0 ? Math.min(500, configured) : 500;
    const data = await nativeHelpers().fetchAttachment(url, max * 1048576);
    return new Blob([data as BlobPart]);
}

export function getPendingMediaUploads(channelId: string, draftType = DraftType.ChannelMessage): CloudUpload[] {
    return (UploadAttachmentStore?.getUploads(channelId, draftType) ?? [])
        .filter(u => u.item?.file && detectMediaKind(u.filename, u.mimeType));
}
