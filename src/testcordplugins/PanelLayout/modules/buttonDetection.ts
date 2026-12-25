/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { i18n } from "@webpack/common";

import { getPanelLayoutPlainSettings } from "./registry";

export interface BtnItem {
    id: string;
    label: string;
    iconHTML: string;
    isPluginButton?: boolean;
    hasIconColorFix?: boolean;
    isPlateMuted?: boolean;
    isRedGlow?: boolean;
    isChecked?: boolean | null;
}

export const NATIVE_BUTTON_LABELS = new Set([
    "Toggle Plugin Panel", "Mute", "Deafen", "User Settings", "Input Options", "Output Options",
]);

export const AUDIO_BUTTON_PAIRS: ReadonlyArray<readonly [primary: string, options: string]> = [
    ["Mute", "Input Options"],
    ["Deafen", "Output Options"],
];

export const S = {
    previewButtonContainer: ".previewButtonContainer",
    previewButton: ".buttonPreview",
    previewButtonOn: ".previewButtonOn",
    previewButtonOff: ".previewButtonOff",
    panelContainer: "section[class*=\"panels_\"] > [class*=\"container_\"]",
    panelButtons: "section[class*=\"panels_\"] > [class*=\"container_\"] > [class*=\"buttons_\"]",
    panelButton: "[class*=\"button_\"]",
    audioParent: "[class*=\"audioButtonParent_\"]",
    chevron: "[class*=\"buttonChevron_\"]",
    callContainer: "[class*=\"panels_\"] [class*=\"container_\"]",
    callControls: "[class*=\"actionButtons_\"]",
    callButton: "[class*=\"button_\"]",
    voiceStatus: "[class*=\"rtcConnectionStatus_\"]",
    pingIcon: "[class*=\"clickablePing_\"]",
    disconnect: "[class*=\"voiceButtonsContainer_\"]",
    accountWrapper: "[class*=\"accountPopoutButtonWrapper_\"]",
    panelsContainer: "section[class*=\"panels_\"]",
    nameplateContainer: "section[class*=\"panels_\"] > [class*=\"container_\"]",
    nameplateWrapper: "section[class*=\"panels_\"] > [class*=\"container_\"] [class*=\"container_\"]",
};

export const TOGGLE_LABELS: Record<string, string[]> = {
    "Mute": ["Mute", "Unmute"],
    "Deafen": ["Deafen", "Undeafen"],
    "Camera": ["Turn On Camera", "Turn Off Camera", "Turn off Camera", "Camera Unavailable"],
    "Screen Share": ["Share Your Screen", "Stop Sharing", "Stop Screen Sharing", "Screen Sharing Unavailable", "You can't stream into this channel."],
    "Activity": [
        "Start an Activity",
        "End Activity",
        "Stop Activity",
        "You do not have permissions to use Activities in this channel.",
        "You cannot launch activities in age-restricted channels.",
        "You cannot launch Activities in this channel.",
    ],
    "Game Activity": ["Enable Game Activity", "Disable Game Activity", "Game Activity"],
    "Spotify Activity": ["Turn on Spotify activity", "Turn off Spotify activity"],
    "Soundboard": [
        "Open Soundboard",
        "Open Soundboard, new sounds available",
        "Soundboard disabled when deafened",
        "Soundboard disabled when server muted",
        "Soundboard disabled when suppressed",
    ],
    "Toggle Plugin Panel": ["Show Plugin Panel", "Hide Plugin Panel"],
};

