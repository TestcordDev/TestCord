/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createVideoCopy, eventElement, findTileVideo, getMediaTile, releaseVideoCopy, syncVideoCopy } from "./videoTiles";

interface FullscreenOptions {
    doubleClick: boolean;
    hotkey: string;
    coverByDefault: boolean;
    autoHide: boolean;
}

interface PlayerOptions {
    kind: "stream" | "camera";
    source: () => HTMLVideoElement | null;
    coverByDefault?: boolean;
    autoHide?: () => boolean;
    doubleClick?: () => boolean;
    configure?: (video: HTMLVideoElement, stage: HTMLElement, toolbar: HTMLElement, signal: AbortSignal) => void;
}

let player: { doc: Document; kind: PlayerOptions["kind"]; close: () => void; } | null = null;

export function playerButton(doc: Document, label: string, action: () => void) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "vc-se-player-button";
    button.textContent = label;
    button.addEventListener("click", event => {
        event.stopPropagation();
        action();
    });
    return button;
}

export function openFullscreenPlayer(doc: Document, options: PlayerOptions) {
    const original = options.source();
    if (!original || !doc.body) return false;
    player?.close();

    const dialog = doc.createElement("dialog");
    dialog.className = "vc-se-player-dialog";
    dialog.setAttribute("aria-label", options.kind === "stream" ? "Immersive stream player" : "Fullscreen camera");
    const surface = doc.createElement("div");
    surface.className = "vc-se-player";
    const stage = doc.createElement("div");
    stage.className = "vc-se-player-stage";
    stage.tabIndex = -1;
    const video = createVideoCopy(doc);
    if (!syncVideoCopy(video, original)) return false;

    let cover = options.coverByDefault === true;
    const toolbar = doc.createElement("div");
    toolbar.className = "vc-se-player-toolbar";
    const fit = playerButton(doc, "Fill screen", () => {
        cover = !cover;
        updateFit();
    });
    function updateFit() {
        video.style.objectFit = cover ? "cover" : "contain";
        fit.textContent = cover ? "Fit to screen" : "Fill screen";
    }
    updateFit();

    const abort = new AbortController();
    const { signal } = abort;
    let wasFullscreen = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let syncTimer: ReturnType<typeof setInterval> | undefined;
    function close() {
        if (signal.aborted) return;
        abort.abort();
        clearTimeout(idleTimer);
        if (syncTimer !== undefined) {
            clearInterval(syncTimer);
            syncTimer = undefined;
        }
        if (player?.close === close) player = null;
        if (doc.fullscreenElement === surface) void doc.exitFullscreen().catch(() => { });
        releaseVideoCopy(video);
        dialog.close();
        dialog.remove();
    }

    function showControls() {
        surface.classList.remove("vc-se-player-idle");
        clearTimeout(idleTimer);
        if (!options.autoHide?.()) return;
        idleTimer = setTimeout(() => {
            if (!toolbar.contains(doc.activeElement) && !toolbar.matches(":hover") && options.autoHide?.()) {
                surface.classList.add("vc-se-player-idle");
            }
        }, 2000);
    }

    toolbar.append(fit, playerButton(doc, "Exit fullscreen", close));
    options.configure?.(video, stage, toolbar, signal);
    stage.append(video);
    surface.append(stage, toolbar);
    dialog.append(surface);
    doc.body.append(dialog);
    try {
        dialog.showModal();
    } catch {
        close();
        return false;
    }
    player = { doc, kind: options.kind, close };
    stage.focus({ preventScroll: true });
    dialog.addEventListener("close", close, { signal });
    doc.defaultView?.addEventListener("pagehide", close, { signal });
    doc.addEventListener("fullscreenchange", () => {
        if (doc.fullscreenElement === surface) wasFullscreen = true;
        else if (wasFullscreen) close();
    }, { signal });
    surface.addEventListener("pointermove", showControls, { signal });
    surface.addEventListener("focusin", showControls, { signal });
    surface.addEventListener("focusout", showControls, { signal });
    stage.addEventListener("dblclick", () => { if (options.doubleClick?.()) close(); }, { signal });
    showControls();

    // Keep the viewer attached to this tile when Discord swaps live tracks or removes the tile.
    syncTimer = setInterval(() => {
        const source = options.source();
        if (!source || !syncVideoCopy(video, source)) close();
    }, 500);
    // The modal remains a viewport-filling player on clients that reject real fullscreen.
    void surface.requestFullscreen?.().catch(() => { });
    return true;
}

export function closeFullscreenPlayer(kind?: PlayerOptions["kind"]) {
    if (player && (!kind || player.kind === kind)) player.close();
}

export function bindStreamFullscreen(win: Window, readOptions: () => FullscreenOptions, signal: AbortSignal) {
    let hovered: HTMLElement | null = null;
    const open = (tile: HTMLElement) => openFullscreenPlayer(win.document, {
        kind: "stream",
        source: () => tile.isConnected ? findTileVideo(tile) : null,
        coverByDefault: readOptions().coverByDefault,
        autoHide: () => readOptions().autoHide,
        doubleClick: () => readOptions().doubleClick,
    });

    win.addEventListener("pointerover", event => { hovered = getMediaTile(event.target, "stream"); }, { signal, passive: true });
    win.addEventListener("blur", () => { hovered = null; }, { signal });
    win.addEventListener("dblclick", event => {
        if (player?.doc === win.document || !readOptions().doubleClick || event.defaultPrevented) return;
        const tile = getMediaTile(event.target, "stream");
        if (!tile || !open(tile)) return;
        event.preventDefault();
        event.stopPropagation();
    }, { signal, capture: true });
    win.addEventListener("keydown", event => {
        const target = eventElement(event.target);
        if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
            || target?.closest("input, textarea, select, [contenteditable=true], [role=textbox]")) return;
        const key = readOptions().hotkey;
        if (!key || event.code !== key) return;
        if (player?.doc === win.document) {
            if (player.kind !== "stream") return;
            player.close();
        } else {
            const tile = getMediaTile(event.target, "stream") ?? hovered;
            if (!tile?.isConnected || !open(tile)) return;
        }
        event.preventDefault();
        event.stopPropagation();
    }, { signal, capture: true });
}

let immersiveController: AbortController | null = null;

export function startImmersiveFullscreen(readOptions: () => FullscreenOptions) {
    stopImmersiveFullscreen();
    immersiveController = new AbortController();
    bindStreamFullscreen(window, readOptions, immersiveController.signal);
}

export function stopImmersiveFullscreen() {
    immersiveController?.abort();
    immersiveController = null;
    closeFullscreenPlayer();
}
