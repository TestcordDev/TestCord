/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { FluxDispatcher, SelectedChannelStore } from "@webpack/common";

import { findTileVideo, getMediaTile, tileKind, tileSelector } from "./videoTiles";

type CameraControlsOptions = {
    wheelZoom: boolean;
    dragPan: boolean;
    floatingPanels: boolean;
};

type CameraView = { zoom: number; x: number; y: number; };
type CameraFullscreen = { overlay: HTMLDivElement; video: HTMLVideoElement; cover: boolean; };

const views = new Map<string, CameraView>();
const panels = new Map<HTMLVideoElement, HTMLDivElement>();
let readOptions: (() => CameraControlsOptions) | null = null;
let observer: MutationObserver | null = null;
let drag: { video: HTMLVideoElement; x: number; y: number; } | null = null;
let cameraFullscreen: CameraFullscreen | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;

const getVideo = (target: EventTarget | null): HTMLVideoElement | null => {
    if (cameraFullscreen && target instanceof Node && cameraFullscreen.overlay.contains(target)) {
        if (target instanceof Element && target.closest("button")) return null;
        return cameraFullscreen.video;
    }
    const tile = getMediaTile(target, "camera");
    return tile ? findTileVideo(tile) : null;
};

const getTile = (video: HTMLVideoElement): HTMLElement | null =>
    (video.closest?.(tileSelector) as HTMLElement | null) ?? null;

const getViewKey = (video: HTMLVideoElement) => {
    const tile = getTile(video);
    const tileId = tile?.getAttribute("data-selenium-video-tile");
    if (tileId) return `tile:${tileId}`;
    const streamId = video.srcObject instanceof MediaStream ? video.srcObject.id : "";
    return streamId ? `stream:${streamId}` : `camera:${video.currentSrc || "unknown"}`;
};

const apply = (video: HTMLVideoElement, view: CameraView) => {
    view.zoom = Math.max(1, Math.min(4, view.zoom));
    const box = (getTile(video) ?? video.parentElement ?? video).getBoundingClientRect();
    const limitX = Math.max(0, (view.zoom - 1) * box.width / 2);
    const limitY = Math.max(0, (view.zoom - 1) * box.height / 2);
    view.x = Math.max(-limitX, Math.min(limitX, view.x));
    view.y = Math.max(-limitY, Math.min(limitY, view.y));
    if (view.zoom === 1) {
        video.style.removeProperty("scale");
        video.style.removeProperty("translate");
        return;
    }
    video.style.setProperty("scale", String(view.zoom), "important");
    video.style.setProperty("translate", `${view.x}px ${view.y}px`, "important");
};

const viewFor = (video: HTMLVideoElement) => {
    const key = getViewKey(video);
    let view = views.get(key);
    if (!view) {
        view = { zoom: 1, x: 0, y: 0 };
        views.set(key, view);
    }
    return view;
};

const resetView = (video: HTMLVideoElement) => {
    views.delete(getViewKey(video));
    apply(video, { zoom: 1, x: 0, y: 0 });
};

const makeButton = (label: string, title: string, action: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    Object.assign(button.style, {
        padding: "4px 8px", border: "0", borderRadius: "4px", background: "#000b",
        color: "#fff", cursor: "pointer"
    });
    button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); action(); });
    return button;
};

const closePanel = (video: HTMLVideoElement) => {
    const panel = panels.get(video);
    if (!panel) return;
    const copy = panel.querySelector("video");
    if (copy) {
        copy.pause();
        copy.srcObject = null;
        copy.removeAttribute("src");
    }
    panel.remove();
    panels.delete(video);
};

const closeCameraFullscreen = () => {
    const active = cameraFullscreen;
    if (!active) return;
    cameraFullscreen = null;
    active.video.pause();
    active.video.srcObject = null;
    active.video.remove();
    const doc = active.overlay.ownerDocument;
    if (doc.fullscreenElement === active.overlay && typeof doc.exitFullscreen === "function") {
        void doc.exitFullscreen().catch(() => { });
    }
    active.overlay.remove();
};