// Discord i18n message hash keys for native panel and voice call controls so
// non-English Discord locales map aria-labels back to canonical English keys.
const INTL_LABEL_KEYS: ReadonlyArray<readonly [canonical: string, keys: readonly string[]]> = [
    ["Mute", ["w4m945", "YqAjXy"]],
    ["Deafen", ["wjcRFX", "2US872"]],
    ["Input Options", ["fRzCbB"]],
    ["Output Options", ["aA4Vce"]],
    ["User Settings", ["cduTBL"]],
    ["Camera", ["kgIe9a", "4xAQ5w", "8jSzSe"]],
    ["Screen Share", ["fjBNo1", "GFr0GR", "uQn9B8"]],
    ["Activity", ["qJvTKQ", "hHGrWz", "pKLV22", "j29zCr"]],
    ["Soundboard", ["6EJvHt", "D923q4", "X1lQli", "Ox4/zU", "+YBKYI"]],
];

let localizedLabelLocale = "";
let localizedLabelMap: Map<string, string> | null = null;

function getLocalizedLabelMap(): Map<string, string> | null {
    if (typeof i18n === "undefined") return null;
    let intl: { currentLocale?: unknown; string?: (msg: unknown) => unknown; } | undefined;
    let messages: Record<string, unknown> | undefined;
    try {
        intl = i18n?.intl;
        messages = i18n?.t;
    } catch {
        return null;
    }
    if (!intl || typeof intl.string !== "function" || !messages) return null;

    const locale = typeof intl.currentLocale === "string" ? intl.currentLocale : "";
    if (localizedLabelMap && localizedLabelLocale === locale) return localizedLabelMap;

    const map = new Map<string, string>();
    for (const [canonical, keys] of INTL_LABEL_KEYS) {
        for (const key of keys) {
            try {
                const msg = messages[key];
                if (!msg) continue;
                const localized = intl.string(msg);
                if (typeof localized === "string" && localized.length > 0) {
                    map.set(localized, canonical);
                }
            } catch {
                // Ignore missing or formatted-only intl keys across Discord updates
            }
        }
    }
    if (map.size === 0) return null;
    localizedLabelLocale = locale;
    localizedLabelMap = map;
    return map;
}

// Both of these used to be rebuilt inside `getCanonicalLabel`, which the 1Hz panel poll
// calls once per button per tick. `Object.entries(TOGGLE_LABELS)` allocated an 8-tuple
// array (plus 8 sub-arrays) per call, and the prefix list another one.
const TOGGLE_LABEL_ENTRIES = Object.entries(TOGGLE_LABELS);
const PREFIXES = [
    "Enable ", "Disable ",
    "Turn On ", "Turn Off ", "Turn on ", "Turn off ",
    "Start ", "Stop ", "End "
];

