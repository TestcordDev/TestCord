/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const tileSelector = "[data-selenium-video-tile]";
const controls = "button, a, input, textarea, select, [role=button], [role=slider], [role=menuitem], [contenteditable=true]";
type TileKind = "stream" | "camera";

interface Fiber {
    memoizedProps?: { participant?: { id?: unknown; type?: unknown; user?: { id?: unknown; }; }; };
    return?: Fiber | null;
}

export function tileKind(tile: HTMLElement): TileKind | null {
    // Same participant enum as the call-tile meter: STREAM=0, HIDDEN_STREAM=1, USER=2.
    const key = Object.keys(tile).find(key => key.startsWith("__reactFiber$"));
    let fiber = key ? Reflect.get(tile, key) as Fiber | undefined : undefined;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return ?? undefined) {
        const participant = fiber.memoizedProps?.participant;
        if (!participant) continue;
        const { type, id, user } = participant;
        if (typeof type === "number") return type === 0 || type === 1 ? "stream" : type === 2 ? "camera" : null;
        if (typeof id === "string") {
            if (/^(guild|call):/.test(id)) return "stream";
            if (user?.id != null && String(user.id) === id) return "camera";
        }
    }
    return /^(guild|call):/.test(tile.getAttribute("data-selenium-video-tile") ?? "") ? "stream" : null;
}

export function liveVideoSource(video: HTMLVideoElement) {
    const stream = video.srcObject;
    return stream && "getVideoTracks" in stream && stream.getVideoTracks().some(track => track.readyState === "live") ? stream : null;
}

export function findTileVideo(tile: HTMLElement): HTMLVideoElement | null {
    let best: HTMLVideoElement | null = null;
    let largest = 0;
    for (const video of tile.querySelectorAll("video")) {
        if (!liveVideoSource(video) || video.dataset.vcStreamEnhancerFilterSink != null) continue;
        const area = video.clientWidth * video.clientHeight;
        if (area > largest) {
            largest = area;
            best = video;
        }
    }
    return best;
}

export function eventElement(target: EventTarget | null): Element | null {
    // The call popout has its own DOM constructors.
    return (target as Element | null)?.nodeType === 1 ? target as Element : null;
}

export function getMediaTile(target: EventTarget | null, kind: TileKind) {
    const element = eventElement(target);
    if (!element) return null;
    const tile = element.closest<HTMLElement>(tileSelector);
    if (!tile || tileKind(tile) !== kind) return null;
    const control = element.closest(controls);
    return control && control !== tile && tile.contains(control) ? null : tile;
}

export function syncVideoCopy(copy: HTMLVideoElement, source: HTMLVideoElement) {
    const stream = liveVideoSource(source);
    if (!stream) return false;
    const tracks = stream.getVideoTracks().filter(track => track.readyState === "live");
    const current = liveVideoSource(copy)?.getVideoTracks();
    if (current?.length !== tracks.length || !tracks.every((track, i) => track === current[i])) {
        // Share the existing video tracks only. Discord keeps ownership and plays its own audio.
        copy.srcObject = new MediaStream(tracks);
        void copy.play().catch(() => { });
    }
    const transform = source.ownerDocument.defaultView?.getComputedStyle(source).transform;
    const mirror = transform && transform !== "none" && new DOMMatrixReadOnly(transform).a < 0 ? "scaleX(-1)" : "";
    if (copy.style.transform !== mirror) copy.style.transform = mirror;
    return true;
}

export function createVideoCopy(doc: Document) {
    const copy = doc.createElement("video");
    copy.autoplay = copy.muted = copy.playsInline = true;
    copy.disablePictureInPicture = true;
    copy.dataset.vcSeViewerCopy = "";
    return copy;
}

export function releaseVideoCopy(copy: HTMLVideoElement) {
    copy.pause();
    copy.srcObject = null;
}
