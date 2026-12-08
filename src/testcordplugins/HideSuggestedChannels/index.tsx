/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

const SUGGESTED_HEADER_TEXT = "Suggested";

let observer: MutationObserver | null = null;
let observedList: Element | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
const dismissed = new WeakSet<Element>();

function dismissSuggested() {
    const scope = document.querySelector('ul[aria-label="Channels"]');
    if (!scope) return;

    const headers = scope.querySelectorAll("h3");
    for (let i = 0; i < headers.length; i++) {
        const h = headers[i];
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

function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        attachToChannelList();
        dismissSuggested();
    }, 50);
}

function attachToChannelList() {
    const list = document.querySelector('ul[aria-label="Channels"]');
    if (list === observedList && observedList?.isConnected) return;
    observer?.disconnect();
    observedList = list;
    if (list) {
        observer ??= new MutationObserver(scheduleScan);
        observer.observe(list, { childList: true, subtree: true });
    }
}

export default definePlugin({
    id: "HideSuggestedChannels",
    name: "HideSuggestedChannels",
    description: "Automatically dismisses the \"Suggested\" channels section",
    authors: [TestcordDevs.Aviv],
    tags: ["Utility", "Servers"],

    flux: {
        CHANNEL_SELECT() {
            scheduleScan();
        },
        GUILD_SELECT() {
            scheduleScan();
        },
        LOAD_CHANNELS() {
            scheduleScan();
        },
    },

    start() {
        attachToChannelList();
        dismissSuggested();
    },

    stop() {
        if (scanTimer !== null) {
            clearTimeout(scanTimer);
            scanTimer = null;
        }
        observer?.disconnect();
        observer = null;
        observedList = null;
    },
});
