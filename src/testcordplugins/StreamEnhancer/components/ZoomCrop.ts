/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { streamEnhancerSettings } from "../settings";
import * as streamState from "../state";
import type { StreamParticipant } from "../types";

export const cropOptions = [
    { label: "Off", value: 0 },
    { label: "16:9", value: 16 / 9 },
    { label: "21:9", value: 21 / 9 },
    { label: "4:3", value: 4 / 3 }
] as const;
const validCrop = (value: unknown): value is number => cropOptions.some(option => option.value === value);
const ownerFor = (participant: StreamParticipant) => participant.id ? streamState.parseStreamKey(participant.id)?.ownerId : undefined;

export function getStreamCrop(participant: StreamParticipant) {
    const owner = ownerFor(participant);
    const crops = streamEnhancerSettings.store.crops;
    const crop: unknown = owner && crops && Object.hasOwn(crops, owner) ? crops[owner] : 0;
    return validCrop(crop) ? crop : 0;
}

export function setStreamCrop(participant: StreamParticipant, crop: number) {
    const owner = ownerFor(participant);
    if (!owner || !/^\d{1,32}$/.test(owner) || !validCrop(crop)) return;
    const crops: Record<string, number> = {};
    for (const [key, value] of Object.entries(streamEnhancerSettings.store.crops ?? {})) {
        if (/^\d{1,32}$/.test(key) && key !== owner && validCrop(value) && value !== 0) crops[key] = value;
    }
    if (crop) crops[owner] = crop;
    streamEnhancerSettings.store.crops = crops;
}

export function fitCropSize(width: number, height: number, aspect: number) {
    if (![width, height, aspect].every(value => Number.isFinite(value) && value > 0)) return { width: 0, height: 0 };
    return width / height > aspect ? { width: height * aspect, height } : { width, height: width / aspect };
}

export function cropGeometry(width: number, height: number, sourceAspect: number, crop: number) {
    const box = fitCropSize(width, height, crop || sourceAspect);
    const source = fitCropSize(width, height, sourceAspect);
    const region = fitCropSize(source.width, source.height, crop || sourceAspect);
    return { ...box, sourceWidthFraction: source.width ? region.width / source.width : 1, sourceHeightFraction: source.height ? region.height / source.height : 1 };
}

export function fillZoom(next: number, current: number, width: number, height: number, aspect: number) {
    if (next <= 1) return next;
    const content = fitCropSize(width, height, aspect);
    if (!content.width || !content.height) return next;
    // Round up because the existing zoom owner stores two decimal places.
    const fill = Math.ceil(Math.max(width / content.width, height / content.height) * 100) / 100;
    return next >= fill ? next : next > current ? fill : 1;
}

function videoNear(anchor: HTMLElement | null, participant: StreamParticipant): HTMLVideoElement | null {
    let node = anchor;
    for (let depth = 0; node && depth < 12; depth++, node = node.parentElement) {
        const tiles = [...node.querySelectorAll<HTMLElement>("[data-selenium-video-tile]")];
        const tile = tiles.find(tile => tile.getAttribute("data-selenium-video-tile") === participant.id);
        if (tile) return tile.querySelector<HTMLVideoElement>("video:not([data-vc-stream-enhancer-filter-sink])");
        const videos = [...node.querySelectorAll<HTMLVideoElement>("video[data-vc-stream-fit]:not([data-vc-stream-enhancer-filter-sink])")];
        if (videos.length === 1) return videos[0];
        if (videos.length > 1) return null;
    }
    return null;
}

export function setViewerZoom(participant: StreamParticipant, next: number, anchor: HTMLElement | null) {
    if (streamState.isStreamParticipant(participant) && streamEnhancerSettings.store.fillOnZoom) {
        const crop = getStreamCrop(participant);
        const video = videoNear(anchor, participant);
        const frame = video?.parentElement;
        if (video && frame && (crop || streamState.getRenderedStreamFitMode(participant.id) === "contain")) {
            next = fillZoom(next, streamState.getRenderedStreamScalePercent(participant.id) / 100, frame.clientWidth, frame.clientHeight, crop || video.videoWidth / video.videoHeight);
        }
    }
    // ponytail: retain the existing owner's 50%-200% ceiling; larger zoom needs an owner-level change.
    streamState.setRenderedStreamScale(participant, next);
}

export function attachStreamCrop(anchor: HTMLElement | null, participant: StreamParticipant, crop: number) {
    if (!anchor || !streamState.isStreamParticipant(participant) || !crop) return () => { };
    let video: HTMLVideoElement | null = null;
    let frame: HTMLElement | null = null;
    let restore: (() => void) | undefined;
    const resize = new ResizeObserver(() => apply());
    const snapshot = (element: HTMLElement, props: string[]) => {
        const values = props.map(prop => [prop, element.style.getPropertyValue(prop), element.style.getPropertyPriority(prop)]);
        return () => values.forEach(([prop, value, priority]) => value ? element.style.setProperty(prop, value, priority) : element.style.removeProperty(prop));
    };
    const clear = () => {
        resize.disconnect();
        video?.removeEventListener("loadedmetadata", apply);
        restore?.();
        restore = undefined;
        video = null;
        frame = null;
    };
    const apply = () => {
        const nextVideo = videoNear(anchor, participant);
        const nextFrame = nextVideo?.parentElement ?? null;
        if (video !== nextVideo || frame !== nextFrame) {
            clear();
            video = nextVideo;
            frame = nextFrame;
            if (video && frame) {
                const restoreVideo = snapshot(video, ["position", "left", "top", "translate", "width", "height", "max-width", "max-height", "object-fit", "object-position"]);
                const restoreFrame = snapshot(frame, ["position", "overflow"]);
                restore = () => { restoreVideo(); restoreFrame(); };
                resize.observe(frame);
                video.addEventListener("loadedmetadata", apply);
            }
        }
        if (!video || !frame || !video.videoWidth || !video.videoHeight) return;
        const box = cropGeometry(frame.clientWidth, frame.clientHeight, video.videoWidth / video.videoHeight, crop);
        if (!box.width || !box.height) return;
        const declarations = {
            position: "absolute", left: "50%", top: "50%", translate: "-50% -50%",
            width: `${box.width}px`, height: `${box.height}px`, "max-width": "none", "max-height": "none", "object-fit": "cover", "object-position": "center"
        };
        for (const [key, value] of Object.entries(declarations)) if (video.style.getPropertyValue(key) !== value) video.style.setProperty(key, value, "important");
        if (frame.ownerDocument.defaultView?.getComputedStyle(frame).position === "static") frame.style.setProperty("position", "relative", "important");
        frame.style.setProperty("overflow", "hidden", "important");
    };
    apply();
    const mutations = new MutationObserver(apply);
    let scope: HTMLElement | null = anchor;
    for (let i = 0; scope && i < 12; i++, scope = scope.parentElement) {
        if (scope.querySelector("video")) break;
    }
    if (scope) mutations.observe(scope, { childList: true, subtree: true });
    return () => { mutations.disconnect(); clear(); };
}