export function getCanonicalLabel(label: string): string {
    const localized = getLocalizedLabelMap()?.get(label);
    if (localized) return localized;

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

const SCOPED_PANEL_BUTTONS = ":scope > [class*=\"container_\"] > [class*=\"buttons_\"]";

export function getAllButtons(withCallButtons = true, panelsRoot?: Element | null): HTMLElement[] {
    const out: HTMLElement[] = [];
    const panelButtonsEl = panelsRoot
        ? panelsRoot.querySelector<HTMLElement>(SCOPED_PANEL_BUTTONS)
        : document.querySelector<HTMLElement>(S.panelButtons);
    collectButtons(panelButtonsEl, out);
    if (withCallButtons) {
        const callControlsEl = panelsRoot
            ? panelsRoot.querySelector<HTMLElement>(S.callControls)
            : document.querySelector<HTMLElement>(S.callControls);
        collectButtons(callControlsEl, out);
    }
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

function sanitizeClonedSvg(clone: SVGElement, preserveFitStyle = false): void {
    if (preserveFitStyle) {
        clone.setAttribute("style", "width: 100%; height: 100%;");
    } else {
        clone.removeAttribute("style");
    }

    clone.querySelectorAll("defs, mask, [clip-path]").forEach(node => {
        if (node.id && node.id.includes("__lottie_element")) {
            node.remove();
        }
    });
    clone.querySelectorAll('[style*="display: none"]').forEach(node => node.remove());

    const uniqueSuffix = Math.random().toString(36).substring(2, 7);
    const idNodes = clone.querySelectorAll("[id]");
    if (!idNodes.length) return;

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

function inspectButtonState(el: HTMLElement) {
    const btn = el.tagName === "BUTTON" ? el : (el.querySelector("button") ?? el);
    const lottie = el.querySelector<HTMLElement>('[class*="lottieIcon"]');
    const lottieColor = lottie?.style.getPropertyValue("--__lottieIconColor").trim() ?? "";
    const isPluginButton = el.classList.contains("vc-plugin-icon-button") || btn.classList.contains("vc-plugin-icon-button");
    const hasIconColorFix = el.classList.contains("icon-color-fix") || btn.classList.contains("icon-color-fix");
    const isPlateMuted = el.matches('[class*="plateMuted_"]') || btn.matches('[class*="plateMuted_"]');
    const isRedGlow = el.matches('[class*="redGlow_"]') || btn.matches('[class*="redGlow_"]');
    const aria = btn.getAttribute("aria-checked")
        ?? el.getAttribute("aria-checked")
        ?? btn.getAttribute("aria-pressed")
        ?? el.getAttribute("aria-pressed");
    const isChecked = aria === "true" ? true : aria === "false" ? false : null;

    return { lottie, lottieColor, isPluginButton, hasIconColorFix, isPlateMuted, isRedGlow, isChecked };
}

export function getBtnItems(orderResolver?: (id: string) => number, withCallButtons: boolean = false): BtnItem[] {
    const buttons = getAllButtons(withCallButtons);
    const resolver = orderResolver ?? (id => getPanelLayoutPlainSettings().buttonConfigs?.[id]?.order ?? 0);
    const sort = (items: BtnItem[]) => [...items].sort((a, b) => resolver(a.id) - resolver(b.id));

    const resolveRawLabel = withCallButtons ? getBtnLabelWithCallButtons : getBtnLabel;

    const states = buttons.map(el => ({
        el,
        rawLabel: resolveRawLabel(el),
        state: inspectButtonState(el),
    }));

    const key = states.map(({ rawLabel, state }) =>
        `${rawLabel ?? ""}:${state.isChecked ?? ""}:${state.isPlateMuted ? 1 : 0}:${state.isRedGlow ? 1 : 0}:${state.isPluginButton ? 1 : 0}:${state.hasIconColorFix ? 1 : 0}:${state.lottieColor}`
    ).join("|");
    if (btnItemsCache && key === btnItemsCacheKey) {
        return sort(btnItemsCache);
    }

    const seen = new Set<string>();
    const out: BtnItem[] = [];
    for (const { el, rawLabel, state } of states) {
        if (!rawLabel) continue;
        const label = getCanonicalLabel(rawLabel);
        if (seen.has(label)) continue;
        seen.add(label);

        let iconHTML = "";
        if (state.lottie) {
            const clone = state.lottie.cloneNode(true) as HTMLElement;
            const innerSvg = clone.querySelector("svg");
            if (innerSvg) sanitizeClonedSvg(innerSvg, true);
            iconHTML = clone.outerHTML;
        } else {
            const svg = el.querySelector("svg");
            if (svg) {
                const clone = svg.cloneNode(true) as SVGElement;
                sanitizeClonedSvg(clone);
                iconHTML = clone.outerHTML;
            }
        }

        if (!iconHTML) {
            iconHTML = `<span style="font-size:11px;font-weight:bold;color:var(--text-muted);">${label.slice(0, 2).toUpperCase()}</span>`;
        }

        out.push({
            id: label,
            label,
            iconHTML,
            isPluginButton: state.isPluginButton,
            hasIconColorFix: state.hasIconColorFix,
            isPlateMuted: state.isPlateMuted,
            isRedGlow: state.isRedGlow,
            isChecked: state.isChecked,
        });
    }

    btnItemsCache = out;
    btnItemsCacheKey = key;
    return sort(out);
}
