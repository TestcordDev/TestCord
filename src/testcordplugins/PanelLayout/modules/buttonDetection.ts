/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getPanelLayoutPlainSettings } from "./registry";

export interface BtnItem {
    id: string;
    label: string;
    iconHTML: string;
}

export const S = {
    previewButtonContainer: ".previewButtonContainer",
    previewButton: ".buttonPreview",
    previewButtonOn: ".previewButtonOn",
    previewButtonOff: ".previewButtonOff",
    panelContainer: "section[class*=\"panels_\"] > [class*=\"container_\"]",
    panelButtons: "section[class*=\"panels_\"] > [class*=\"container_\"] > [class*=\"buttons_\"]",
    // Attribute-prefix matches instead of hashed class names (button__201d5):
    // Discord renames the hash on essentially every build, which silently
    // dropped every rule built on it. Only the stable prefix is matched.
    panelButton: "[class*=\"button_\"]",
    audioParent: "[class*=\"audioButtonParent_\"]",
    chevron: "[class*=\"buttonChevron_\"]",
    callContainer: ".container_e131a9",
    callControls: "[class*=\"actionButtons_\"]",
    callButton: "[class*=\"button_\"]",
    voiceStatus: "[class*=\"rtcConnectionStatus_\"]",
    pingIcon: "[class*=\"clickablePing_\"]",
    disconnect: "[class*=\"voiceButtonsContainer_\"]",
    accountWrapper: "[class*=\"accountPopoutButtonWrapper_\"]",
};

/** Match a class token by its stable prefix — hashes (plateMuted__67645) change per build. */
export function hasClassPrefix(el: Element | null | undefined, prefix: string): boolean {
    if (!el?.classList) return false;
    for (const c of el.classList) if (c.startsWith(prefix)) return true;
    return false;
}

export const TOGGLE_LABELS: Record<string, string[]> = {
    "Mute": ["Mute", "Unmute"],
    "Deafen": ["Deafen", "Undeafen"],
    "Camera": ["Turn On Camera", "Turn Off Camera"],
    "Screen Share": ["Share Your Screen", "Stop Sharing", "Stop Screen Sharing"],
    "Activity": ["Start An Activity", "End Activity", "Stop Activity"],
    "Game Activity": ["Enable Game Activity", "Disable Game Activity", "Game Activity"],
    "Spotify Activity": ["Turn on Spotify activity", "Turn off Spotify activity"],
    "Soundboard": ["Soundboard disabled when deafened", "Open Soundboard"],
    "Toggle Plugin Panel": ["Show Plugin Panel", "Hide Plugin Panel"],
};

// Both of these used to be rebuilt inside `getCanonicalLabel`, which the 1Hz panel poll
// calls once per button per tick. `Object.entries(TOGGLE_LABELS)` allocated an 8-tuple
// array (plus 8 sub-arrays) per call, and the prefix list another one.
const TOGGLE_LABEL_ENTRIES = Object.entries(TOGGLE_LABELS);
const PREFIXES = [
    "Enable ", "Disable ",
    "Turn On ", "Turn Off ",
    "Start ", "Stop ", "End "
];

export function getCanonicalLabel(label: string): string {
    for (const [canonical, aliases] of TOGGLE_LABEL_ENTRIES) {
        if (aliases.includes(label)) return canonical;
    }

    let cleaned = label;
    for (const prefix of PREFIXES) {
        if (cleaned.startsWith(prefix)) {
            cleaned = cleaned.slice(prefix.length);
            break;
        }
    }
    return cleaned;
}

export function getLabelFromDescribedBy(el: HTMLElement): string | null {
    const target = el.hasAttribute("aria-describedby") ? el : el.querySelector("[aria-describedby]");
    const describedBy = target?.getAttribute("aria-describedby");
    if (!describedBy) return null;

    for (const id of describedBy.split(/\s+/)) {
        const text = document.getElementById(id)?.textContent?.trim();
        if (text) return text;
    }
    return null;
}

export function getBtnLabelWithCallButtons(el: HTMLElement): string | null {
    return (
        el.getAttribute("aria-label") ||
        el.querySelector("button")?.getAttribute("aria-label") ||
        el.querySelector("[aria-label]")?.getAttribute("aria-label") ||
        getLabelFromDescribedBy(el) ||
        null
    );
}

export function getBtnLabel(el: HTMLElement): string | null {
    return (
        el.getAttribute("aria-label") ||
        el.querySelector("button")?.getAttribute("aria-label") ||
        el.querySelector("[aria-label]")?.getAttribute("aria-label") ||
        null
    );
}

