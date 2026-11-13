/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

const SUGGESTED_HEADER_TEXT = "Suggested";

let observer: MutationObserver | null = null;
let scanQueued = false;
let scanFrameId: number | null = null;
const dismissed = new WeakSet<Element>();

function dismissSuggested() {
    const scope = document.querySelector('ul[aria-label="Channels"]') ?? document.body;
    const headers = scope.querySelectorAll("h3");

    for (const h of headers) {
        if (h.textContent?.trim() !== SUGGESTED_HEADER_TEXT) continue;

        const item = h.closest("li");
        if (!item || dismissed.has(item)) continue;

        const dismissBtn = item.querySelector('[role="button"]') as HTMLElement | null;
        if (dismissBtn) {
            dismissed.add(item);
            dismissBtn.click();
        }
    }
}

function hasRelevantAddedNode(mutations: MutationRecord[]): boolean {
    for (const m of mutations) {
        for (const node of m.addedNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = node as Element;
            if (el.tagName === "H3" || el.querySelector("h3") !== null) {
                return true;
            }
        }
    }
    return false;
}

function queueScan(mutations: MutationRecord[]) {
    if (scanQueued || !hasRelevantAddedNode(mutations)) return;
    scanQueued = true;
    scanFrameId = requestAnimationFrame(() => {
        scanFrameId = null;
        scanQueued = false;
        if (observer) dismissSuggested();
    });
}

export default definePlugin({
    id: "HideSuggestedChannels",
    name: "HideSuggestedChannels",
    description: "Automatically dismisses the \"Suggested\" channels section",
    authors: [TestcordDevs.Aviv],

    start() {
        dismissSuggested();
        observer = new MutationObserver(queueScan);
        observer.observe(document.body, { childList: true, subtree: true });
    },

    stop() {
        observer?.disconnect();
        observer = null;
        if (scanFrameId !== null) {
            cancelAnimationFrame(scanFrameId);
            scanFrameId = null;
        }
        scanQueued = false;
    },
});
