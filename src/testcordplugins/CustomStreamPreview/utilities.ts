/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { ApplicationStreamingStore, ChannelStore, SelectedChannelStore, UserStore } from "@webpack/common";

import { ParsedStreamKey } from "./types";

export function t(arabic: string, english = arabic) { return english; }

/**
 * DataStore key holding the chosen preview image (base64 JPEG data URI).
 * Deliberately the SAME key as the original CustomStreamPreview, so an image you
 * already saved there keeps working and switching back and forth is lossless.
 */
export const PREVIEW_IMAGE_KEY = "CustomStreamPreview_image";

// Discord voice-channel type -> stream key prefix.
const ChannelTypeToStreamPrefix: Record<number, "call" | "guild"> = {
    1: "call", // DM
    2: "guild", // Guild voice
    3: "call", // Group DM
    13: "guild" // Stage voice
};

// ── Streaming state (read straight from Discord's store) ──────────────────────
/** True while the current user is actively streaming (screen sharing). */
export const getStreamingState = (): boolean =>
    Boolean(ApplicationStreamingStore.getCurrentUserActiveStream());

// ── Saved preview image (DataStore) ───────────────────────────────────────────
export const getSavedPreview = async (): Promise<string | null> =>
    (await DataStore.get<string>(PREVIEW_IMAGE_KEY)) ?? null;

export const savePreview = (image: string): Promise<void> =>
    DataStore.set(PREVIEW_IMAGE_KEY, image);

export const clearSavedPreview = (): Promise<void> =>
    DataStore.del(PREVIEW_IMAGE_KEY);

// ── Stream key handling ───────────────────────────────────────────────────────
export const parseStreamKey = (streamKey: string): ParsedStreamKey | null => {
    const [type, ...rest] = streamKey.split(":");

    if (type === "call") {
        const [channelId, userId] = rest;
        return { voiceChannelType: "call", channelId, userId };
    }

    if (type === "guild") {
        const [guildId, channelId, userId] = rest;
        return { voiceChannelType: "guild", guildId, channelId, userId };
    }

    return null;
};

/** Build the raw stream key for the current user's active voice channel, or null. */
export const buildCurrentStreamKey = (): string | null => {
    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (!channelId) return null;

    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return null;

    const prefix = ChannelTypeToStreamPrefix[channel.type];
    if (!prefix) return null;

    const userId = UserStore.getCurrentUser().id;
    const guildId = channel.getGuildId?.() ?? null;

    if (prefix === "guild" && guildId) return `guild:${guildId}:${channelId}:${userId}`;
    return `call:${channelId}:${userId}`;
};

// ── Image conversion (Discord's screen-share preview format) ──────────────────
/**
 * Converts an image file to a base64-encoded JPEG string following Discord's
 * screen-share preview format:
 *   - resized/cropped to 454x256 (16:9),
 *   - JPEG quality reduced to 10%,
 *   - encoded as a base64 image/jpeg data URI.
 *
 * This is the ORIGINAL pipeline, untouched. It is still what gets sent when the
 * enhanced pipeline is switched off (or has nothing better to send).
 */
export const imageFileToStreamPreview = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const reader = new FileReader();

        reader.onload = e => {
            if (e.target !== null) {
                img.src = e.target.result as string;
            } else {
                reject("FileReader failed to load file.");
            }
        };

        img.onload = () => {
            const targetWidth = 454;
            const targetHeight = Math.round((9 / 16) * targetWidth);

            const originalAspect = img.width / img.height;
            const targetAspect = 16 / 9;

            let sx = 0, sy = 0, sWidth = img.width, sHeight = img.height;

            if (originalAspect > targetAspect) {
                sWidth = img.height * targetAspect;
                sx = (img.width - sWidth) / 2;
            } else {
                sHeight = img.width / targetAspect;
                sy = (img.height - sHeight) / 2;
            }

            const canvas = document.createElement("canvas");
            canvas.width = targetWidth;
            canvas.height = targetHeight;
            const ctx = canvas.getContext("2d");

            if (!ctx) {
                reject("Failed to get canvas context.");
                return;
            }

            ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, targetWidth, targetHeight);
            resolve(canvas.toDataURL("image/jpeg", 0.1));
        };

        img.onerror = () => reject("Image failed to load.");
        reader.onerror = () => reject("FileReader failed.");

        reader.readAsDataURL(file);
    });
};

// ── Small DOM helpers ─────────────────────────────────────────────────────────
/** Opens the OS file picker for an image; `onFile` is not called if the dialog is cancelled. */
export const chooseImageFile = (onFile: (file: File) => void): void => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => {
        const file = input.files?.[0];
        if (file) onFile(file);
    };
    input.click();
};

const THUMBNAIL_STYLE_ID = "vc-custom-stream-preview-plus-thumbnails";

/**
 * Discord renders stream preview thumbnails with object-fit: contain, which leaves bars
 * around a non-16:9 image. This (optional, viewer-side) rule stretches them to fill the tile.
 * Same rule StreamEnhancer ships.
 */
export const setThumbnailStretch = (enabled: boolean): void => {
    document.getElementById(THUMBNAIL_STYLE_ID)?.remove();
    if (!enabled) return;

    const style = document.createElement("style");
    style.id = THUMBNAIL_STYLE_ID;
    style.textContent = 'img[src*="/streams/"] { object-fit: fill !important; }';
    document.head.append(style);
};
