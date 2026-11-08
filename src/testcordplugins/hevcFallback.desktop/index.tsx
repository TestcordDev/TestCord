/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { PluginNative } from "@utils/types";

const Native = VencordNative.pluginHelpers.HEVCFallback as PluginNative<typeof import("./native")>;
const logger = new Logger("HEVCFallback");

// Chromium in Electron >= 43 ships no H.265 decoder. Discord's inline player buffers
// the whole file but decodes zero frames, so the video sits on a frozen first frame.
const STUCK_CHECK_DELAY_MS = 2500;

const handled = new WeakSet<HTMLVideoElement>();
const blobUrls = new Set<string>();

async function convert(video: HTMLVideoElement) {
    const src = video.currentSrc || video.src;
    if (!src) return;

    // Native ffmpeg can fetch the CDN url directly, but blob: sources are only
    // readable from inside the renderer.
    let buffer: ArrayBuffer | null = null;
    if (src.startsWith("blob:")) {
        try {
            buffer = await (await fetch(src)).arrayBuffer();
        } catch {
            logger.warn("Could not read blob source, letting ffmpeg try the url");
        }
    }

    const result = await Native.makePlayable(src, buffer);
    if (result.status === "supported") return;

    if (result.status !== "transcoded") {
        logger.warn(`Cannot convert video (${result.status}); opening externally`);
        VencordNative.native.openExternal(src);
        return;
    }

    const blobUrl = URL.createObjectURL(new Blob([result.data], { type: "video/mp4" }));
    blobUrls.add(blobUrl);

    const time = video.currentTime;
    const wasPlaying = !video.paused;
    video.src = blobUrl;
    video.load();
    video.addEventListener("loadedmetadata", () => {
        try { video.currentTime = time; } catch { /* live/edge case */ }
        if (wasPlaying) video.play().catch(() => { });
    }, { once: true });

    logger.info("Converted an HEVC attachment to H.264 for inline playback");
}

function onPlay(event: Event) {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || handled.has(video)) return;

    setTimeout(() => {
        if (handled.has(video) || video.paused || video.ended || video.readyState < 3) return;

        const frames = video.getVideoPlaybackQuality?.().totalVideoFrames;
        if (typeof frames === "number") {
            if (frames > 0) return;
        } else if (video.currentTime > 0.3) {
            return;
        }

        handled.add(video);
        void convert(video);
    }, STUCK_CHECK_DELAY_MS);
}

export default definePlugin({
    id: "HEVCFallback",
    name: "HEVCFallback",
    description: "Converts H.265/HEVC attachments to H.264 with ffmpeg so videos that Electron cannot decode still play inline",
    tags: ["Media", "Utility"],
    authors: [TestcordDevs.x2b],
    start() {
        document.addEventListener("play", onPlay, true);
    },
    stop() {
        document.removeEventListener("play", onPlay, true);
        for (const url of blobUrls) URL.revokeObjectURL(url);
        blobUrls.clear();
        void Native.clearCache();
    }
});