const openCameraFullscreen = (source: HTMLVideoElement) => {
    closeCameraFullscreen();
    const doc = source.ownerDocument;
    const overlay = doc.createElement("div");
    Object.assign(overlay.style, {
        position: "fixed", inset: "0", zIndex: "2147483647", display: "flex",
        alignItems: "center", justifyContent: "center", background: "#000", overflow: "hidden"
    });
    const video = doc.createElement("video");
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    Object.assign(video.style, { width: "100%", height: "100%", objectFit: "contain" });
    if (source.srcObject instanceof MediaStream) {
        video.srcObject = source.srcObject;
        void video.play().catch(() => { });
    }
    const controls = doc.createElement("div");
    Object.assign(controls.style, { position: "absolute", top: "0", right: "0", display: "flex", gap: "8px", padding: "16px", zIndex: "1" });
    const fit = makeButton("Cover", "Switch between fit and cover", () => {
        if (!cameraFullscreen) return;
        cameraFullscreen.cover = !cameraFullscreen.cover;
        video.style.objectFit = cameraFullscreen.cover ? "cover" : "contain";
    });
    const reset = makeButton("Reset", "Reset camera zoom and pan", () => resetView(video));
    const exit = makeButton("Exit", "Exit camera fullscreen", closeCameraFullscreen);
    controls.append(fit, reset, exit);
    overlay.append(video, controls);
    doc.body.append(overlay);
    cameraFullscreen = { overlay, video, cover: false };
    const view = viewFor(video);
    apply(video, view);
    overlay.addEventListener("dblclick", event => { event.preventDefault(); closeCameraFullscreen(); });
    if (typeof overlay.requestFullscreen === "function") void overlay.requestFullscreen().catch(() => { });
};

const openPanel = (video: HTMLVideoElement) => {
    if (!readOptions?.().floatingPanels) return;
    closePanel(video);
    const panel = document.createElement("div");
    const stage = document.createElement("div");
    const copy = document.createElement("video");
    const header = document.createElement("div");
    const close = makeButton("×", "Close camera panel", () => closePanel(video));
    const full = makeButton("↗", "Open camera fullscreen", () => openCameraFullscreen(video));
    const reset = makeButton("↺", "Reset camera zoom and pan", () => resetView(copy));
    Object.assign(panel.style, {
        position: "fixed", left: "24px", bottom: "24px", width: "320px", height: "200px",
        zIndex: "2147483000", background: "#000", borderRadius: "8px", overflow: "hidden",
        boxShadow: "0 8px 24px #0008", resize: "both", border: "1px solid #ffffff33"
    });
    Object.assign(stage.style, { position: "absolute", inset: "0" });
    Object.assign(copy.style, { width: "100%", height: "100%", objectFit: "contain" });
    Object.assign(header.style, { position: "absolute", top: "0", right: "0", zIndex: "1", display: "flex", gap: "4px", padding: "8px" });
    copy.autoplay = true;
    copy.muted = true;
    copy.playsInline = true;
    if (video.srcObject instanceof MediaStream) {
        copy.srcObject = video.srcObject;
        void copy.play().catch(() => { });
    } else if (video.currentSrc) copy.src = video.currentSrc;
    stage.append(copy);
    header.append(reset, full, close);
    panel.append(stage, header);
    document.body.append(panel);
    panels.set(video, panel);
    apply(copy, viewFor(video));
};

const ensurePanelButton = (tile: HTMLElement, video: HTMLVideoElement) => {
    if (!readOptions?.().floatingPanels || tile.querySelector("[data-vc-se-camera-panel]")) return;
    if (getComputedStyle(tile).position === "static") tile.style.position = "relative";
    const button = makeButton("↗", "Open camera panel", () => openPanel(video));
    button.setAttribute("data-vc-se-camera-panel", "true");
    Object.assign(button.style, { position: "absolute", top: "8px", right: "8px", zIndex: "3", opacity: "0" });
    tile.addEventListener("mouseenter", () => { button.style.opacity = "1"; });
    tile.addEventListener("mouseleave", () => { button.style.opacity = "0"; });
    tile.append(button);
};

const liveVideos = typeof document !== "undefined" ? document.getElementsByTagName("video") : null;

function scan() {
    if (!readOptions?.().floatingPanels) return;
    if (!liveVideos || liveVideos.length === 0) return;
    document.querySelectorAll<HTMLElement>("div[data-selenium-video-tile]").forEach(tile => {
        if (tileKind(tile) !== "camera") return;
        const camera = findTileVideo(tile);
        if (camera) ensurePanelButton(tile, camera);
    });
}

function scheduleScan() {
    if (scanTimer !== null) return;
    if (!liveVideos || liveVideos.length === 0) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        scan();
    }, 500);
}

