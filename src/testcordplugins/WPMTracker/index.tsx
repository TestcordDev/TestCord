/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addContextMenuPatch, NavContextMenuPatchCallback, removeContextMenuPatch } from "@api/ContextMenu";
import { classNameToSelector } from "@utils/css";
import definePlugin from "@utils/types";
import { findCssClassesLazy } from "@webpack";
import { FluxDispatcher, Menu, SelectedChannelStore, UserStore } from "@webpack/common";

const WINDOW_MS = 8000;
const IDLE_RESET_MS = 3000;
const PENDING_WPM_TTL_MS = 10000;
/** Sent messages kept for the context menu; oldest are dropped first. */
const MAX_TRACKED_MESSAGES = 500;
const BASE_RIGHT_OFFSET_PX = 16;
const SLOWMODE_GAP_PX = 8;

const SlowmodeClasses = findCssClassesLazy("cooldownWrapper", "cooldownText");

let charTimestamps: number[] = [];
let idleTimeout: ReturnType<typeof setTimeout> | null = null;
let badge: HTMLDivElement | null = null;

/**
 * Last observed editor length per slate editor. Keyed per element because the thread
 * panel and the main chat input can both be mounted at once; one shared counter
 * turned every channel switch into a fake burst of typing.
 */
let lastLengths = new WeakMap<HTMLElement, number>();

const msgWpmMap = new Map<string, number>();
let lastSentWpm: { wpm: number; channelId: string; content: string; } | null = null;
let lastSentWpmTimeout: ReturnType<typeof setTimeout> | null = null;
let activeEditor: HTMLElement | null = null;
let badgeParent: HTMLElement | null = null;
let parentPosition = "";

function computeWpm(): number {
    const now = Date.now();
    charTimestamps = charTimestamps.filter(t => now - t <= WINDOW_MS);
    if (charTimestamps.length < 2) return 0;

    const first = charTimestamps[0];
    const last = charTimestamps[charTimestamps.length - 1];
    if (last <= first) return 0;
    const elapsedMinutes = (last - first) / 60000;

    const wordsTyped = charTimestamps.length / 5;
    return Math.round(wordsTyped / elapsedMinutes);
}

function computeRightOffset(textArea: HTMLElement): number {
    const form = textArea.closest("form");
    const cls = SlowmodeClasses.cooldownWrapper;
    const slowmode = form && cls ? form.querySelector<HTMLElement>(classNameToSelector(cls)) : null;
    if (!slowmode) return BASE_RIGHT_OFFSET_PX;

    const slowmodeRect = slowmode.getBoundingClientRect();
    if (slowmodeRect.width <= 0) return BASE_RIGHT_OFFSET_PX;

    const textAreaRect = textArea.getBoundingClientRect();
    return Math.max(BASE_RIGHT_OFFSET_PX, Math.ceil(textAreaRect.right - slowmodeRect.left) + SLOWMODE_GAP_PX);
}

function render() {
    if (!badge) return;
    const wpm = computeWpm();
    if (wpm > 0) {
        badge.textContent = `${wpm} WPM`;
        if (badge.parentElement) badge.style.right = `${computeRightOffset(badge.parentElement)}px`;
        badge.style.display = "block";
    } else {
        badge.style.display = "none";
    }
}

function ensureBadgeMounted(textArea: HTMLElement) {
    if (!badge) {
        badge = document.createElement("div");
        badge.className = "vc-wpm-tracker-root";
        badge.style.position = "absolute";
        badge.style.right = `${BASE_RIGHT_OFFSET_PX}px`;
        badge.style.bottom = "calc(100% + 6px)";
        badge.style.whiteSpace = "nowrap";
        badge.style.color = "var(--text-muted)";
        badge.style.fontWeight = "600";
        badge.style.fontSize = "12px";
        badge.style.fontFamily = "var(--font-code, monospace)";
        badge.style.pointerEvents = "none";
        badge.style.userSelect = "none";
        badge.style.zIndex = "50";
        badge.style.display = "none";
    }

    // Moving the single element keeps one badge even when Discord remounts the input
    // (channel switch, thread panel), instead of leaving a copy in a stale wrapper.
    if (!textArea.contains(badge)) {
        if (badgeParent && badgeParent.style.position === "relative") badgeParent.style.position = parentPosition;
        badgeParent = null;
        if (getComputedStyle(textArea).position === "static") {
            badgeParent = textArea;
            parentPosition = textArea.style.position;
            textArea.style.position = "relative";
        }
        textArea.appendChild(badge);
    }
}

function resetTracker() {
    charTimestamps = [];
    if (activeEditor) lastLengths.set(activeEditor, (activeEditor.textContent ?? "").length);
    if (badge) render();
}

function scheduleIdleReset() {
    if (idleTimeout) clearTimeout(idleTimeout);
    idleTimeout = setTimeout(resetTracker, IDLE_RESET_MS);
}