export function getAllButtons(): HTMLElement[] {
    const out: HTMLElement[] = [];
    collectButtons(document.querySelector(S.panelButtons) as HTMLElement | null, out);
    collectButtons(document.querySelector(S.callControls) as HTMLElement | null, out);
    return out;
}

/**
 * Collect the elements PanelLayout addresses by their canonical label.
 *
 * A wrapper that holds several distinct labelled buttons — Discord's audio
 * settings parent (Input Options / Output Options) — must yield each inner
 * button, not itself. Treating it as one element labelled it after the first
 * button only, so Output Options never appeared in the list and hiding
 * "Input Options" hid both.
 */
function collectButtons(container: HTMLElement | null, out: HTMLElement[]): void {
    if (!container) return;
    for (const child of Array.from(container.children) as HTMLElement[]) {
        const inner = Array.from(child.querySelectorAll("button")) as HTMLElement[];
        out.push(...(inner.length > 1 ? inner : [child]));
    }
}

let btnItemsCache: BtnItem[] | null = null;
let btnItemsCacheKey = "";

export function clearBtnItemsCache() {
    btnItemsCache = null;
    btnItemsCacheKey = "";
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, ch => (
        ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;"
    ));
}

export function getBtnItems(orderResolver?: (id: string) => number, withCallButtons: boolean = false): BtnItem[] {
    const buttons = getAllButtons();

    const resolveRawLabel = withCallButtons ? getBtnLabelWithCallButtons : getBtnLabel;

    const key = `${withCallButtons ? "1:" : "0:"}${buttons.map(el => getCanonicalLabel(resolveRawLabel(el) ?? "")).join("|")}`;
    if (btnItemsCache && key === btnItemsCacheKey) {
        if (orderResolver) {
            return [...btnItemsCache].sort((a, b) => (orderResolver(a.id) ?? 0) - (orderResolver(b.id) ?? 0));
        }
        return btnItemsCache;
    }

    const seen = new Set<string>();
    const out: BtnItem[] = [];
    for (const el of buttons) {
        const rawLabel = resolveRawLabel(el);
        if (!rawLabel) continue;
        const label = getCanonicalLabel(rawLabel);
        if (seen.has(label)) continue;
        seen.add(label);

        let iconHTML = "";
        const svg = el.querySelector("svg");
        if (svg) {
            const clone = svg.cloneNode(true) as SVGElement;
            clone.removeAttribute("style");

            clone.querySelectorAll("defs, mask, [clip-path]").forEach(node => {
                if (node.id && node.id.includes("__lottie_element")) {
                    node.remove();
                }
            });
            clone.querySelectorAll('[style*="display: none"]').forEach(node => node.remove());

            const uniqueSuffix = Math.random().toString(36).substring(2, 7);
            const idNodes = clone.querySelectorAll("[id]");
            if (idNodes.length) {
                const idMap = new Map<string, string>();
                idNodes.forEach(node => {
                    const newId = `${node.id}-${uniqueSuffix}`;
                    idMap.set(node.id, newId);
                    node.id = newId;
                });
                clone.querySelectorAll("*").forEach(child => {
                    ["mask", "fill", "clip-path", "filter"].forEach(attr => {
                        const val = child.getAttribute(attr);
                        if (!val) return;
                        for (const [oldId, newId] of idMap) {
                            if (val === `url(#${oldId})` || val === `url('#${oldId}')` || val === `url("#${oldId}")`) {
                                child.setAttribute(attr, `url(#${newId})`);
                                break;
                            }
                        }
                    });
                });
            }

            iconHTML = clone.outerHTML;
        } else {
            const lottie = el.querySelector('[class*="lottieIcon"]');
            if (lottie) {
                const clone = lottie.cloneNode(true) as HTMLElement;
                iconHTML = clone.outerHTML;
            }
        }

        if (!iconHTML) {
            iconHTML = `<span style="font-size:11px;font-weight:bold;color:var(--text-muted);">${escapeHtml(label.slice(0, 2).toUpperCase())}</span>`;
        }

        out.push({ id: label, label, iconHTML });
    }

    const resolver = orderResolver ?? (id => {
        try {
            const configs = getPanelLayoutPlainSettings()?.buttonConfigs;
            return configs?.[id]?.order ?? 0;
        } catch {
            return 0;
        }
    });
    out.sort((a, b) => (resolver(a.id) ?? 0) - (resolver(b.id) ?? 0));
    btnItemsCache = out;
    btnItemsCacheKey = key;
    return out;
}