function onWheel(event: WheelEvent) {
    if (!cameraFullscreen && (!liveVideos || liveVideos.length === 0)) return;
    if (!readOptions?.().wheelZoom || event.defaultPrevented || event.ctrlKey) return;
    const video = getVideo(event.target);
    if (!video) return;
    const view = viewFor(video);
    const previous = view.zoom;
    const next = Math.max(1, Math.min(4, previous * Math.exp(-event.deltaY * 0.0015)));
    if (next === previous) return;
    event.preventDefault();

    // Keep the point under the cursor in place while the zoom changes.
    const box = (getTile(video) ?? video.parentElement ?? video).getBoundingClientRect();
    const pointerX = event.clientX - (box.left + box.width / 2);
    const pointerY = event.clientY - (box.top + box.height / 2);
    view.x = pointerX - (pointerX - view.x) * (next / previous);
    view.y = pointerY - (pointerY - view.y) * (next / previous);
    view.zoom = next;
    if (next === 1) {
        view.x = 0;
        view.y = 0;
    }
    apply(video, view);
}

function onPointerDown(event: PointerEvent) {
    if (!cameraFullscreen && (!liveVideos || liveVideos.length === 0)) return;
    if (!readOptions?.().dragPan || event.button !== 0 || event.defaultPrevented) return;
    const video = getVideo(event.target);
    if (!video || viewFor(video).zoom <= 1) return;
    drag = { video, x: event.clientX, y: event.clientY };
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", onPointerUp, true);
}

function onPointerMove(event: PointerEvent) {
    if (!drag) return;
    const view = viewFor(drag.video);
    view.x += event.clientX - drag.x;
    view.y += event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    apply(drag.video, view);
    event.preventDefault();
}

function onPointerUp() {
    if (!drag) return;
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    drag = null;
}

function onDoubleClick(event: MouseEvent) {
    if (cameraFullscreen || !liveVideos || liveVideos.length === 0) return;
    const video = getVideo(event.target);
    if (!video) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openCameraFullscreen(video);
}

function onAuxClick(event: MouseEvent) {
    if (event.button !== 1 || (!cameraFullscreen && (!liveVideos || liveVideos.length === 0))) return;
    const video = getVideo(event.target);
    if (!video) return;
    resetView(video);
    event.preventDefault();
}

function syncFullscreenClass() {
    document.documentElement.classList.toggle("vc-stream-enhancer-fullscreen", !!document.fullscreenElement);
}

function onFullscreenChange() {
    syncFullscreenClass();
    if (cameraFullscreen && !cameraFullscreen.overlay.ownerDocument.fullscreenElement) closeCameraFullscreen();
}

function syncVoiceObserver() {
    const inVoice = Boolean(SelectedChannelStore?.getVoiceChannelId?.());
    if (inVoice) {
        if (!observer && document.body) {
            observer = new MutationObserver(scheduleScan);
            observer.observe(document.body, { childList: true, subtree: true });
        }
        scan();
    } else if (observer) {
        observer.disconnect();
        observer = null;
        if (scanTimer !== null) {
            clearTimeout(scanTimer);
            scanTimer = null;
        }
    }
}

export function startCameraControls(options: () => CameraControlsOptions) {
    readOptions = options;
    document.addEventListener("wheel", onWheel, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("dblclick", onDoubleClick, true);
    document.addEventListener("auxclick", onAuxClick, true);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    FluxDispatcher.subscribe("VOICE_CHANNEL_SELECT", syncVoiceObserver);
    FluxDispatcher.subscribe("RTC_CONNECTION_STATE", syncVoiceObserver);
    syncFullscreenClass();
    syncVoiceObserver();
}

export function stopCameraControls() {
    document.removeEventListener("wheel", onWheel, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("dblclick", onDoubleClick, true);
    document.removeEventListener("auxclick", onAuxClick, true);
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    FluxDispatcher.unsubscribe("VOICE_CHANNEL_SELECT", syncVoiceObserver);
    FluxDispatcher.unsubscribe("RTC_CONNECTION_STATE", syncVoiceObserver);
    document.documentElement.classList.remove("vc-stream-enhancer-fullscreen");
    observer?.disconnect();
    observer = null;
    if (scanTimer !== null) clearTimeout(scanTimer);
    scanTimer = null;
    closeCameraFullscreen();
    for (const video of panels.keys()) closePanel(video);
    readOptions = null;
}