function registerCharacterDelta(delta: number) {
    if (delta === 0) return;
    const now = Date.now();
    if (delta > 0) {
        for (let i = 0; i < delta; i++) charTimestamps.push(now);
    } else {
        charTimestamps.splice(charTimestamps.length + delta, -delta);
    }
    render();
    scheduleIdleReset();
}

const inputHandler = (e: Event) => {
    const editor = e.target as HTMLElement | null;
    if (editor?.getAttribute?.("data-slate-editor") !== "true") return;

    const textArea = editor.closest('[class*="channelTextArea"]') as HTMLElement | null;
    if (!textArea) return;

    ensureBadgeMounted(textArea);

    const currentLength = (editor.textContent ?? "").length;
    if (activeEditor !== editor) {
        charTimestamps = [];
        activeEditor = editor;
    }
    const inputType = (e as InputEvent).inputType ?? "";
    const inserted = (e as InputEvent).data?.length ?? 0;
    const previousLength = lastLengths.get(editor) ?? Math.max(0, currentLength - inserted);
    lastLengths.set(editor, currentLength);
    const delta = currentLength - previousLength;
    if (!inputType || inputType === "insertText" || inputType === "insertCompositionText" || inputType.startsWith("delete")) {
        registerCharacterDelta(delta);
    }
};

const keydownResetHandler = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.getAttribute?.("data-slate-editor") !== "true") return;

    // Shift+Enter only adds a newline; only an actual send ends the typing burst.
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;

    const finalWpm = computeWpm();
    const channelId = SelectedChannelStore.getChannelId();
    if (finalWpm > 0 && channelId) {
        lastSentWpm = { wpm: finalWpm, channelId, content: target.textContent ?? "" };
        if (lastSentWpmTimeout) clearTimeout(lastSentWpmTimeout);
        // Expire the pending value in case Discord never dispatches MESSAGE_CREATE.
        lastSentWpmTimeout = setTimeout(() => {
            lastSentWpm = null;
        }, PENDING_WPM_TTL_MS);
    }
    resetTracker();
};

function rememberWpm(messageId: string, wpm: number) {
    msgWpmMap.set(messageId, wpm);
    if (msgWpmMap.size <= MAX_TRACKED_MESSAGES) return;

    // Map iterates in insertion order, so the first key is the oldest message.
    for (const oldest of msgWpmMap.keys()) {
        msgWpmMap.delete(oldest);
        return;
    }
}

function onMessageCreate({ message }: { message?: { id: string; channel_id?: string; content?: string; author?: { id: string; }; }; }) {
    if (lastSentWpm === null || message?.author?.id !== UserStore.getCurrentUser()?.id || message?.channel_id !== lastSentWpm.channelId || message?.content !== lastSentWpm.content) return;

    rememberWpm(message.id, lastSentWpm.wpm);
    lastSentWpm = null;
    if (lastSentWpmTimeout) {
        clearTimeout(lastSentWpmTimeout);
        lastSentWpmTimeout = null;
    }
}

const messageContextPatch: NavContextMenuPatchCallback = (children, props: { message?: { id: string; author?: { id: string; }; }; }) => {
    const message = props?.message;
    if (!message || message.author?.id !== UserStore.getCurrentUser()?.id) return;

    const wpm = msgWpmMap.get(message.id);
    if (wpm === undefined) return;

    children.push(
        <Menu.MenuItem
            id="vc-wpm-info"
            label={`Typing Speed: ${wpm} WPM`}
            action={() => { }}
        />
    );
};

function clearSession() {
    if (idleTimeout) clearTimeout(idleTimeout);
    if (lastSentWpmTimeout) clearTimeout(lastSentWpmTimeout);
    idleTimeout = lastSentWpmTimeout = null;
    charTimestamps = [];
    lastLengths = new WeakMap();
    msgWpmMap.clear();
    lastSentWpm = null;
    activeEditor = null;
    badge?.remove();
    badge = null;
    if (badgeParent && badgeParent.style.position === "relative") badgeParent.style.position = parentPosition;
    badgeParent = null;
}

export default definePlugin({
    name: "WPMTracker",
    description: "Shows live typing speed above chat and lets you view your WPM on right-clicked messages.",
    authors: [{ name: "TrashCord", id: 0n }],
    tags: ["Chat", "Utility", "Fun"],
    enabledByDefault: false,
    dependencies: ["ContextMenuAPI"],
    flux: {
        LOGOUT() { clearSession(); },
        CONNECTION_OPEN() { clearSession(); }
    },
    start() {
        document.addEventListener("input", inputHandler, true);
        document.addEventListener("keydown", keydownResetHandler, true);

        FluxDispatcher.subscribe("MESSAGE_CREATE", onMessageCreate);
        addContextMenuPatch("message", messageContextPatch);
    },

    stop() {
        document.removeEventListener("input", inputHandler, true);
        document.removeEventListener("keydown", keydownResetHandler, true);

        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessageCreate);
        removeContextMenuPatch("message", messageContextPatch);

        clearSession();
    }
});
