/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings, migratePluginSettings, SettingsStore } from "@api/Settings";
import { addUserAreaButton, removeUserAreaButton, UserAreaButton, UserAreaRenderProps } from "@api/UserArea";
import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { AppsIcon, ScreenshareIcon, VideoIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { getTestcordIconColor, ICON_COLOR_FALLBACK } from "@testcordplugins/TestcordHelper/iconColors";
import { TestcordDevs } from "@utils/constants";
import { classNameToSelector } from "@utils/css";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import type { RenderModalProps } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { Modal, openModalLazy, React, Select, Slider } from "@webpack/common";

import {
    activityBannerPatches,
    applyColorAlpha,
    AUDIO_BUTTON_PAIRS,
    BtnItem,
    devBannerPatches,
    getAllButtons,
    getBtnItems as getDetectedBtnItems,
    getBtnLabelWithCallButtons,
    getCanonicalLabel,
    getDiscordIcon,
    getPanelLayoutPlainSettings,
    getUserAreaOrder,
    getVisibleGameOrRpc,
    initModuleManager,
    LocalActivityStore,
    makeDevBanner,
    markRenderedInEI,
    ModulesContainer,
    ModulesTab,
    musicControlsPatches,
    NATIVE_BUTTON_LABELS,
    PresenceStore,
    renderActivityIcon,
    renderActivityInfo,
    renderStreamingGame,
    RunningGameStore,
    S,
    saveRenderer,
    SelfPresenceStore,
    setUserAccountAreaEnabled,
    SoundboardIconFallback,
    stopModuleManager,
    subscribeModules,
    TOGGLE_LABELS,
} from "./modules";
import { SettingsGearIcon } from "./modules/icons";

migratePluginSettings("PanelLayout", "deraculpanellayout");
migratePluginSettings("PanelLayout", "deracul-panel-layout");

// PanelLayout was `required`, and isPluginEnabled short-circuits to true on that flag, so it
// ran for everyone without ever writing an `enabled` key. Now that it is an ordinary optional
// plugin, a missing key reads as off and would silently disable it for anyone who had it.
// Presence of its own settings is what distinguishes "was running" from "never used it", so
// only those get the state `required` used to imply. An explicit false is left alone, so
// turning it off later is never undone.
{
    const existing = SettingsStore.plain.plugins.PanelLayout;
    if (existing && existing.enabled === undefined) {
        SettingsStore.plain.plugins.PanelLayout = { ...existing, enabled: true };
        SettingsStore.markAsChanged();
    }
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export const settings = definePluginSettings({
    pluginsCollapsed: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Collapse/hide the plugin buttons panel row",
        disabled: () => !settings.store.userPanelLayout.startsWith("split_"),
        onChange: () => apply()
    },
    userPanelLayout: {
        type: OptionType.SELECT,
        description: "Layout for user panel buttons",
        options: [
            { label: "Default", value: "default", default: true },
            { label: "2-column grid", value: "grid2" },
            { label: "3-column grid", value: "grid3" },
            { label: "Vertical stack", value: "vertical" },
            { label: "Plugins Top (Row)", value: "split_row" },
            { label: "Plugins Top (2-col Grid)", value: "split_grid2" },
            { label: "Plugins Top (3-col Grid)", value: "split_grid3" },
            { label: "Plugins Top (4-col Grid)", value: "split_grid4" },
            { label: "All Buttons Top", value: "all_top" },
            { label: "Hidden", value: "hidden" },
        ],
        onChange: () => apply()
    },
    callControlsLayout: {
        type: OptionType.SELECT,
        description: "Layout for call control buttons",
        options: [
            { label: "Default", value: "default", default: true },
            { label: "2-column grid", value: "grid2" },
            { label: "Vertical stack", value: "vertical" },
            { label: "Hidden", value: "hidden" },
        ],
        onChange: () => apply()
    },
    iconSize: { type: OptionType.SLIDER, description: "Icon size (px)", default: 20, markers: makeRange(12, 28, 2), stickToMarkers: false, onChange: () => apply() },
    buttonContainerSize: { type: OptionType.SLIDER, description: "Button overall size (px)", default: 36, markers: makeRange(24, 48, 4), stickToMarkers: false, onChange: () => apply() },
    buttonGap: { type: OptionType.SLIDER, description: "Gap between buttons (px)", default: 6, markers: makeRange(0, 12, 2), stickToMarkers: true, onChange: () => apply() },
    panelOpacity: { type: OptionType.SLIDER, description: "Panel buttons opacity (0-100)", default: 100, markers: makeRange(10, 100, 10), stickToMarkers: false, onChange: () => apply() },
    buttonStyle: {
        type: OptionType.SELECT,
        description: "Visual style of panel buttons",
        options: [
            { label: "Default (no background)", value: "default", default: true },
            { label: "Rounded filled", value: "filled" },
            { label: "Outlined", value: "outlined" },
            { label: "Outlined (old)", value: "outlineold" },
            { label: "Pill", value: "pill" },
            { label: "Square filled", value: "square" },
        ],
        onChange: () => apply()
    },
    hoverEffect: {
        type: OptionType.SELECT,
        description: "Hover effect on panel buttons",
        options: [
            { label: "Default", value: "default", default: true },
            { label: "Scale up", value: "scale" },
            { label: "Glow", value: "glow" },
            { label: "Bright", value: "bright" },
            { label: "None", value: "none" },
        ],
        onChange: () => apply()
    },
    panelBackgroundColor: { type: OptionType.STRING, description: "Panel background color", default: "var(--background-gradient-highest, var(--background-base-low))", onChange: () => apply() },
    panelBackgroundOpacity: { type: OptionType.SLIDER, description: "Panel background color opacity", default: 100, markers: makeRange(0, 100, 10), stickToMarkers: false, onChange: () => apply() },
    glowColor: { type: OptionType.STRING, description: "Glow hover color", default: "#ffffff", onChange: () => apply() },
    forceNativeButtonColor: { type: OptionType.BOOLEAN, default: false, description: "Force the icon color on Discord's native buttons (Mute, Deafen, Settings) even when no custom icon color is set", onChange: () => apply() },
    lockButtonPosition: { type: OptionType.BOOLEAN, default: false, description: "Lock Button Position (prevents buttons dropping down on long status)", onChange: () => apply() },
    callCompact: { type: OptionType.BOOLEAN, default: false, description: "Compact mode for call control buttons", onChange: () => apply() },
    callButtonStylingCamera: { type: OptionType.BOOLEAN, default: false, description: "Style the camera button", onChange: () => apply() },
    callButtonStylingScreenShare: { type: OptionType.BOOLEAN, default: false, description: "Style the screen share button", onChange: () => apply() },
    callButtonStylingActivity: { type: OptionType.BOOLEAN, default: false, description: "Style the activity button", onChange: () => apply() },
    callButtonStylingSoundboard: { type: OptionType.BOOLEAN, default: false, description: "Style the soundboard button", onChange: () => apply() },
    hideDisconnect: { type: OptionType.BOOLEAN, default: false, description: "Hide the disconnect button", onChange: () => apply() },
    hideVoiceStatus: { type: OptionType.BOOLEAN, default: false, description: "Hide the 'Voice Connected' status text and channel name", onChange: () => apply() },
    hidePingIcon: { type: OptionType.BOOLEAN, default: false, description: "Hide the ping/connection quality icon", onChange: () => apply() },
    hideUserPanelButton: { type: OptionType.BOOLEAN, default: false, description: "Hide the user panel button from the user area", onChange: () => apply() },
    hideUserAccountArea: { type: OptionType.BOOLEAN, default: false, description: "Hide the user account & buttons area", onChange: () => { apply(); void setUserAccountAreaEnabled(settings.store, settings.store.hideUserAccountArea); } },
    hideLine: { type: OptionType.BOOLEAN, default: true, description: "Hide the line between user and buttons", onChange: () => apply() },
    fixProfileNameplate: { type: OptionType.BOOLEAN, default: false, description: "Fixes the rounding of the profile nameplate", onChange: () => apply() },
    showUserAndStatus: { type: OptionType.BOOLEAN, default: false, description: "Show the user and the status at the same time", onChange: () => apply() },
    showDrawerLabel: { type: OptionType.BOOLEAN, default: false, description: "Show a 'P' label next to the plugin drawer toggle so it's clear what the arrow opens", onChange: () => apply() },
    drawerLabelText: { type: OptionType.STRING, default: "P", description: "Custom symbol or letter shown next to the plugin drawer toggle (any character, emoji or short text)", onChange: () => apply() },
    drawerImageShown: { type: OptionType.STRING, default: "", hidden: true, description: "Uploaded image used as the plugin drawer toggle icon while the plugin panel is shown", onChange: () => apply() },
    drawerImageHidden: { type: OptionType.STRING, default: "", hidden: true, description: "Uploaded image used as the plugin drawer toggle icon while the plugin panel is hidden", onChange: () => apply() },
});

// ─── Selectors & Constants ────────────────────────────────────────────────────

const ScreenOffIcon = getDiscordIcon(["ScreenArrowIcon"], ScreenshareIcon);
const ScreenIcon = getDiscordIcon(["ScreenXIcon"], ScreenshareIcon);
const SoundboardIcon = getDiscordIcon(["SoundboardIcon"], SoundboardIconFallback);
const CameraOffIcon = getDiscordIcon(["VideoSlashIcon"], VideoIcon);
const ActivityIcon = getDiscordIcon(["AppsIcon", "ActivitiesIcon"], AppsIcon);
const CameraIcon = getDiscordIcon(["VideoIcon"], VideoIcon);
const DeafenOffIcon = getDiscordIcon(["HeadphonesIcon"]);
const DeafenIcon = getDiscordIcon(["HeadphonesSlashIcon"]);
const MuteOffIcon = getDiscordIcon(["MicrophoneIcon"]);
const MuteIcon = getDiscordIcon(["MicrophoneSlashIcon"]);
const CollapseOffIcon = getDiscordIcon(["ChevronSmallUpIcon"]);
const CollapseIcon = getDiscordIcon(["ChevronSmallDownIcon"]);
const SettingsIcon = getDiscordIcon(["SettingsIcon"], SettingsGearIcon);

interface ButtonConfig {
    label: string;
    hidden?: boolean;
    keybind?: string | null;
    order?: number;
    color: string;
    opacity: number;
    radius: number;
    colorOff: string;
    opacityOff: number;
    radiusOff: number;
    colorfulActiveButton: boolean;
    colorfulInActiveButton: boolean;
    linkedTo?: string[];
}

const BUTTON_CONFIG_KEY = "panel-layout-configs";
const OLD_BUTTON_CONFIG_KEY = "deracul-panel-layout-configs";
let buttonConfigs: Record<string, ButtonConfig> = {};
let configsLoaded = false;
let unsubscribeModules: (() => void) | null = null;

try {
    const initialPlPlain = getPanelLayoutPlainSettings();
    if (initialPlPlain?.buttonConfigs && typeof initialPlPlain.buttonConfigs === "object") {
        buttonConfigs = { ...initialPlPlain.buttonConfigs };
        configsLoaded = true;
    }
} catch { }

let anyLinksConfigured = false;

function rebuildLinkIndex() {
    anyLinksConfigured = Object.values(buttonConfigs).some(cfg => (cfg.linkedTo?.length ?? 0) > 0);
}

rebuildLinkIndex();

async function loadConfigs() {
    try {
        const plPlain = getPanelLayoutPlainSettings();
        const diskConfigs = plPlain?.buttonConfigs;
        const dsConfigs = (await DataStore.get<Record<string, ButtonConfig>>(BUTTON_CONFIG_KEY)) ??
            (await DataStore.get<Record<string, ButtonConfig>>(OLD_BUTTON_CONFIG_KEY));
        // Prefer disk (plain) over DataStore — plain is source of truth, DataStore is cache.
        // Previously it was disk then ds overwriting, which let stale DataStore wipe new plain.
        const merged = { ...(dsConfigs ?? {}), ...(diskConfigs ?? {}) };
        if (Object.keys(merged).length > 0) buttonConfigs = merged;
    } catch {
        const fallback = (await DataStore.get<Record<string, ButtonConfig>>(BUTTON_CONFIG_KEY)) ??
            (await DataStore.get<Record<string, ButtonConfig>>(OLD_BUTTON_CONFIG_KEY)) ?? {};
        if (Object.keys(fallback).length > 0) buttonConfigs = fallback;
    }

    const drawerLabel = "Toggle Plugin Panel";
    let migrated = false;
    for (const alias of TOGGLE_LABELS[drawerLabel]) {
        const cfg = buttonConfigs[alias];
        if (!cfg) continue;
        buttonConfigs[drawerLabel] ??= { ...cfg, label: drawerLabel };
        delete buttonConfigs[alias];
        migrated = true;
    }

    configsLoaded = true;
    if (migrated) saveConfigs();
    else rebuildLinkIndex();
}

function saveConfigs() {
    try {
        const plPlain = getPanelLayoutPlainSettings();
        // Always persist current in-memory configs to plain — plain is source of truth.
        // Don't skip when empty: user may have cleared all, that should be saved as {}.
        plPlain.buttonConfigs = { ...buttonConfigs };
        SettingsStore.markAsChanged();
    } catch { }

    DataStore.set(BUTTON_CONFIG_KEY, { ...buttonConfigs });
    rebuildLinkIndex();
}

function getBtnCfg(id: string): ButtonConfig {
    return buttonConfigs[id] ?? { label: id };
}

function getBtnCfgByCanonical(canonical: string): ButtonConfig | undefined {
    const direct = buttonConfigs[canonical];
    if (direct) return direct;
    return Object.values(buttonConfigs).find(cfg => cfg.label && getCanonicalLabel(cfg.label) === canonical);
}

function setBtnCfg(id: string, patch: Partial<ButtonConfig>) {
    buttonConfigs[id] = { ...getBtnCfg(id), label: id, ...patch };
    saveConfigs();
}

function cssVal(val: string): string {
    return JSON.stringify(val);
}

// Attribute-indexed CSS selectors stamped onto live panel elements by updateDomAttributes().
// Replaces ~540 [class*=] substring wildcards in deracul-panel-layout / deracul-panel-custom
// while keeping S's [class*=] selectors for one-time DOM discovery.
// Uses custom data-* attributes instead of classes so React className reconciliation
// (e.g. toggling disablePointersWhileSorting on <section> while reordering servers)
// never strips the markers without needing to observe class mutations.
const CS = {
    panels: "section[data-vc-pl-panels]",
    panelContainer: "section[data-vc-pl-panels] > [data-vc-pl-panel-container]",
    panelButtons: "section[data-vc-pl-panels] > [data-vc-pl-panel-container] > [data-vc-pl-panel-buttons]",
    panelButton: "[data-vc-pl-btn]",
    audioParent: "[data-vc-pl-audio-parent]",
    chevron: "[data-vc-pl-chevron]",
    callControls: "[data-vc-pl-call-controls]",
    callButton: "[data-vc-pl-btn]",
    accountWrapper: "[data-vc-pl-account-wrapper]",
} as const;

const STAMPED_ATTRS = [
    "data-vc-pl-panels",
    "data-vc-pl-panel-container",
    "data-vc-pl-panel-buttons",
    "data-vc-pl-call-controls",
    "data-vc-pl-audio-parent",
    "data-vc-pl-chevron",
    "data-vc-pl-btn",
    "data-vc-pl-account-wrapper",
] as const;

function getBtnSelector(canonical: string): string {
    const label = cssVal(canonical);
    const selectors = [
        `html body ${CS.panelButtons} [data-deracul-label=${label}]`,
        `html body ${CS.panels} ${CS.callControls} [data-deracul-label=${label}]`,
        `html body ${CS.panels} [data-deracul-label=${label}]`,
        `html body ${CS.panelButtons} [aria-label=${label}]`,
        `html body ${CS.panels} ${CS.callControls} [aria-label=${label}]`,
    ];
    const aliases = TOGGLE_LABELS[canonical];
    if (aliases) {
        for (const alias of aliases) {
            if (alias === canonical) continue;
            const aliasVal = cssVal(alias);
            selectors.push(
                `html body ${CS.panelButtons} [aria-label=${aliasVal}]`,
                `html body ${CS.panels} ${CS.callControls} [aria-label=${aliasVal}]`,
            );
        }
    }
    return selectors.join(", ");
}

// ─── Global Keybind Logic ─────────────────────────────────────────────────────

function formatKeybind(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Meta");
    const { key } = e;
    if (!["Control", "Alt", "Shift", "Meta"].includes(key)) {
        parts.push(key.length === 1 ? key.toUpperCase() : key);
    }
    return parts.join("+");
}

function onGlobalKeydown(e: KeyboardEvent) {
    if (!configsLoaded) return;
    const combo = formatKeybind(e);
    for (const cfg of Object.values(buttonConfigs)) {
        if (cfg.keybind && cfg.keybind === combo) {
            const el = document.querySelector(getBtnSelector(cfg.label)) as HTMLElement | null;
            const clickable = (el?.querySelector("button") ?? el) as HTMLElement | null;
            if (clickable) {
                e.preventDefault();
                e.stopPropagation();
                const wasActive = isBtnActive(cfg.label);
                clickable.click();
                syncLinkedPartners(cfg.label, wasActive);
            }
        }
    }
}

function isBtnActive(label: string): boolean | null {
    const el = document.querySelector(getBtnSelector(label)) as HTMLElement | null;
    if (!el) return null;
    const scope = (el.querySelector("button") ?? el) as HTMLElement;

    const ariaChecked = scope.getAttribute("aria-checked") ?? el.getAttribute("aria-checked");
    if (ariaChecked === "true") return true;
    if (ariaChecked === "false") return false;

    const ariaPressed = scope.getAttribute("aria-pressed") ?? el.getAttribute("aria-pressed");
    if (ariaPressed === "true") return true;
    if (ariaPressed === "false") return false;

    if (el.matches("[class*=\"plateMuted_\"]") || scope.matches("[class*=\"plateMuted_\"]")) return true;

    return null;
}

function syncLinkedPartners(label: string, wasActive: boolean | null) {
    const partners = buttonConfigs[label]?.linkedTo;
    if (!partners?.length) return;

    const newActive = wasActive === null ? null : !wasActive;

    for (const other of partners) {
        if (other === label) continue;

        if (newActive !== null) {
            const partnerActive = isBtnActive(other);
            if (partnerActive === newActive) continue;
        }

        const el = document.querySelector(getBtnSelector(other)) as HTMLElement | null;
        const clickable = (el?.querySelector("button") ?? el) as HTMLElement | null;
        clickable?.click();
    }
}

function onGlobalClick(e: MouseEvent) {
    if (!configsLoaded || !e.isTrusted || !anyLinksConfigured) return;

    const target = e.target as HTMLElement | null;
    if (!target) return;

    const btnEl = target.closest<HTMLElement>("[data-deracul-label]");
    if (!btnEl) return;

    const label = btnEl.getAttribute("data-deracul-label");
    if (!label) return;

    const cfg = buttonConfigs[label];
    if (!cfg?.linkedTo?.length) return;

    const wasActive = isBtnActive(label);
    syncLinkedPartners(label, wasActive);
}

function isLinked(labelA: string, labelB: string): boolean {
    return getBtnCfg(labelA).linkedTo?.includes(labelB) ?? false;
}

function toggleGroupLink(labelA: string, labelB: string, linked: boolean) {
    const listA = new Set(getBtnCfg(labelA).linkedTo ?? []);
    const listB = new Set(getBtnCfg(labelB).linkedTo ?? []);

    if (linked) {
        listA.add(labelB);
        listB.add(labelA);
    } else {
        listA.delete(labelB);
        listB.delete(labelA);
    }

    setBtnCfg(labelA, { linkedTo: Array.from(listA) });
    setBtnCfg(labelB, { linkedTo: Array.from(listB) });
}

function getButtonLabel(button: HTMLElement): string | null {
    const customLabel = button.getAttribute("data-deracul-label");
    if (customLabel) return customLabel;

    const aria = button.getAttribute("aria-label")?.toLowerCase() || "";
    if (aria.includes("mute")) return "Mute";
    if (aria.includes("deafen")) return "Deafen";
    if (aria.includes("user settings")) return "User Settings";

    return null;
}

// ─── DOM Attribute Injection ──────────────────────────────────────────────────

let observer: MutationObserver | null = null;
let reconnectTimer: ReturnType<typeof setInterval> | null = null;
let observedPanelsRoot: HTMLElement | null = null;
let updateQueued = false;
let updateFrame = 0;
const SCOPED_PANEL_BUTTONS_SELECTOR = ":scope > [class*=\"container_\"] > [class*=\"buttons_\"]";

const patchedAudioParents = new Set<HTMLElement>();

function getAudioParentAnchor(parent: HTMLElement): HTMLElement | null {
    const chevron = parent.querySelector<HTMLElement>(S.chevron);
    if (chevron) {
        const rect = Element.prototype.getBoundingClientRect.call(chevron);
        if (rect.width > 0 || rect.height > 0) return chevron;
    }

    for (const btn of Array.from(parent.querySelectorAll<HTMLElement>("button"))) {
        const rect = Element.prototype.getBoundingClientRect.call(btn);
        if (rect.width > 0 || rect.height > 0) return btn;
    }

    return null;
}

function patchAudioParentRect(el: HTMLElement) {
    if (patchedAudioParents.has(el)) return;
    patchedAudioParents.add(el);

    el.getBoundingClientRect = function (this: HTMLElement): DOMRect {
        const rect = Element.prototype.getBoundingClientRect.call(this);
        if (rect.width > 0 || rect.height > 0) return rect;
        if (getComputedStyle(this).display === "contents") {
            const anchor = getAudioParentAnchor(this);
            if (anchor) return Element.prototype.getBoundingClientRect.call(anchor);
        }
        return rect;
    };

    el.getClientRects = function (this: HTMLElement): DOMRectList {
        const rects = Element.prototype.getClientRects.call(this);
        if (rects.length > 0) return rects;
        if (getComputedStyle(this).display === "contents") {
            const anchor = getAudioParentAnchor(this);
            if (anchor) return Element.prototype.getClientRects.call(anchor);
        }
        return rects;
    };
}

function patchAudioParentRects(panelButtonsEl?: Element | null) {
    for (const el of patchedAudioParents) {
        if (!el.isConnected) {
            delete (el as Partial<HTMLElement>).getBoundingClientRect;
            delete (el as Partial<HTMLElement>).getClientRects;
            patchedAudioParents.delete(el);
        }
    }

    const panelButtons = panelButtonsEl !== undefined ? panelButtonsEl : document.querySelector(S.panelButtons);
    if (!panelButtons) return;

    for (const el of Array.from(panelButtons.querySelectorAll<HTMLElement>(`:scope > ${S.audioParent}`))) {
        patchAudioParentRect(el);
    }
}

function unpatchAudioParentRects() {
    for (const el of patchedAudioParents) {
        delete (el as Partial<HTMLElement>).getBoundingClientRect;
        delete (el as Partial<HTMLElement>).getClientRects;
    }
    patchedAudioParents.clear();
}

function clearStampedAttributes() {
    for (const attr of STAMPED_ATTRS) {
        document.querySelectorAll(`[${attr}]`).forEach(el => el.removeAttribute(attr));
    }
}

function stampAttr(el: HTMLElement, attr: string) {
    if (!el.hasAttribute(attr)) el.setAttribute(attr, "");
}

function updateDomAttributes() {
    const root = observedPanelsRoot?.isConnected
        ? observedPanelsRoot
        : document.querySelector<HTMLElement>(S.panelsContainer);
    if (root) stampAttr(root, "data-vc-pl-panels");

    const panelButtonsEl = root
        ? root.querySelector<HTMLElement>(SCOPED_PANEL_BUTTONS_SELECTOR)
        : document.querySelector<HTMLElement>(S.panelButtons);
    if (panelButtonsEl) {
        stampAttr(panelButtonsEl, "data-vc-pl-panel-buttons");
        const panelContainerEl = panelButtonsEl.parentElement;
        if (panelContainerEl) stampAttr(panelContainerEl, "data-vc-pl-panel-container");
        for (const btn of Array.from(panelButtonsEl.querySelectorAll<HTMLElement>(S.panelButton))) {
            stampAttr(btn, "data-vc-pl-btn");
        }
        for (const chev of Array.from(panelButtonsEl.querySelectorAll<HTMLElement>(S.chevron))) {
            stampAttr(chev, "data-vc-pl-chevron");
        }
    }

    const accountWrapperEl = root
        ? root.querySelector<HTMLElement>(S.accountWrapper)
        : document.querySelector<HTMLElement>(S.accountWrapper);
    if (accountWrapperEl) stampAttr(accountWrapperEl, "data-vc-pl-account-wrapper");

    const callControlsEl = root
        ? root.querySelector<HTMLElement>(S.callControls)
        : document.querySelector<HTMLElement>(S.callControls);
    if (callControlsEl) {
        stampAttr(callControlsEl, "data-vc-pl-call-controls");
        for (const btn of Array.from(callControlsEl.querySelectorAll<HTMLElement>(S.callButton))) {
            stampAttr(btn, "data-vc-pl-btn");
        }
    }

    const btns = getAllButtons(true, root);
    for (const el of btns) {
        const rawLabel = getBtnLabelWithCallButtons(el);
        if (!rawLabel) continue;
        const canonical = getCanonicalLabel(rawLabel);
        if (el.getAttribute("data-deracul-label") !== canonical) {
            el.setAttribute("data-deracul-label", canonical);
        }
    }

    if (panelButtonsEl) {
        for (const parent of Array.from(panelButtonsEl.querySelectorAll<HTMLElement>(`:scope > ${S.audioParent}`))) {
            stampAttr(parent, "data-vc-pl-audio-parent");
            const owner = AUDIO_BUTTON_PAIRS.find(([primary, options]) =>
                parent.querySelector(`[data-deracul-label=${cssVal(primary)}], [data-deracul-label=${cssVal(options)}]`)
            );
            const value = owner ? owner[0] : null;
            if (value === null) {
                if (parent.hasAttribute("data-deracul-pair")) parent.removeAttribute("data-deracul-pair");
            } else if (parent.getAttribute("data-deracul-pair") !== value) {
                parent.setAttribute("data-deracul-pair", value);
            }
        }
    }

    patchAudioParentRects(panelButtonsEl);
}

function scheduleDomUpdate() {
    if (updateQueued) return;
    updateQueued = true;
    updateFrame = requestAnimationFrame(() => {
        updateQueued = false;
        updateFrame = 0;
        updateDomAttributes();
    });
}

function attachPanelsObserver(): boolean {
    if (observedPanelsRoot?.isConnected && observer) return true;
    const root = document.querySelector<HTMLElement>(S.panelsContainer);
    if (!root) return false;

    observer?.disconnect();
    observedPanelsRoot = root;
    observer = new MutationObserver(scheduleDomUpdate);
    observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-label", "aria-describedby"],
    });
    updateDomAttributes();
    return true;
}

function startObserver() {
    if (observer || reconnectTimer) return;
    attachPanelsObserver();
    // Low-frequency liveness check: O(1) when panels root is still connected,
    // only re-queries the DOM if the user panel hasn't mounted yet or remounted.
    reconnectTimer = setInterval(() => {
        if (observedPanelsRoot?.isConnected && observer) return;
        attachPanelsObserver();
    }, 3000);
}

function stopObserver() {
    if (observer) {
        observer.disconnect();
        observer = null;
    }
    if (reconnectTimer) {
        clearInterval(reconnectTimer);
        reconnectTimer = null;
    }
    observedPanelsRoot = null;
    if (updateFrame) {
        cancelAnimationFrame(updateFrame);
        updateFrame = 0;
    }
    updateQueued = false;
}

// ─── CSS Builders ─────────────────────────────────────────────────────────────

const STYLE_ID = "deracul-panel-layout";
const CUSTOM_STYLE_ID = "deracul-panel-custom";
const VoicePanelClasses = findCssClassesLazy("wrapper", "container", "actionButtons");
const PanelSubtextClasses = findCssClassesLazy("panelSubtextContainer");
const HoverRollClasses = findCssClassesLazy("hoverRoll", "hovered", "default");

function gridCSS(selector: string, cols: number, gap: number) {
    return `
        ${selector} {
            display: grid !important;
            grid-template-columns: repeat(${cols}, auto) !important;
            grid-auto-rows: auto !important;
            gap: ${gap}px !important;
            height: auto !important;
            width: auto !important;
            align-items: center !important;
            justify-content: start !important;
            flex-shrink: 0 !important;
        }
        ${selector} ${CS.audioParent} {
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            grid-column: span 1 !important;
        }
    `;
}

function verticalCSS(selector: string, gap: number, audioParent: string, button: string) {
    return `
        ${selector} {
            display: flex !important;
            flex-direction: column !important;
            align-items: stretch !important;
            gap: ${gap}px !important;
            height: auto !important;
            flex-shrink: 0 !important;
            overflow: visible !important;
        }
        ${selector} ${audioParent} {
            display: flex !important;
            flex-direction: row !important;
            width: 100% !important;
            flex-shrink: 0 !important;
        }
        ${selector} ${audioParent} ${button} {
            flex: 1 !important;
            justify-content: center !important;
            min-width: 0 !important;
        }
    `;
}

function buildCSS(): string {
    const st = settings.store;
    const { callButtonStylingCamera, callButtonStylingScreenShare, callButtonStylingActivity, callButtonStylingSoundboard } = st;
    const gap = st.buttonGap ?? 4;
    const isCollapsed = Boolean(st.pluginsCollapsed);
    const lines: string[] = [];

    const callBtnSel = (label: string, suffix = "") =>
        `, ${CS.callControls} ${CS.callButton}[data-deracul-label="${label}"]${suffix}, ${CS.callControls} [data-deracul-label="${label}"] ${CS.callButton}[type="button"]${suffix}`;
    const baseBtnHover = `${CS.panelButtons} ${CS.panelButton}:hover, ${S.previewButtonContainer} ${S.previewButton}:not(absolutelyNothing${!callButtonStylingCamera ? ", [data-deracul-label=\"Camera\"]" : ""}${!callButtonStylingScreenShare ? ", [data-deracul-label=\"Screen Share\"]" : ""}${!callButtonStylingActivity ? ", [data-deracul-label=\"Activity\"]" : ""}${!callButtonStylingSoundboard ? ", [data-deracul-label=\"Soundboard\"]" : ""}):hover${callButtonStylingCamera === true ? callBtnSel("Camera", ":hover") : ""}${callButtonStylingScreenShare === true ? callBtnSel("Screen Share", ":hover") : ""}${callButtonStylingActivity === true ? callBtnSel("Activity", ":hover") : ""}${callButtonStylingSoundboard === true ? callBtnSel("Soundboard", ":hover") : ""}`;
    const baseBtn = `${CS.panelButtons} ${CS.panelButton}, ${S.previewButtonContainer} ${S.previewButton}:not(absolutelyNothing${!callButtonStylingCamera ? ", [data-deracul-label=\"Camera\"]" : ""}${!callButtonStylingScreenShare ? ", [data-deracul-label=\"Screen Share\"]" : ""}${!callButtonStylingActivity ? ", [data-deracul-label=\"Activity\"]" : ""}${!callButtonStylingSoundboard ? ", [data-deracul-label=\"Soundboard\"]" : ""})${callButtonStylingCamera === true ? callBtnSel("Camera") : ""}${callButtonStylingScreenShare === true ? callBtnSel("Screen Share") : ""}${callButtonStylingActivity === true ? callBtnSel("Activity") : ""}${callButtonStylingSoundboard === true ? callBtnSel("Soundboard") : ""}`;

    lines.push(`
        .SubModalButton {
            position: relative;
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 16px;
            padding: 9px 14px;
            border: 1px solid var(--border-subtle);
            border-radius: 8px;
            background: var(--background-base-lower-alt);
            cursor: pointer;
            overflow: hidden;
            transition: background-color .12s ease, border-color .12s ease, transform .12s ease;
        }

        .SubModalButton:hover {
            background: var(--background-base-low);
            border-color: var(--border-subtle);
            transform: translateY(-1px);
        }

        .SubModalButton:active {
            transform: translateY(0) scale(.99);
        }

        .vc-pl-custom-btn-wrapper {
            position: relative;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 48px;
            height: 48px;
            border-radius: 8px;
            cursor: pointer;
            user-select: none;
            flex-shrink: 0;
            transition: transform 0.16s ease;
            box-shadow: none !important;
            filter: none !important;
        }

        .vc-pl-custom-btn-wrapper:hover {
            transform: translateY(-2px);
            box-shadow: none !important;
            filter: none !important;
        }

        .vc-pl-custom-btn-wrapper:active {
            transform: translateY(0) scale(0.96);
            box-shadow: none !important;
            filter: none !important;
        }

        .vc-pl-custom-btn-preview {
            width: 100%;
            height: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: inherit;
            background: var(--background-modifier-hover, rgba(255, 255, 255, 0.08));
            border: 1px solid rgba(255, 255, 255, 0.08);
            transition: opacity 0.2s ease, filter 0.2s ease;
        }

        .vc-pl-custom-btn-wrapper:hover .vc-pl-custom-btn-preview {
            opacity: 0.75;
            filter: blur(3px);
        }

        .vc-pl-custom-btn-settings {
            position: absolute;
            inset: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: inherit;
            background: rgba(0, 0, 0, 0.45);
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            border: 1px solid rgba(255, 255, 255, 0.14);
            opacity: 0;
            visibility: hidden;
            pointer-events: none;
            transition: opacity 0.2s cubic-bezier(0.4, 0, 0.2, 1), visibility 0.2s;
            color: #ffffff;
        }

        .vc-pl-custom-btn-wrapper:hover .vc-pl-custom-btn-settings {
            opacity: 1;
            visibility: visible;
            pointer-events: auto;
        }

        .vc-pl-custom-btn-settings-icon {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 22px;
            height: 22px;
            color: #ffffff;
            transition: transform 0.2s ease;
        }

        .vc-pl-custom-btn-settings:hover .vc-pl-custom-btn-settings-icon {
            transform: rotate(30deg) scale(1.1);
        }

        .vc-pl-custom-btn-settings svg,
        .vc-pl-custom-btn-settings svg path {
            fill: #ffffff !important;
            color: #ffffff !important;
        }

        .vc-pl-btn-custom-modal {
            max-width: min(94vw, 1100px) !important;
            margin: 0 auto !important;
            overflow-x: hidden !important;
        }

        .vc-pl-custom-btn-row {
            scrollbar-width: thin;
            scrollbar-color: rgba(255, 255, 255, 0.15) transparent;
        }

        .vc-pl-custom-btn-row::-webkit-scrollbar {
            height: 4px !important;
        }

        .vc-pl-custom-btn-row::-webkit-scrollbar-track {
            background: transparent !important;
        }

        .vc-pl-custom-btn-row::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.15) !important;
            border-radius: 4px !important;
        }

        .vc-pl-custom-btn-row::-webkit-scrollbar-button {
            display: none !important;
            width: 0 !important;
            height: 0 !important;
        }

        .vc-pl-custom-btn-row > div {
            flex-shrink: 0;
            display: inline-flex;
        }
    `);
    lines.push(`
        .deracul-scrollbar::-webkit-scrollbar,
        .panellayout-scrollbar::-webkit-scrollbar { width: 8px !important; height: 8px !important; }
        .deracul-scrollbar::-webkit-scrollbar-track,
        .panellayout-scrollbar::-webkit-scrollbar-track { background: var(--scrollbar-thin-track, transparent) !important; border-radius: 4px !important; }
        .deracul-scrollbar::-webkit-scrollbar-thumb,
        .panellayout-scrollbar::-webkit-scrollbar-thumb { background: var(--scrollbar-thin-thumb, var(--background-tertiary, var(--background-surface-highest))) !important; border-radius: 4px !important; }
        .deracul-scrollbar,
        .panellayout-scrollbar { scrollbar-width: thin; scrollbar-color: var(--scrollbar-thin-thumb, var(--background-tertiary, var(--background-surface-highest))) transparent; }
    `);

    lines.push(`${CS.panelContainer} { height: auto !important; min-height: unset !important; }`);

    lines.push(`
        .deracul-btn-preview svg, .deracul-btn-preview [class*="lottieIcon"] {
            color: var(--interactive-normal, var(--interactive-text-default)) !important; fill: currentColor !important;
        }
    `);

    const iconColor = getTestcordIconColor("userAreaButtonIconColor");

    lines.push(`
        ${(iconColor || st.forceNativeButtonColor) ? (() => {
            const iconColorVal = getTestcordIconColor("userAreaButtonIconColor");
            const color = iconColorVal ?? ICON_COLOR_FALLBACK;

            return `
                .icon-color-fix svg, .icon-color-fix svg * {
                    color: ${color} !important;
                }

                /* Added .whiteMaskRect to the :not() exclusions below */
                .icon-color-fix svg [fill]:not([fill=none], [fill=currentColor], .whiteMaskRect, .audioIcon) {
                    fill: ${color} !important;
                }

                .icon-color-fix svg [stroke]:not([stroke=none],[stroke=currentColor],.blackLine) {
                    stroke: ${color} !important;
                }
            `;
        })() : ""}

        .panel__5dec7 {
            border-radius: 0;
        }

        .call-button-style:not(.background-color-green) {
            border: 1px solid var(--border-muted) !important;
            background: var(--control-secondary-background-default) !important;
            color: var(--control-secondary-text-default) !important;
        }

        .call-button-style:not(.background-color-green):hover {
            background: var(--control-secondary-background-hover) !important;
        }

        .background-color-green {
            background-color: var(--opacity-green-12) !important;
        }

        .background-color-green:hover {
            background-color: var(--opacity-green-24) !important;
        }

        .icon-color-green * {
            fill: var(--green-new-30) !important;
        }
    `);

    switch (st.userPanelLayout) {
        case "grid2": lines.push(gridCSS(CS.panelButtons, 2, gap)); break;
        case "grid3": lines.push(gridCSS(CS.panelButtons, 3, gap)); break;
        case "vertical":
            lines.push(verticalCSS(CS.panelButtons, gap, CS.audioParent, CS.panelButton));
            lines.push(`${CS.panelContainer} { flex-wrap: wrap !important; align-items: flex-start !important; padding-bottom: 6px !important; }`);
            break;
        case "split_row":
        case "split_grid2":
        case "split_grid3":
        case "split_grid4": {
            let flexSize = "1 1 auto";
            if (st.userPanelLayout === "split_grid2") flexSize = `0 0 calc(50% - (${gap}px / 2))`;
            if (st.userPanelLayout === "split_grid3") flexSize = `0 0 calc(33.333% - (${gap}px * 2 / 3))`;
            if (st.userPanelLayout === "split_grid4") flexSize = `0 0 calc(25% - (${gap}px * 3 / 4))`;

            lines.push(`
                ${CS.panelContainer} {
                    display: flex !important; flex-wrap: wrap !important; gap: ${gap}px !important;
                    height: auto !important; padding: 8px !important; align-items: center !important;
                }
                ${CS.panelContainer}::before {
                    content: "" !important; order: 20000 !important; width: 100% !important;
                    height: 1px !important; background: var(--background-modifier-accent, var(--border-muted)) !important; margin: 2px 0 !important;
                }
                ${CS.accountWrapper} {
                    order: 30000 !important; flex: 1 1 auto !important; min-width: 0 !important; margin-right: auto !important;
                }
                ${CS.panelButtons} { display: contents !important; }
                ${CS.panelButtons} > :where(*:not(${CS.audioParent}):not([data-deracul-label="User Settings"]):not([data-deracul-label="Mute"]):not([data-deracul-label="Deafen"]):not(.vc-panel-collapse-button)) {
                    order: 10000; justify-content: center !important; align-items: center !important; flex: ${flexSize} !important;
                }
                ${CS.panelButtons} > :where(*:not(${CS.audioParent}):not([data-deracul-label="User Settings"]):not([data-deracul-label="Mute"]):not([data-deracul-label="Deafen"]):not(.vc-panel-collapse-button)) > button {
                    width: 100% !important; display: flex !important; justify-content: center !important; align-items: center !important;
                }
                ${CS.panelButtons} > ${CS.audioParent},
                ${CS.panelButtons} > [data-deracul-label="User Settings"],
                ${CS.panelButtons} > [data-deracul-label="Mute"],
                ${CS.panelButtons} > [data-deracul-label="Deafen"] {
                    order: 40000; margin: 0 !important;
                }
                ${CS.panelButtons} > .vc-panel-collapse-button {
                    order: 35000 !important; margin: 0 !important;
                }
            `);

            if (isCollapsed) {
                lines.push(`
                    ${CS.panelContainer}::before { display: none !important; }
                    ${CS.panelButtons} > *:not(${CS.audioParent}):not([data-deracul-label="User Settings"]):not([data-deracul-label="Mute"]):not([data-deracul-label="Deafen"]):not(.vc-panel-collapse-button) {
                        display: none !important;
                    }
                `);
            }

            if (settings.store.hideLine) {
                lines.push(`
                    ${CS.panelContainer}::before {
                        opacity: 0
                    }
                `);
            }
            break;
        }
        case "all_top":
            lines.push(`
                ${CS.panelContainer} { display: flex !important; flex-wrap: wrap !important; gap: ${gap}px !important; height: auto !important; padding: 8px !important; }
                ${CS.panelContainer}::before { content: "" !important; flex-basis: 100% !important; order: 2 !important; height: 0 !important; margin: 0 !important; }
                ${CS.accountWrapper} { order: 3 !important; flex: 1 1 auto !important; min-width: 0 !important; margin-right: auto !important; }
                ${CS.panelButtons} { display: flex !important; flex-wrap: wrap !important; order: 1 !important; gap: ${gap}px !important; width: 100% !important; }
            `);
            break;
        case "hidden": lines.push(`${CS.panelButtons} { display: none !important; }`); break;
        default:
            if (gap !== 4) lines.push(`${CS.panelButtons} { gap: ${gap}px !important; }`);
            break;
    }

    switch (st.callControlsLayout) {
        case "grid2": lines.push(gridCSS(CS.callControls, 2, gap)); break;
        case "vertical":
            lines.push(`
                ${CS.callControls} { display: flex !important; flex-direction: column !important; gap: ${gap}px !important; height: auto !important; align-items: stretch !important; }
                ${S.callContainer} { height: auto !important; align-items: flex-start !important; flex-wrap: wrap !important; }
            `);
            break;
        case "hidden": lines.push(`${CS.callControls} { display: none !important; }`); break;
        default:
            if (gap !== 4) lines.push(`${CS.callControls} { gap: ${gap}px !important; }`);
            break;
    }

    if (st.iconSize !== 20) {
        lines.push(`${CS.panelButtons} ${CS.panelButton} svg, ${CS.panelButtons} ${CS.panelButton} [class*="lottieIcon_"] { width: ${st.iconSize}px !important; height: ${st.iconSize}px !important; }`);
    }
    if (st.buttonContainerSize !== 32) {
        lines.push(`
            ${CS.panelButtons} ${CS.panelButton} {
                width: ${st.buttonContainerSize}px !important; height: ${st.buttonContainerSize}px !important;
                min-width: unset !important; min-height: unset !important; padding: 0 !important;
                display: flex !important; align-items: center !important; justify-content: center !important;
            }
            ${CS.panelButtons} ${CS.panelButton} [class*="contents_"] { display: flex !important; align-items: center !important; justify-content: center !important; }
        `);
    }

    lines.push(`${baseBtn} { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }`);
    switch (st.buttonStyle) {
        case "filled":
            lines.push(`${baseBtn} { background: var(--background-modifier-hover, var(--background-mod-normal)) !important; border: none !important; border-radius: 8px !important; }
                        ${baseBtnHover} { background: var(--background-modifier-active, var(--background-mod-strong)) !important; }`);
            break;
        case "outlined":
            lines.push(`${baseBtn} { border: 1.5px solid var(--background-modifier-accent, var(--border-muted)) !important; border-radius: 8px !important; }`);
            break;
        case "outlineold":
            lines.push(`${baseBtn} { border: 1.5px solid var(--background-modifier-accent) !important; border-radius: 8px !important; }`);
            break;
        case "pill":
            lines.push(`${baseBtn} { background: var(--background-modifier-hover, var(--background-mod-normal)) !important; border: none !important; border-radius: 20px !important; }`);
            break;
        case "square":
            lines.push(`${baseBtn} { background: var(--background-modifier-hover, var(--background-mod-normal)) !important; border: none !important; border-radius: 2px !important; }
                        ${baseBtnHover} { background: var(--background-modifier-active, var(--background-mod-strong)) !important; }`);
            break;
        default:
            lines.push(`${baseBtn} { background: transparent !important; border: none !important; }
                        ${baseBtnHover} { background: transparent !important; }`);
            break;
    }

    // Opacity
    if (st.panelOpacity !== 100) {
        lines.push(`${CS.panelButtons} { opacity: ${st.panelOpacity / 100} !important; transition: opacity 0.2s !important; }`);
        lines.push(`${CS.panelButtons}:hover { opacity: 1 !important; }`);
    }

    if (st.panelBackgroundColor) {
        const bgColor = applyColorAlpha(st.panelBackgroundColor, 100 - st.panelBackgroundOpacity);
        lines.push(`
            ${CS.panels},
            .panels__5e434 {
                background: ${bgColor} !important;
                background-color: ${bgColor} !important;
            }
            ${CS.panelContainer} {
                background: transparent !important;
                background-color: transparent !important;
            }
        `);
    }

    switch (st.hoverEffect) {
        case "scale": lines.push(`${baseBtnHover} { transform: scale(1.15) !important; transition: transform 0.15s ease !important; }`); break;
        case "glow": lines.push(`${baseBtnHover} { filter: drop-shadow(0 0 6px ${st.glowColor}) !important; transition: filter 0.15s ease !important; }`); break;
        case "bright": lines.push(`${baseBtnHover} { filter: brightness(1.3) !important; transition: filter 0.15s ease !important; }`); break;
    }

    if ((st.buttonStyle === "outlineold" || st.buttonStyle === "outlined") && st.hoverEffect === "glow") {
        lines.push(`${CS.panelButtons} ${CS.panelButton}[class*="plated_"]:not([class*="plateMuted_"]) { background: transparent !important }`);
    }

    if (st.buttonStyle === "outlineold" || st.buttonStyle === "outlined") {
        lines.push(`absolutelyNothing${callButtonStylingCamera === true ? callBtnSel("Camera", ":not([aria-pressed=\"true\"])") : ""}${callButtonStylingScreenShare === true ? callBtnSel("Screen Share", ":not([aria-pressed=\"true\"])") : ""}${callButtonStylingActivity === true ? callBtnSel("Activity", ":not([aria-pressed=\"true\"])") : ""}${callButtonStylingSoundboard === true ? callBtnSel("Soundboard", ":not([aria-pressed=\"true\"])") : ""} { background: transparent !important }`);
    }

    if (st.hideDisconnect) lines.push(`${S.disconnect} { display: none !important; }`);
    if (st.hideVoiceStatus) lines.push(`${S.voiceStatus} { display: none !important; }`);
    if (st.hidePingIcon) lines.push(`${S.pingIcon} { display: none !important; }`);
    if (st.callCompact) {
        lines.push(`${CS.callControls} ${CS.callButton}[type="button"] { min-width: unset !important; padding: 4px 8px !important; flex: unset !important; }`);
        lines.push(`${CS.callControls} ${CS.callButton}[type="button"] [class*="lottieIcon_"], ${CS.callControls} ${CS.callButton} svg { width: 18px !important; height: 18px !important; }`);
    }
    if (st.hideUserPanelButton) lines.push(`${getBtnSelector("Panel Layout")} { display: none !important; }`);

    if (st.lockButtonPosition) {
        const isSplit = ["split_row", "split_grid2", "split_grid3", "split_grid4", "all_top"].includes(st.userPanelLayout);
        if (!isSplit) {
            lines.push(`${CS.panelContainer} { flex-wrap: nowrap !important; }`);
            lines.push(`${CS.panelButtons} { flex-wrap: nowrap !important; flex-shrink: 0 !important; }`);
        }
        lines.push(`
            ${CS.accountWrapper} {
                max-width: 100% !important;
                flex: 1 !important;
            }
        `);
    }

    if (st.fixProfileNameplate) {
        lines.push(`
            ${CS.panelContainer} [class*="container_"] { border-radius: 0px !important; }
            ${CS.panelContainer} { border-radius: 0px !important; overflow: hidden !important; }
            ${CS.panels}:not(:has(.vc-whos-watching-screenshare-panel, .vc-whos-watching-spectating-panel)),
            .panels__5e434:not(:has(.vc-whos-watching-screenshare-panel, .vc-whos-watching-spectating-panel)) { overflow: hidden !important; }
        `);
    }

    if (st.showUserAndStatus) {
        const subtextSel = PanelSubtextClasses.panelSubtextContainer ? classNameToSelector(PanelSubtextClasses.panelSubtextContainer) : CS.panelContainer;
        const hoverRollSel = HoverRollClasses.hoverRoll ? classNameToSelector(HoverRollClasses.hoverRoll) : "";
        const hoveredSel = HoverRollClasses.hovered ? classNameToSelector(HoverRollClasses.hovered) : '[class*="hovered_"]';
        const defaultSel = HoverRollClasses.default ? classNameToSelector(HoverRollClasses.default) : '[class*="default_"]';
        if (hoverRollSel) {
            lines.push(`
                ${subtextSel} ${hoverRollSel} ${hoveredSel},
                ${subtextSel} ${hoverRollSel} ${defaultSel} {
                    opacity: 1 !important;
                    transform: none !important;
                }

                ${subtextSel} ${hoverRollSel}:not([class*="rtcConnectionStatusConnected"]) > ${defaultSel} {
                    margin-top: 15px;
                }
            `);
        }
    }

    lines.push(`
        /* Fix active effect background pill visibility when hovering with scale up.
           Avoid [class*=] on the left of a combinator — Blink marks that WholeSubtreeInvalidation,
           causing 85ms+ style recalcs on hover across the entire document. */
        ${CS.panelContainer} > div:hover [class*="pill"],
        ${CS.panelContainer} ${CS.panelButton}:hover [class*="pill"],
        ${CS.panelContainer} [class*="pill_"]:hover {
            opacity: 1 !important;
            visibility: visible !important;
            z-index: 10 !important;
        }
    `);

    return lines.join("\n");
}

function buildCustomCSS(): string {
    const lines: string[] = [];
    const layout = settings.store.userPanelLayout;
    const isSplit = ["split_row", "split_grid2", "split_grid3", "split_grid4"].includes(layout);

    lines.push(`
        ${CS.panels},
        .panels__5e434 {
            display: flex !important;
            flex-direction: column !important;
            justify-content: flex-start !important;
        }
        /* The quest bar (.mask_ with Discord's native margin-top:-100vh / padding-top:100vh
           flow trick) MUST stay position:static — forcing it absolute breaks its
           containing block and makes the banner overlap the panel module.
           Avoid ancestor [class*="mask_"] to prevent Blink WholeSubtreeInvalidation (~82ms). */
        ${CS.panels} > div:not([data-vc-pl-panel-container]):not(.vc-panel-layout-modules-container) [class*="wrapper_"] {
            z-index: 2 !important;
        }
        ${CS.panels} .vc-whos-watching-screenshare-panel,
        ${CS.panels} .vc-whos-watching-spectating-panel {
            overflow: visible !important;
            flex-shrink: 0 !important;
        }
    `);

    try {
        const userAreaOrder = getUserAreaOrder();
        userAreaOrder.forEach((item, idx) => {
            const orderVal = (idx + 1) * 10;
            const hiddenStyle = !item.enabled ? "display: none !important;" : "";

            if (item.type === "voice-connected") {
                lines.push(`
                    ${CS.panels} > ${classNameToSelector(VoicePanelClasses.wrapper)},
                    ${CS.panels} > ${classNameToSelector(VoicePanelClasses.container)} {
                        order: ${orderVal} !important;
                        ${hiddenStyle}
                    }
                    ${CS.panels} > .vc-whos-watching-screenshare-panel,
                    ${CS.panels} > .vc-whos-watching-spectating-panel {
                        order: ${orderVal} !important;
                    }
                `);
            } else if (item.type === "native-activity-banner" || item.id === "activity-banner" || item.moduleId === "activity-banner") {
                lines.push(`
                    ${CS.panels} > [class*="activityPanel_"],
                    ${CS.panels} > div:has(> [class*="activityPanel_"]),
                    .vc-panel-module-item[data-module-id="activity-banner"] {
                        order: ${orderVal} !important;
                        ${hiddenStyle}
                    }
                `);
            } else if (item.type === "account-panel") {
                lines.push(`
                    ${CS.panelContainer} {
                        order: ${orderVal} !important;
                        ${hiddenStyle}
                    }
                `);
            } else if (item.type === "module" && item.moduleId) {
                lines.push(`
                    .vc-panel-module-item[data-module-id="${item.moduleId}"] {
                        order: ${orderVal} !important;
                        ${hiddenStyle}
                    }
                `);
            }
        });
    } catch { }

    const nativeOrderedEntries = Object.values(buttonConfigs)
        .filter(cfg => {
            if (!cfg.label || cfg.order == null || cfg.hidden) return false;
            const canonical = getCanonicalLabel(cfg.label);
            if (!NATIVE_BUTTON_LABELS.has(canonical)) return false;
            if (!isSplit && canonical === "Toggle Plugin Panel") return false;
            return true;
        })
        .map(cfg => ({ canonical: getCanonicalLabel(cfg.label), order: cfg.order! }));

    for (const [primary, options] of AUDIO_BUTTON_PAIRS) {
        const primaryCfg = getBtnCfgByCanonical(primary);
        const optionsCfg = getBtnCfgByCanonical(options);
        const primaryOrder = primaryCfg?.order;
        const optionsOrder = optionsCfg?.order;

        if (primaryOrder == null && optionsOrder == null) continue;

        const pairSelector = `${CS.panelButtons} > ${CS.audioParent}[data-deracul-pair=${cssVal(primary)}]`;
        const primaryHidden = Boolean(primaryCfg?.hidden);
        const optionsHidden = Boolean(optionsCfg?.hidden);

        let isPairSplit = false;
        if (primaryOrder != null && optionsOrder != null && !primaryHidden && !optionsHidden) {
            const low = Math.min(primaryOrder, optionsOrder);
            const high = Math.max(primaryOrder, optionsOrder);
            isPairSplit = nativeOrderedEntries.some(entry =>
                entry.canonical !== primary &&
                entry.canonical !== options &&
                entry.order > low &&
                entry.order < high
            );
        }

        if (isPairSplit) {
            // Only unwrap Discord's audioButtonParent wrapper when another native button is explicitly
            // ordered between the primary button and its options chevron. Keeping the wrapper's box
            // otherwise preserves audioButtonParent's bounding rect for Discord's Input/Output Options popout.
            lines.push(`
                html body ${pairSelector} {
                    display: contents !important;
                }
                html body ${pairSelector} > button {
                    order: ${isSplit ? 40000 : 0};
                }
            `);
        } else {
            let pairOrder: number | undefined;
            if (primaryHidden && !optionsHidden) {
                pairOrder = optionsOrder ?? primaryOrder;
            } else if (optionsHidden && !primaryHidden) {
                pairOrder = primaryOrder ?? optionsOrder;
            } else if (primaryOrder != null && optionsOrder != null) {
                pairOrder = Math.min(primaryOrder, optionsOrder);
            } else {
                pairOrder = primaryOrder ?? optionsOrder;
            }

            if (pairOrder != null) {
                const resolvedOrder = isSplit ? (40000 + pairOrder) : pairOrder;
                lines.push(`
                    html body ${pairSelector} {
                        order: ${resolvedOrder} !important;
                    }
                `);
                // If only one button in the pair has a saved order (e.g. legacy configs saved before
                // Input/Output Options were tracked), keep the sibling at the same order so DOM order
                // is preserved inside the flex parent.
                if (primaryOrder == null || optionsOrder == null) {
                    const missingLabel = primaryOrder == null ? primary : options;
                    lines.push(`${getBtnSelector(missingLabel)} { order: ${resolvedOrder} !important; }`);
                }
            }
        }
    }

    for (const cfg of Object.values(buttonConfigs)) {
        if (!cfg.label) continue;

        const canonical = getCanonicalLabel(cfg.label);
        const sel = getBtnSelector(canonical);

        if (cfg.hidden) lines.push(`${sel} { display: none !important; }`);

        if (cfg.order != null) {
            let orderVal = cfg.order;
            if (isSplit) {
                const isNative = NATIVE_BUTTON_LABELS.has(canonical);
                orderVal = isNative ? (40000 + cfg.order) : (10000 + cfg.order);
            }
            lines.push(`${sel} { order: ${orderVal} !important; }`);
        }

        if (cfg.colorfulActiveButton) {
            const baseColor = cfg.color || "#5865f2";
            const alpha = Math.round(((cfg.opacity ?? 100) / 100) * 255).toString(16).padStart(2, "0");
            const finalColor = `${baseColor.slice(0, 7)}${alpha}`;
            const finalRadius = cfg.radius != null ? `${cfg.radius}px` : "10px";
            const label = getCanonicalLabel(cfg.label);

            lines.push(`
                ${CS.callControls} [data-deracul-label="${label}"] ${CS.callButton}[type="button"]:not([aria-pressed="false"], ${CS.chevron}):hover,
                ${CS.callControls} [data-deracul-label="${label}"] ${CS.callButton}[type="button"]:not([aria-pressed="false"], ${CS.chevron}),
                ${CS.panelButtons} ${CS.panelButton}[data-deracul-label="${label}"]:not([aria-checked="false"], ${CS.chevron}):hover,
                ${CS.panelButtons} ${CS.panelButton}[data-deracul-label="${label}"]:not([aria-checked="false"], ${CS.chevron}),
                ${CS.callControls} ${CS.callButton}[data-deracul-label="${label}"]:not([aria-pressed="false"], ${CS.chevron}):hover,
                ${CS.callControls} ${CS.callButton}[data-deracul-label="${label}"]:not([aria-pressed="false"], ${CS.chevron}),
                ${CS.panelButtons} ${CS.panelButton}[aria-label="${label}"]:not([aria-checked="false"], ${CS.chevron}):hover,
                ${CS.panelButtons} ${CS.panelButton}[aria-label="${label}"]:not([aria-checked="false"], ${CS.chevron}),
                ${CS.panelButtons} ${CS.chevron}[aria-label="${label}"][class*=popoutOpen_]:hover,
                ${CS.panelButtons} ${CS.chevron}[aria-label="${label}"][class*=popoutOpen_],
                ${S.previewButtonOn}[data-deracul-label="${label}"]:hover,
                ${S.previewButtonOn}[data-deracul-label="${label}"] {
                    background-color: ${finalColor} !important;
                    border-radius: ${finalRadius} !important;
                    border: none !important;
                }

                ${S.previewButtonOn}[data-deracul-label="${label}"] svg {
                    fill: white !important;
                    color: white !important;
                }
            `);
        }

        if (cfg.colorfulInActiveButton) {
            const baseColor = cfg.colorOff || "#000000";
            const alpha = Math.round(((cfg.opacityOff ?? 22) / 100) * 255).toString(16).padStart(2, "0");
            const finalColor = `${baseColor.slice(0, 7)}${alpha}`;
            const finalColorHovered = `${baseColor.slice(0, 7)}${alpha + 0.11}`;
            const finalRadius = cfg.radiusOff != null ? `${cfg.radiusOff}px` : "10px";
            const label = getCanonicalLabel(cfg.label);

            lines.push(`
                ${CS.callControls} [data-deracul-label="${label}"] ${CS.callButton}[aria-pressed="false"][type="button"]:hover,
                ${CS.callControls} [data-deracul-label="${label}"] ${CS.callButton}[aria-pressed="false"][type="button"],
                ${CS.panelButtons} ${CS.panelButton}[data-deracul-label="${label}"][aria-checked="false"]:hover,
                ${CS.panelButtons} ${CS.panelButton}[data-deracul-label="${label}"][aria-checked="false"],
                ${CS.callControls} ${CS.callButton}[data-deracul-label="${label}"][aria-pressed="false"]:hover,
                ${CS.callControls} ${CS.callButton}[data-deracul-label="${label}"][aria-pressed="false"],
                ${CS.panelButtons} ${CS.panelButton}[aria-label="${label}"][aria-checked="false"]:hover,
                ${CS.panelButtons} ${CS.panelButton}[aria-label="${label}"][aria-checked="false"],
                ${CS.panelButtons} ${CS.chevron}[aria-label="${label}"]:not([class*=popoutOpen_]):hover,
                ${CS.panelButtons} ${CS.chevron}[aria-label="${label}"]:not([class*=popoutOpen_]),
                ${S.previewButtonOff}[data-deracul-label="${label}"]:hover,
                ${S.previewButtonOff}[data-deracul-label="${label}"] {
                    --custom-nameplate-neutral-hovered: ${finalColorHovered} !important;
                    --custom-nameplate-neutral: ${finalColor} !important;
                    background-color: ${finalColor} !important;
                    border-radius: ${finalRadius} !important;
                    border: none !important;
                }

                ${S.previewButtonOff}[data-deracul-label="${label}"]:hover {
                    --custom-nameplate-neutral-hovered: ${finalColorHovered} !important;
                    --custom-nameplate-neutral: ${finalColor} !important;
                    background-color: ${finalColorHovered} !important;
                    border-radius: ${finalRadius} !important;
                    border: none !important;
                }
            `);
        }
    }

    lines.push(`
        .vc-pl-subtab {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 8px 14px;
            margin-bottom: -1px;
            cursor: pointer;
            border-radius: 6px 6px 0 0;
            border-bottom: 2px solid transparent;
            background-color: transparent !important;
            transition: background-color 0.15s ease, border-color 0.15s ease;
            user-select: none;
        }
        .vc-pl-subtab:hover {
            background-color: var(--background-modifier-hover, var(--background-mod-subtle)) !important;
        }
        .vc-pl-subtab.active,
        .vc-pl-subtab.active:hover {
            border-bottom: 2px solid var(--brand-experiment, var(--background-brand)) !important;
            background-color: transparent !important;
        }

        ${settings.store.showDrawerLabel
            ? "\n        .vc-panel-collapse-button {\n            display: flex !important;\n            align-items: center !important;\n            gap: 6px !important;\n        }\n        .vc-drawer-label {\n            font-weight: 700 !important;\n            font-size: 10px !important;\n            color: var(--text-muted, #8e9397) !important;\n            letter-spacing: 0.4px !important;\n            white-space: nowrap !important;\n        }"
            : ""}
    `);

    return lines.join("\n");
}

function apply() {
    updateDomAttributes();

    document.getElementById(STYLE_ID)?.remove();
    document.getElementById(CUSTOM_STYLE_ID)?.remove();

    const css = buildCSS();
    if (css.trim()) {
        const el = document.createElement("style");
        el.id = STYLE_ID;
        el.textContent = css;
        document.head.appendChild(el);
    }

    const custom = buildCustomCSS();
    if (custom.trim()) {
        const cEl = document.createElement("style");
        cEl.id = CUSTOM_STYLE_ID;
        cEl.textContent = custom;
        document.head.appendChild(cEl);
    }
}

// ─── Modal Constants ───────────────────────────────────────────────────────

const PANEL_LAYOUTS = [
    { value: "default", label: "Default" }, { value: "grid2", label: "2-Column Grid" },
    { value: "grid3", label: "3-Column Grid" }, { value: "vertical", label: "Vertical Stack" },
    { value: "split_row", label: "Plugins Top (Row)" }, { value: "split_grid2", label: "Plugins Top (2-Col Grid)" },
    { value: "split_grid3", label: "Plugins Top (3-Col Grid)" }, { value: "split_grid4", label: "Plugins Top (4-Col Grid)" },
    { value: "all_top", label: "All Buttons Top" }, { value: "hidden", label: "Hidden" },
];
const CALL_LAYOUTS = [
    { value: "default", label: "Default" }, { value: "grid2", label: "2-Column Grid" },
    { value: "vertical", label: "Vertical Stack" }, { value: "hidden", label: "Hidden" },
];
const BUTTON_STYLES = [
    { value: "default", label: "Default (None)" }, { value: "filled", label: "Rounded Filled" },
    { value: "outlined", label: "Outlined" }, { value: "outlineold", label: "Outlined (old)" },
    { value: "pill", label: "Pill Shape" },
    { value: "square", label: "Square Filled" },
];
const HOVER_EFFECTS = [
    { value: "default", label: "Default" }, { value: "scale", label: "Scale Up" },
    { value: "glow", label: "Color Glow" }, { value: "bright", label: "Brighten" },
    { value: "none", label: "None" },
];

const MODAL_BODY_HEIGHT = 440;

// ─── Native-styled helper components ─────────────────────────────────────────

function SliderRow({ label, value, min, max, unit = "px", onChange, resetKey }: {
    label: string; value: number; min: number; max: number; unit?: string; onChange: (v: number) => void; resetKey?: number;
}) {
    const stepMarkers = React.useMemo(() => makeRange(min, max, 1), [min, max]);

    return (
        <Flex flexDirection="column" gap={8} style={{ width: "100%" }}>
            <Flex justifyContent="space-between">
                <BaseText size="md" weight="medium" color="text-default">{label}</BaseText>
                <BaseText size="sm" weight="semibold" color="text-muted">{Math.round(value)}{unit}</BaseText>
            </Flex>
            <Slider
                key={`${label}-${resetKey}`}
                minValue={min}
                maxValue={max}
                initialValue={value}
                markers={stepMarkers}
                stickToMarkers
                renderMarker={() => null}
                asValueChanges={v => onChange(Math.round(v))}
                onValueRender={v => `${Math.round(v)}${unit}`}
            />
        </Flex>
    );
}

function Dropdown({ label, options, value, onChange }: {
    label: string; options: { value: string; label: string; }[]; value: string; onChange: (v: string) => void;
}) {
    return (
        <Flex flexDirection="column" gap={8} style={{ width: "100%" }}>
            <BaseText size="md" weight="medium" color="text-default">{label}</BaseText>
            <Select
                options={options}
                serialize={v => String(v)}
                select={onChange}
                isSelected={v => v === value}
                closeOnSelect={true}
            />
        </Flex>
    );
}

// ─── Color conversion helpers ────────────────────────────────────────────────

function hexToRgb(hex: string): [number, number, number] {
    const clean = hex.replace("#", "").trim();
    const full = clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean.padEnd(6, "0").slice(0, 6);
    const n = parseInt(full, 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
    const clamp = (v: number) => Math.round(Math.max(0, Math.min(255, v)));
    return "#" + [r, g, b].map(v => clamp(v).toString(16).padStart(2, "0")).join("");
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h *= 60;
        if (h < 0) h += 360;
    }
    return [h, max === 0 ? 0 : (d / max) * 100, max * 100];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
    s /= 100; v /= 100;
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let rgb: [number, number, number];
    if (h < 60) rgb = [c, x, 0];
    else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x];
    else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return [(rgb[0] + m) * 255, (rgb[1] + m) * 255, (rgb[2] + m) * 255];
}

function isValidHex(v: string): boolean {
    return /^#?[0-9a-fA-F]{6}$/.test(v.trim());
}

function isCssVarExpr(v: string): boolean {
    return /^var\(\s*--[a-zA-Z0-9-]+\s*(,[\s\S]*)?\)$/.test(v.trim());
}

function isCssFunctionColor(v: string): boolean {
    return /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\(\s*[\s\S]+\)$/i.test(v.trim());
}

function isRawCssColorExpr(v: string): boolean {
    return isCssVarExpr(v) || isCssFunctionColor(v);
}

function isValidColorValue(v: string): boolean {
    return isValidHex(v) || isRawCssColorExpr(v);
}

const COLOR_PRESETS = [
    "#EB459E", "#ED4245", "#FEE75C",
    "#57F287", "#00C7D9", "#FFFFFF", "#23272A",
];

// ─── Custom color picker ──────────────────────────────────────────────────────

function ColorPickerPanel({ value, onChange, preset, preset2 }: { value: string; onChange: (hex: string) => void; preset: string; preset2?: string; }) {
    const hsvRef = React.useRef<[number, number, number]>(isValidHex(value) ? rgbToHsv(...hexToRgb(value)) : [0, 0, 50]);
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [hexInput, setHexInput] = React.useState(isValidHex(value) ? value.toUpperCase() : value);
    const svRef = React.useRef<HTMLDivElement>(null);
    const hueRef = React.useRef<HTMLDivElement>(null);
    const swatchRef = React.useRef<HTMLDivElement>(null);
    const draggingRef = React.useRef<"sv" | "hue" | null>(null);
    const onChangeRef = React.useRef(onChange);
    onChangeRef.current = onChange;
    const isRawExpr = isRawCssColorExpr(value);

    React.useEffect(() => {
        if (draggingRef.current) return;
        if (isValidHex(value)) {
            hsvRef.current = rgbToHsv(...hexToRgb(value));
        } else if (isRawCssColorExpr(value) && swatchRef.current) {
            const computed = window.getComputedStyle(swatchRef.current).backgroundColor;
            const m = computed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
            if (m) hsvRef.current = rgbToHsv(Number(m[1]), Number(m[2]), Number(m[3]));
        }
        setHexInput(isValidHex(value) ? value.toUpperCase() : value);
        forceUpdate();
    }, [value]);

    const commit = (h: number, s: number, v: number) => {
        hsvRef.current = [h, s, v];
        const hex = rgbToHex(...hsvToRgb(h, s, v));
        setHexInput(hex.toUpperCase());
        onChangeRef.current(hex);
        forceUpdate();
    };

    const fromSvPointer = (clientX: number, clientY: number) => {
        const el = svRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
        commit(hsvRef.current[0], x * 100, (1 - y) * 100);
    };

    const fromHuePointer = (clientX: number) => {
        const el = hueRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (!rect.width) return;
        const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        commit(x * 360, hsvRef.current[1], hsvRef.current[2]);
    };

    React.useEffect(() => {
        const onMove = (e: MouseEvent) => {
            if (draggingRef.current === "sv") fromSvPointer(e.clientX, e.clientY);
            else if (draggingRef.current === "hue") fromHuePointer(e.clientX);
        };
        const onUp = () => { draggingRef.current = null; };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
        return () => {
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
        };
    }, []);

    const [h, s, v] = hsvRef.current;
    const thumbColor = isRawExpr ? rgbToHex(...hsvToRgb(h, s, v)) : value;

    return (
        <div
            style={{
                marginTop: "10px", padding: "12px", borderRadius: "10px",
                background: "var(--background-secondary, var(--background-base-low))",
                border: "1px solid var(--background-modifier-accent, var(--border-muted))",
            }}
            onMouseDown={e => e.stopPropagation()}
        >
            <div
                ref={svRef}
                onMouseDown={e => { draggingRef.current = "sv"; fromSvPointer(e.clientX, e.clientY); }}
                style={{
                    position: "relative", width: "100%", height: "120px", borderRadius: "8px",
                    cursor: "crosshair", userSelect: "none",
                    background: `linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgba(255,255,255,0)), hsl(${h}, 100%, 50%)`,
                }}
            >
                <div style={{
                    position: "absolute", left: `${s}%`, top: `${100 - v}%`,
                    width: "14px", height: "14px", borderRadius: "50%",
                    transform: "translate(-50%, -50%)",
                    border: "2px solid white", boxShadow: "0 0 0 1px rgba(0,0,0,0.4), 0 1px 4px rgba(0,0,0,0.4)",
                    background: thumbColor, pointerEvents: "none",
                }} />
            </div>

            <div
                ref={hueRef}
                onMouseDown={e => { draggingRef.current = "hue"; fromHuePointer(e.clientX); }}
                style={{
                    position: "relative", width: "100%", height: "12px", borderRadius: "6px",
                    marginTop: "10px", cursor: "pointer", userSelect: "none",
                    background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
                }}
            >
                <div style={{
                    position: "absolute", left: `${(h / 360) * 100}%`, top: "50%",
                    width: "8px", height: "16px", borderRadius: "3px",
                    transform: "translate(-50%, -50%)",
                    border: "2px solid white", boxShadow: "0 1px 4px rgba(0,0,0,0.4)",
                    background: `hsl(${h}, 100%, 50%)`, pointerEvents: "none",
                }} />
            </div>
            {isRawExpr && (
                <BaseText size="sm" color="text-muted" style={{ marginTop: "6px", display: "block" }}>
                    Using {value}. Click or drag the canvas to pick a custom color.
                </BaseText>
            )}

            <Flex alignItems="center" gap={8} style={{ marginTop: "10px" }}>
                <div
                    ref={swatchRef}
                    style={{
                        width: "28px", height: "28px", borderRadius: "6px", flexShrink: 0,
                        background: value, border: "1px solid var(--background-modifier-accent, var(--border-muted))",
                    }}
                />
                <input
                    value={hexInput}
                    onChange={e => {
                        const val = e.target.value;
                        setHexInput(val);
                        if (isValidHex(val)) {
                            const hex = val.startsWith("#") ? val : `#${val}`;
                            hsvRef.current = rgbToHsv(...hexToRgb(hex));
                            onChange(hex.toLowerCase());
                            forceUpdate();
                        } else if (isRawCssColorExpr(val)) {
                            onChange(val.trim());
                            forceUpdate();
                        }
                    }}
                    onBlur={() => {
                        const trimmed = hexInput.trim();
                        if (!isValidColorValue(trimmed)) {
                            setHexInput(isValidHex(value) ? value.toUpperCase() : value);
                        } else if (isRawCssColorExpr(trimmed) && trimmed !== hexInput) {
                            setHexInput(trimmed);
                        }
                    }}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    placeholder="#RRGGBB or var(--token)"
                    spellCheck={false}
                    style={{
                        flex: 1, height: "28px", padding: "0 8px", borderRadius: "6px",
                        border: "1px solid var(--background-modifier-accent, var(--border-muted))",
                        background: "var(--background-secondary-alt, var(--background-mod-subtle))",
                        color: "var(--text-default)", fontFamily: "var(--font-code, monospace)",
                        fontSize: "12px", textTransform: isValidHex(hexInput) ? "uppercase" : "none",
                    }}
                />
            </Flex>

            <Flex gap={6} style={{ marginTop: "10px", flexWrap: "wrap" }}>
                <div
                    key={preset}
                    onClick={() => {
                        hsvRef.current = rgbToHsv(...hexToRgb(preset));
                        setHexInput(preset.toUpperCase());
                        onChange(preset);
                        forceUpdate();
                    }}
                    title={preset}
                    style={{
                        width: "20px", height: "20px", borderRadius: "5px", cursor: "pointer",
                        background: preset,
                    }}
                />

                {preset2 && (
                    <div
                        key={preset2}
                        onClick={() => {
                            hsvRef.current = rgbToHsv(...hexToRgb(preset2));
                            setHexInput(preset2.toUpperCase());
                            onChange(preset2);
                            forceUpdate();
                        }}
                        title={preset2}
                        style={{
                            width: "20px", height: "20px", borderRadius: "5px", cursor: "pointer",
                            background: preset2,
                        }}
                    />
                )}

                {COLOR_PRESETS.map(preset => (
                    <div
                        key={preset}
                        onClick={() => {
                            hsvRef.current = rgbToHsv(...hexToRgb(preset));
                            setHexInput(preset.toUpperCase());
                            onChange(preset);
                            forceUpdate();
                        }}
                        title={preset}
                        style={{
                            width: "20px", height: "20px", borderRadius: "5px", cursor: "pointer",
                            background: preset,
                        }}
                    />
                ))}
            </Flex>
        </div>
    );
}

function ColorRow({ label, value, onChange, onBlur, preset, preset2 }: { label: string; value: string; onChange: (v: string) => void; onBlur?: (e: React.FocusEvent<HTMLInputElement>) => void; preset: string; preset2?: string; }) {
    const [open, setOpen] = React.useState(false);
    const containerRef = React.useRef<HTMLDivElement>(null);

    const close = () => {
        setOpen(false);
        onBlur?.({} as React.FocusEvent<HTMLInputElement>);
    };

    const handleRealtimeChange = (newHex: string) => {
        onChange(newHex);
        onBlur?.({} as React.FocusEvent<HTMLInputElement>);
    };

    React.useEffect(() => {
        if (!open) return;
        const onDocMouseDown = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) close();
        };
        const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
        document.addEventListener("mousedown", onDocMouseDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("mousedown", onDocMouseDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [open]);

    return (
        <div ref={containerRef} style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%" }}>
            <BaseText size="md" weight="medium" color="text-default">{label}</BaseText>
            <Flex
                alignItems="center" gap={10}
                onClick={() => (open ? close() : setOpen(true))}
                style={{ cursor: "pointer" }}
            >
                <div style={{
                    position: "relative", width: "44px", height: "36px", flexShrink: 0,
                    borderRadius: "8px", overflow: "hidden", background: value,
                    boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.04)",
                    transition: "border-color 0.15s ease",
                }} />
                <BaseText
                    size="sm" weight="medium" color="text-muted"
                    style={{
                        fontFamily: "var(--font-code, monospace)",
                        background: "var(--background-secondary-alt, var(--background-mod-subtle))",
                        borderRadius: "6px", padding: "6px 10px",
                        textTransform: isValidHex(value) ? "uppercase" : "none",
                        maxWidth: "220px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                    }}
                >
                    {value}
                </BaseText>
            </Flex>
            {open && <ColorPickerPanel value={value} onChange={handleRealtimeChange} preset={preset} preset2={preset2} />}
        </div>
    );
}

function MiniToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void; }) {
    return (
        <div
            onClick={() => onChange(!value)}
            style={{
                width: "26px", height: "14px", borderRadius: "7px",
                backgroundColor: value ? "var(--brand-experiment, var(--switch-background-selected-default))" : "var(--background-modifier-accent, var(--border-muted))",
                position: "relative", cursor: "pointer", transition: "background 0.15s ease"
            }}
        >
            <div style={{ width: "10px", height: "10px", borderRadius: "50%", backgroundColor: "white", position: "absolute", top: "2px", left: value ? "14px" : "2px", transition: "left 0.15s ease" }} />
        </div>
    );
}

function getBtnItems(): BtnItem[] {
    return getDetectedBtnItems(id => getBtnCfg(id).order ?? 0, true);
}

function getDragGroup(item: BtnItem): "call" | "native" | "user" {
    const canonical = getCanonicalLabel(item.label);
    if (canonical === "Camera" || canonical === "Screen Share" || canonical === "Activity" || canonical === "Soundboard") return "call";
    if (NATIVE_BUTTON_LABELS.has(canonical)) return "native";
    return "user";
}

function isSplitLayout() {
    return settings.store.userPanelLayout.startsWith("split_");
}

function canDropAcross(a: BtnItem, b: BtnItem) {
    const ga = getDragGroup(a);
    const gb = getDragGroup(b);
    if (ga === gb) return true;
    if (ga === "call" || gb === "call") return false;
    return !isSplitLayout();
}

function isAudioOptionsItem(item: BtnItem) {
    const canonical = getCanonicalLabel(item.label);
    return AUDIO_BUTTON_PAIRS.some(([, options]) => options === canonical);
}

function getOptionsPartner(item: BtnItem, list: BtnItem[]): BtnItem | undefined {
    const canonical = getCanonicalLabel(item.label);
    const pair = AUDIO_BUTTON_PAIRS.find(([primary]) => primary === canonical);
    if (!pair) return undefined;
    return list.find(it => getCanonicalLabel(it.label) === pair[1]);
}

function getPrimaryOf(item: BtnItem, list: BtnItem[]): BtnItem | undefined {
    const canonical = getCanonicalLabel(item.label);
    const pair = AUDIO_BUTTON_PAIRS.find(([, options]) => options === canonical);
    if (!pair) return undefined;
    return list.find(it => getCanonicalLabel(it.label) === pair[0]);
}

function setOrderForItem(item: BtnItem, order: number) {
    const canonical = getCanonicalLabel(item.label);
    for (const [key, cfg] of Object.entries(buttonConfigs)) {
        if (key !== item.id && typeof cfg.label === "string" && getCanonicalLabel(cfg.label) === canonical) {
            setBtnCfg(key, { order });
        }
    }
    setBtnCfg(item.id, { order });
}

function gluePairs(list: BtnItem[]): BtnItem[] {
    const next = [...list];
    for (const [primary, options] of AUDIO_BUTTON_PAIRS) {
        const primaryIdx = next.findIndex(it => getCanonicalLabel(it.label) === primary);
        const optionsIdx = next.findIndex(it => getCanonicalLabel(it.label) === options);
        if (primaryIdx === -1 || optionsIdx === -1) continue;
        const [optionsItem] = next.splice(optionsIdx, 1);
        const newPrimaryIdx = next.findIndex(it => getCanonicalLabel(it.label) === primary);
        next.splice(newPrimaryIdx + 1, 0, optionsItem);
    }
    return next;
}

function ButtonsDragTab() {
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [items, setItems] = React.useState<BtnItem[]>(() => getBtnItems());
    const [listeningId, setListeningId] = React.useState<string | null>(null);

    const dragFromIndex = React.useRef<number | null>(null);
    const dragFromGroup = React.useRef<"call" | "native" | "user" | null>(null);
    const [dragOverIndex, setDragOverIndex] = React.useState<number | null>(null);
    const [activeDragIndex, setActiveDragIndex] = React.useState<number | null>(null);
    const [dropPosition, setDropPosition] = React.useState<"before" | "after">("before");

    let hasCallButtons = false;

    React.useEffect(() => {
        if (!listeningId) return;
        const handler = (e: KeyboardEvent) => {
            if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
            e.preventDefault(); e.stopPropagation();
            setBtnCfg(listeningId, { keybind: formatKeybind(e) });
            apply();
            setListeningId(null); forceUpdate();
        };
        window.addEventListener("keydown", handler, true);
        return () => window.removeEventListener("keydown", handler, true);
    }, [listeningId]);

    const handleDragStart = (e: React.DragEvent, index: number) => {
        if (isAudioOptionsItem(items[index])) {
            e.preventDefault();
            return;
        }
        dragFromIndex.current = index;
        dragFromGroup.current = getDragGroup(items[index]);
        setActiveDragIndex(index);
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(index));
        const img = new Image();
        img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
        e.dataTransfer.setDragImage(img, 0, 0);
    };

    const handleDragOver = (e: React.DragEvent, index: number) => {
        e.preventDefault();
        const fromItem = dragFromIndex.current !== null ? items[dragFromIndex.current] : null;
        if (fromItem && !canDropAcross(fromItem, items[index])) {
            e.dataTransfer.dropEffect = "none";
            if (dragOverIndex !== null) setDragOverIndex(null);
            return;
        }
        e.dataTransfer.dropEffect = "move";
        const rect = e.currentTarget.getBoundingClientRect();
        const pos = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
        if (dragOverIndex !== index) setDragOverIndex(index);
        if (dropPosition !== pos) setDropPosition(pos);
    };

    const commitDrop = (targetIndex: number) => {
        const fromIndex = dragFromIndex.current;
        if (
            fromIndex !== null && fromIndex >= 0 && fromIndex < items.length &&
            targetIndex >= 0 && targetIndex < items.length &&
            canDropAcross(items[fromIndex], items[targetIndex])
        ) {
            const moved = items[fromIndex];
            const partner = getOptionsPartner(moved, items);
            const block = partner ? [moved, partner] : [moved];
            const after = dropPosition === "after";
            let target = items[targetIndex];
            const targetPrimary = getPrimaryOf(target, items);
            const targetPartner = getOptionsPartner(target, items);
            if (targetPrimary && !after) target = targetPrimary;
            else if (targetPartner && after) target = targetPartner;

            if (!block.includes(target)) {
                const remaining = items.filter(it => !block.includes(it));
                const insertAt = remaining.indexOf(target) + (after ? 1 : 0);
                remaining.splice(insertAt, 0, ...block);
                const next = gluePairs(remaining);
                next.forEach((it, idx) => setOrderForItem(it, idx * 10));
                apply();
                setItems(next);
            }
        }
        dragFromIndex.current = null;
        dragFromGroup.current = null;
        setActiveDragIndex(null);
        setDragOverIndex(null);
    };

    const handleDrop = (e: React.DragEvent, targetIndex: number) => {
        e.preventDefault();
        commitDrop(targetIndex);
    };

    const handleDragEnd = () => {
        dragFromIndex.current = null;
        dragFromGroup.current = null;
        setActiveDragIndex(null);
        setDragOverIndex(null);
    };

    function set<K extends keyof typeof settings.store>(key: K, val: (typeof settings.store)[K]) {
        settings.store[key] = val;
        try {
            const plPlain = getPanelLayoutPlainSettings();
            plPlain[key] = val;
            SettingsStore.markAsChanged();
        } catch {
        }
        apply(); forceUpdate();
    }

    return (
        <Flex flexDirection="column" gap={16} style={{ paddingBottom: "12px" }}>
            <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px" }}>
                Drag a square left or right to change its order. Use the switches to show or hide them.
            </Paragraph>

            {items.length === 0 ? (
                <BaseText size="sm" color="text-muted">No buttons detected. Open this tab again once buttons load.</BaseText>
            ) : (
                <>
                    <Card>
                        <div style={{
                            display: "flex",
                            justifyContent: "space-between",
                        }}>
                            <div className="deracul-scrollbar" style={{
                                display: "flex",
                                flexDirection: "row",
                                gap: "12px",
                                overflowX: "auto",
                                alignItems: "center",
                                padding: "4px 8px",
                            }}>
                                {items.map((item, index) => {
                                    const cfg = getBtnCfg(item.id);
                                    const isDragging = activeDragIndex === index;
                                    const isOver = dragOverIndex === index && activeDragIndex !== index;
                                    const canonical = getCanonicalLabel(item.label);
                                    const isActivity = canonical === "Activity";
                                    const isSoundboard = canonical === "Soundboard";
                                    const isCamera = canonical === "Camera";
                                    const isScreenShare = canonical === "Screen Share";
                                    const isPanelLayout = canonical === "Panel Layout" || item.id === "Panel Layout" || item.label === "Panel Layout";

                                    if (isCamera || isScreenShare || isActivity || isSoundboard) {
                                        hasCallButtons = true;
                                        return;
                                    }

                                    if (getDragGroup(item) === "native") return null;

                                    return (
                                        <div
                                            key={item.id}
                                            draggable
                                            onDragStart={e => handleDragStart(e, index)}
                                            onDragOver={e => handleDragOver(e, index)}
                                            onDragLeave={e => {
                                                if (!e.currentTarget.contains(e.relatedTarget as Node) && dragOverIndex === index) {
                                                    setDragOverIndex(null);
                                                }
                                            }}
                                            onDrop={e => handleDrop(e, index)}
                                            onDragEnd={handleDragEnd}
                                            style={{
                                                position: "relative",
                                                display: "flex", flexDirection: "column", alignItems: "center", gap: "10px",
                                                cursor: isDragging ? "grabbing" : "grab",
                                                opacity: isDragging ? 0.35 : 1,
                                                transform: isDragging ? "scale(0.94)" : "scale(1)",
                                                transition: "opacity 0.1s ease, transform 0.1s ease",
                                                userSelect: "none",
                                            }}
                                            title={item.label}
                                        >
                                            {isOver && (
                                                <div
                                                    style={{
                                                        position: "absolute",
                                                        top: "0px",
                                                        bottom: "0px",
                                                        left: dropPosition === "before" ? "-7px" : undefined,
                                                        right: dropPosition === "after" ? "-7px" : undefined,
                                                        width: "2px",
                                                        borderRadius: "2px",
                                                        backgroundColor: "var(--brand-experiment, var(--background-brand))",
                                                        zIndex: 10,
                                                        pointerEvents: "none",
                                                    }}
                                                />
                                            )}
                                            <div
                                                className="deracul-btn-preview"
                                                dangerouslySetInnerHTML={{ __html: item.iconHTML }}
                                                style={{
                                                    width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                    display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                    boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}
                                            />
                                            {isPanelLayout ? (
                                                <MiniToggle
                                                    value={!settings.store.hideUserPanelButton}
                                                    onChange={v => {
                                                        set("hideUserPanelButton", !v);
                                                    }}
                                                />
                                            ) : (
                                                <MiniToggle
                                                    value={!cfg.hidden}
                                                    onChange={v => {
                                                        setBtnCfg(item.id, { hidden: !v });
                                                        apply(); forceUpdate();
                                                    }}
                                                />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            {hasCallButtons && (
                                <>
                                    <div
                                        style={{
                                            minWidth: "2px",
                                            borderRadius: "2px",
                                            backgroundColor: "var(--border-subtle)",
                                            marginLeft: "14px",
                                            marginRight: "14px",
                                        }}
                                    />

                                    <div className="deracul-scrollbar" style={{
                                        display: "flex",
                                        flexDirection: "row",
                                        gap: "12px",
                                        overflowX: "auto",
                                        minWidth: "fit-content",
                                        alignItems: "center",
                                        padding: "4px 8px",
                                    }}>
                                        {items.map((item, index) => {
                                            const cfg = getBtnCfg(item.id);
                                            const isDragging = activeDragIndex === index;
                                            const isOver = dragOverIndex === index && activeDragIndex !== index;
                                            const canonical = getCanonicalLabel(item.label);
                                            const isActivity = canonical === "Activity";
                                            const isSoundboard = canonical === "Soundboard";
                                            const isCamera = canonical === "Camera";
                                            const isScreenShare = canonical === "Screen Share";

                                            if (!isCamera && !isScreenShare && !isActivity && !isSoundboard) { return; }

                                            return (
                                                <div
                                                    key={item.id}
                                                    draggable
                                                    onDragStart={e => handleDragStart(e, index)}
                                                    onDragOver={e => handleDragOver(e, index)}
                                                    onDragLeave={e => {
                                                        if (!e.currentTarget.contains(e.relatedTarget as Node) && dragOverIndex === index) {
                                                            setDragOverIndex(null);
                                                        }
                                                    }}
                                                    onDrop={e => handleDrop(e, index)}
                                                    onDragEnd={handleDragEnd}
                                                    style={{
                                                        position: "relative",
                                                        display: "flex", flexDirection: "column", alignItems: "center", gap: "10px",
                                                        cursor: isDragging ? "grabbing" : "grab",
                                                        opacity: isDragging ? 0.35 : 1,
                                                        transform: isDragging ? "scale(0.94)" : "scale(1)",
                                                        transition: "opacity 0.1s ease, transform 0.1s ease",
                                                        userSelect: "none",
                                                    }}
                                                    className="icon-color-fix"
                                                    title={item.label}
                                                >
                                                    {isOver && (
                                                        <div
                                                            style={{
                                                                position: "absolute",
                                                                top: "0px",
                                                                bottom: "0px",
                                                                left: dropPosition === "before" ? "-7px" : undefined,
                                                                right: dropPosition === "after" ? "-7px" : undefined,
                                                                width: "2px",
                                                                borderRadius: "2px",
                                                                backgroundColor: "var(--brand-experiment, var(--background-brand))",
                                                                zIndex: 10,
                                                                pointerEvents: "none",
                                                            }}
                                                        />
                                                    )}
                                                    {isActivity && (
                                                        <div
                                                            className="deracul-btn-preview"
                                                            style={{
                                                                width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                                display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                                boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                        }}>
                                                            <ActivityIcon width={20} height={20} size="smmd" />
                                                        </div>
                                                    )}
                                                    {isSoundboard && (
                                                        <div
                                                            className="deracul-btn-preview"
                                                            style={{
                                                                width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                                display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                                boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                        }}>
                                                            <SoundboardIcon width={20} height={20} size="smmd" />
                                                        </div>
                                                    )}
                                                    {isScreenShare && (
                                                        <div
                                                            className="deracul-btn-preview"
                                                            style={{
                                                                width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                                display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                                boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                        }}>
                                                            <ScreenOffIcon width={20} height={20} size="smmd" />
                                                        </div>
                                                    )}
                                                    {isCamera && (
                                                        <div
                                                            className="deracul-btn-preview"
                                                            style={{
                                                                width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                                display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                                boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                        }}>
                                                            <CameraIcon width={20} height={20} size="smmd" />
                                                        </div>
                                                    )}
                                                    <MiniToggle
                                                        value={!cfg.hidden}
                                                        onChange={v => {
                                                            setBtnCfg(item.id, { hidden: !v });
                                                            apply(); forceUpdate();
                                                        }}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            <div
                                style={{
                                    minWidth: "2px",
                                    borderRadius: "2px",
                                    backgroundColor: "var(--border-subtle)",
                                    marginLeft: hasCallButtons ? "4px" : "14px",
                                    marginRight: "14px",
                                }}
                            />

                            <div className="deracul-scrollbar" style={{
                                display: "flex",
                                flexDirection: "row",
                                gap: "12px",
                                overflowX: "auto",
                                minWidth: "fit-content",
                                alignItems: "center",
                                padding: "4px 8px",
                            }}>
                                {items.map((item, index) => {
                                    const cfg = getBtnCfg(item.id);
                                    const isDragging = activeDragIndex === index;
                                    const isOver = dragOverIndex === index && activeDragIndex !== index;
                                    const canonical = getCanonicalLabel(item.label);
                                    const isMute = canonical === "Mute";
                                    const isInputOptions = canonical === "Input Options";
                                    const isDeafen = canonical === "Deafen";
                                    const isOutputOptions = canonical === "Output Options";
                                    const isUserSettings = canonical === "User Settings";
                                    const isTogglePluginPanel = canonical === "Toggle Plugin Panel";

                                    if (getDragGroup(item) !== "native") return null;

                                    return (
                                        <div
                                            key={item.id}
                                            draggable
                                            onDragStart={e => handleDragStart(e, index)}
                                            onDragOver={e => handleDragOver(e, index)}
                                            onDragLeave={e => {
                                                if (!e.currentTarget.contains(e.relatedTarget as Node) && dragOverIndex === index) {
                                                    setDragOverIndex(null);
                                                }
                                            }}
                                            onDrop={e => handleDrop(e, index)}
                                            onDragEnd={handleDragEnd}
                                            style={{
                                                position: "relative",
                                                display: "flex", flexDirection: "column", alignItems: "center", gap: "10px",
                                                cursor: isDragging ? "grabbing" : "grab",
                                                opacity: isDragging ? 0.35 : 1,
                                                transform: isDragging ? "scale(0.94)" : "scale(1)",
                                                transition: "opacity 0.1s ease, transform 0.1s ease",
                                                userSelect: "none",
                                            }}
                                            className="icon-color-fix"
                                            title={item.label}
                                        >
                                            {isOver && (
                                                <div
                                                    style={{
                                                        position: "absolute",
                                                        top: "0px",
                                                        bottom: "0px",
                                                        left: dropPosition === "before" ? "-7px" : undefined,
                                                        right: dropPosition === "after" ? "-7px" : undefined,
                                                        width: "2px",
                                                        borderRadius: "2px",
                                                        backgroundColor: "var(--brand-experiment, var(--background-brand))",
                                                        zIndex: 10,
                                                        pointerEvents: "none",
                                                    }}
                                                />
                                            )}
                                            {isTogglePluginPanel && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <CollapseOffIcon width={20} height={20} size="smmd" />
                                                </div>
                                            )}
                                            {isMute && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <MuteOffIcon width={20} height={20} size="smmd" />
                                                </div>
                                            )}
                                            {isInputOptions && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <CollapseIcon width={12} height={12} size="smmd" />
                                                </div>
                                            )}
                                            {isDeafen && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <DeafenOffIcon width={20} height={20} size="smmd" />
                                                </div>
                                            )}
                                            {isOutputOptions && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <CollapseIcon width={12} height={12} size="smmd" />
                                                </div>
                                            )}
                                            {isUserSettings && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: item.id === "Game Activity" ? "var(--status-danger)" : "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                }}>
                                                    <SettingsIcon width={20} height={20} size="smmd" />
                                                </div>
                                            )}
                                            {!isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isUserSettings && !isTogglePluginPanel && (
                                                <div
                                                    className="deracul-btn-preview"
                                                    dangerouslySetInnerHTML={{ __html: item.iconHTML }}
                                                    style={{
                                                        width: "36px", height: "36px", borderRadius: "8px", backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                                        display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-default)",
                                                        boxShadow: "0 2px 4px rgba(0,0,0,0.15)", pointerEvents: "none"
                                                    }}
                                                />
                                            )}
                                            <MiniToggle
                                                value={!cfg.hidden}
                                                onChange={v => {
                                                    setBtnCfg(item.id, { hidden: !v });
                                                    apply(); forceUpdate();
                                                }}
                                            />
                                        </div>
                                    );
                                })}
                            </div>

                            <div style={{ position: "relative", alignContent: "center", flexShrink: 0 }}>
                                <button
                                    onClick={() => {
                                        openModalLazy(async () => modalProps => (
                                            <SettingsModal modalProps={modalProps} />
                                        ));
                                    }}
                                    title="Button customization"
                                    style={{
                                        width: "36px",
                                        height: "36px",
                                        borderRadius: "8px",
                                        border: "1px solid rgba(255, 255, 255, 0.1)",
                                        backgroundColor: "var(--background-tertiary, var(--background-surface-highest))",
                                        color: "var(--interactive-normal)",
                                        cursor: "pointer",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        fontSize: "16px",
                                        transition: "background-color 0.15s ease, color 0.15s ease",
                                    }}
                                    onMouseEnter={e => e.currentTarget.style.color = "var(--interactive-active)"}
                                    onMouseLeave={e => e.currentTarget.style.color = "var(--interactive-normal)"}
                                    className="icon-color-fix"
                                >
                                    <SettingsIcon width={20} height={20} size="smmd" />
                                </button>
                            </div>
                        </div>
                    </Card>

                    <div className="deracul-scrollbar" style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "12px",
                        overflowX: "auto",
                        flex: 1,
                        minWidth: 0,
                    }}>
                    {(() => {
                        const renderDetailCard = (item: BtnItem) => {
                            const cfg = getBtnCfg(item.id);
                            const canonical = getCanonicalLabel(item.label);
                            const isMute = canonical === "Mute";
                            const isDeafen = canonical === "Deafen";
                            const isUserSettings = canonical === "User Settings";
                            const isActivity = canonical === "Activity";
                            const isSoundboard = canonical === "Soundboard";
                            const isCamera = canonical === "Camera";
                            const isScreenShare = canonical === "Screen Share";
                            const listening = listeningId === item.id;

                            return (
                                <Card key={item.id}>
                                    <div className="icon-color-fix" style={{
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "12px",
                                    }}>
                                        <BaseText size="sm" color="text-muted" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                            {isActivity && (
                                                <ActivityIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isSoundboard && (
                                                <SoundboardIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isScreenShare && (
                                                <ScreenOffIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isCamera && (
                                                <CameraIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isMute && (
                                                <MuteOffIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isDeafen && (
                                                <DeafenOffIcon width={20} height={20} size="smmd" />
                                            )}
                                            {isUserSettings && (
                                                <SettingsIcon width={20} height={20} size="smmd" />
                                            )}
                                            {!isMute && !isDeafen && !isCamera && !isScreenShare && !isSoundboard && !isActivity && !isUserSettings && (
                                                <SvgPreview icon={item.iconHTML} enabled={true} />
                                            )}

                                            {cfg.label}
                                        </BaseText>
                                        <div style={{ display: "flex", gap: "8px", alignItems: "center", minHeight: "32px" }}>
                                            <Button
                                                size="small"
                                                variant="secondary"
                                                onClick={() => setListeningId(listening ? null : item.id)}
                                                style={{
                                                    flex: 1,
                                                    height: "32px",
                                                    display: "inline-flex",
                                                    alignItems: "center",
                                                    justifyContent: "center"
                                                }}
                                            >
                                                {listening ? "Press key..." : (cfg.keybind || "Assign Key")}
                                            </Button>
                                            {cfg.keybind && (
                                                <Button
                                                    size="small"
                                                    variant="secondary"
                                                    onClick={() => {
                                                        setBtnCfg(item.id, { keybind: null });
                                                        apply();
                                                        forceUpdate();
                                                    }}
                                                    style={{
                                                        width: "32px",
                                                        height: "32px",
                                                        minWidth: "32px",
                                                        padding: 0,
                                                        display: "inline-flex",
                                                        alignItems: "center",
                                                        justifyContent: "center",
                                                        flexShrink: 0
                                                    }}
                                                >
                                                    ✕
                                                </Button>
                                            )}
                                        </div>
                                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                                            <BaseText size="xs" color="text-muted">Group with (click one activates the others)</BaseText>
                                            {items.length <= 1 ? (
                                                <BaseText size="xs" color="text-muted">No other buttons to group with.</BaseText>
                                            ) : (
                                                <div style={{
                                                    display: "flex",
                                                    flexWrap: "wrap",
                                                    gap: "6px",
                                                }}>
                                                    {items.filter(other => other.id !== item.id).map(other => {
                                                        const linked = isLinked(item.id, other.id);
                                                        return (
                                                            <button
                                                                key={other.id}
                                                                type="button"
                                                                onClick={() => {
                                                                    toggleGroupLink(item.id, other.id, !linked);
                                                                    apply();
                                                                    forceUpdate();
                                                                }}
                                                                style={{
                                                                    display: "flex",
                                                                    alignItems: "center",
                                                                    gap: "6px",
                                                                    height: "28px",
                                                                    padding: "0 10px",
                                                                    borderRadius: "5vh",
                                                                    border: linked
                                                                        ? "1px solid var(--brand-experiment, var(--background-brand))"
                                                                        : "1px solid var(--background-modifier-accent, var(--border-muted))",
                                                                    background: linked
                                                                        ? "var(--brand-experiment, var(--background-brand))"
                                                                        : "var(--background-secondary-alt, var(--background-mod-subtle))",
                                                                    color: linked ? "#fff" : "var(--text-default)",
                                                                    fontSize: "12px",
                                                                    cursor: "pointer",
                                                                }}
                                                            >
                                                                {other.id}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </Card>
                            );
                        };

                        const userItems = items.filter(it => getDragGroup(it) === "user");
                        const nativeItems = items.filter(it => getDragGroup(it) === "native");
                        const callItems = items.filter(it => getDragGroup(it) === "call");

                        return (
                            <>
                                {userItems.length > 0 && (
                                    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                                        <SectionHeading>User Area Buttons</SectionHeading>
                                        {userItems.map(renderDetailCard)}
                                    </div>
                                )}
                                {callItems.length > 0 && (
                                    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                                        <SectionHeading>Call Buttons</SectionHeading>
                                        {callItems.map(renderDetailCard)}
                                    </div>
                                )}
                                {nativeItems.length > 0 && (
                                    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                                        <SectionHeading>Native Buttons</SectionHeading>
                                        {nativeItems.map(renderDetailCard)}
                                    </div>
                                )}
                            </>
                        );
                    })()}

                    </div>
                </>
            )}
        </Flex>
    );
}

// ─── Modal Implementation ─────────────────────────────────────────────────────

type Tab = "panel" | "call" | "style" | "colors" | "drag" | "modules";

function PanelLayoutIcon({ style, className }: { style?: React.CSSProperties; className?: string; }) {
    return (
        <svg style={style} className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="8" height="10" rx="2" fill="currentColor" />
            <rect x="3" y="15" width="8" height="6" rx="2" fill="currentColor" />
            <rect x="13" y="3" width="8" height="6" rx="2" fill="currentColor" />
            <rect x="13" y="11" width="8" height="10" rx="2" fill="currentColor" />
        </svg>
    );
}

// ─── Tab icons ────────────────────────────────────────────────────────────────

function TabPanelIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="8" height="10" rx="2" fill="currentColor" />
            <rect x="3" y="15" width="8" height="6" rx="2" fill="currentColor" />
            <rect x="13" y="3" width="8" height="6" rx="2" fill="currentColor" />
            <rect x="13" y="11" width="8" height="10" rx="2" fill="currentColor" />
        </svg>
    );
}

function TabCallIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="8" width="20" height="10" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="8" cy="13" r="1.6" fill="currentColor" />
            <circle cx="12" cy="13" r="1.6" fill="currentColor" />
            <circle cx="16" cy="13" r="1.6" fill="currentColor" />
        </svg>
    );
}

function TabStyleIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity="0.35" />
            <path d="M12 3a9 9 0 0 1 0 18 4.5 4.5 0 0 1-1-8.9A2 2 0 0 0 12 8a2 2 0 0 0 0-4 9 9 0 0 1 0-1Z" fill="currentColor" />
        </svg>
    );
}

function TabColorsIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="6" fill="currentColor" fillOpacity="0.55" />
            <circle cx="15" cy="9" r="6" fill="currentColor" fillOpacity="0.55" />
            <circle cx="12" cy="15" r="6" fill="currentColor" fillOpacity="0.55" />
        </svg>
    );
}

function TabButtonsIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="8" cy="6" r="1.8" fill="currentColor" />
            <circle cx="16" cy="6" r="1.8" fill="currentColor" />
            <circle cx="8" cy="12" r="1.8" fill="currentColor" />
            <circle cx="16" cy="12" r="1.8" fill="currentColor" />
            <circle cx="8" cy="18" r="1.8" fill="currentColor" />
            <circle cx="16" cy="18" r="1.8" fill="currentColor" />
        </svg>
    );
}

function TabModulesIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 4h7v7H4V4zm0 9h7v7H4v-7zm9-9h7v7h-7V4zm0 9h7v7h-7v-7z" fill="currentColor" />
        </svg>
    );
}

const TAB_ICONS: Record<Tab, () => React.ReactElement> = {
    panel: TabPanelIcon,
    call: TabCallIcon,
    style: TabStyleIcon,
    colors: TabColorsIcon,
    drag: TabButtonsIcon,
    modules: TabModulesIcon,
};

function SectionHeading({ children }: { children: React.ReactNode; }) {
    return (
        <Flex alignItems="center" gap={8} style={{ marginTop: "4px" }}>
            <div style={{
                width: "3px", height: "13px", borderRadius: "2px",
                background: "var(--brand-experiment, var(--background-brand))",
                flexShrink: 0,
            }} />
            <Heading tag="h5" style={{ margin: 0 }}>{children}</Heading>
        </Flex>
    );
}

function SvgPreview({ icon, enabled = true }: { icon?: any; enabled?: boolean; }) {
    const containerRef = React.useRef<HTMLDivElement>(null);

    React.useLayoutEffect(() => {
        if (!containerRef.current) return;
        containerRef.current.innerHTML = "";

        const getSvgNode = (input: any): SVGElement | null => {
            if (!input) return null;

            if (input instanceof Element) {
                return input.tagName.toLowerCase() === "svg" ? input as SVGElement : input.querySelector("svg");
            }

            const rawHtml = typeof input === "string" ? input : input.__html;
            if (typeof rawHtml === "string") {
                const doc = new DOMParser().parseFromString(rawHtml, "text/html");
                return doc.querySelector("svg");
            }

            return null;
        };

        const svgNode = getSvgNode(icon);
        if (!svgNode) return;

        const viewBox = svgNode.getAttribute("viewBox") || "0 0 24 24";
        const maskId = `toggleLineMask-${Math.random().toString(36).substring(2, 7)}`;

        const viewBoxValues = viewBox.split(/[\s,]+/).map(Number);
        const vbWidth = viewBoxValues[2] || 24;
        const vbHeight = viewBoxValues[3] || 24;

        const lineCoords = {
            x1: String(Number((vbWidth * 0.88).toFixed(2))),
            y1: String(Number((vbHeight * 0.12).toFixed(2))),
            x2: String(Number((vbWidth * 0.12).toFixed(2))),
            y2: String(Number((vbHeight * 0.88).toFixed(2))),
        };

        const maskLineWidth = String(Number((vbWidth * 0.22).toFixed(2)));
        const overlayLineWidth = String(Number((vbWidth * 0.08).toFixed(2)));
        const lineCap = "round";

        const showStrikeThrough = !enabled;

        const contentClone = svgNode.cloneNode(true) as SVGElement;

        contentClone.querySelectorAll("*").forEach(el => {
            const style = el.getAttribute("style") || "";
            const isHiddenAttr = el.getAttribute("display") === "none";
            const isHiddenStyle = /display\s*:\s*none/i.test(style) || /visibility\s*:\s*hidden/i.test(style);

            if (isHiddenAttr || isHiddenStyle) {
                el.remove();
            }
        });

        contentClone.querySelectorAll("line").forEach(line => line.remove());

        contentClone.querySelectorAll("path").forEach(path => {
            const d = path.getAttribute("d") || "";
            if (/M\s*-?10,\s*10.*10,\s*-10/i.test(d) || /M\s*-?10\s+10.*10\s+-10/i.test(d)) {
                path.remove();
            }
        });

        contentClone.querySelectorAll("[mask]").forEach(el => el.removeAttribute("mask"));

        const newSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        newSvg.setAttribute("width", "20");
        newSvg.setAttribute("height", "20");
        newSvg.setAttribute("viewBox", viewBox);

        contentClone.querySelectorAll("defs").forEach(defs => {
            const defsClone = defs.cloneNode(true) as Element;
            defsClone.querySelectorAll("mask").forEach(m => m.remove());
            newSvg.appendChild(defsClone);
        });

        if (showStrikeThrough) {
            const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
            const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
            mask.setAttribute("id", maskId);

            const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
            rect.setAttribute("width", "100%");
            rect.setAttribute("height", "100%");
            rect.setAttribute("fill", "#ffffff");
            rect.setAttribute("class", "whiteMaskRect");

            const maskLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            maskLine.setAttribute("x1", lineCoords.x1);
            maskLine.setAttribute("y1", lineCoords.y1);
            maskLine.setAttribute("x2", lineCoords.x2);
            maskLine.setAttribute("y2", lineCoords.y2);
            maskLine.setAttribute("stroke", "#000000");
            maskLine.setAttribute("stroke-width", maskLineWidth);
            maskLine.setAttribute("stroke-linecap", lineCap);
            maskLine.setAttribute("class", "blackLine");

            mask.appendChild(rect);
            mask.appendChild(maskLine);

            defs.appendChild(mask);
            newSvg.appendChild(defs);
        }

        const mainGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
        mainGroup.setAttribute("fill", "currentColor");

        if (showStrikeThrough) {
            mainGroup.setAttribute("mask", `url(#${maskId})`);
        }

        Array.from(contentClone.childNodes).forEach(node => {
            if (node instanceof Element) {
                const tagName = node.tagName.toLowerCase();
                if (tagName !== "defs" && tagName !== "style" && tagName !== "mask") {
                    mainGroup.appendChild(node.cloneNode(true));
                }
            }
        });

        newSvg.appendChild(mainGroup);

        if (showStrikeThrough) {
            const overlayLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            overlayLine.setAttribute("x1", lineCoords.x1);
            overlayLine.setAttribute("y1", lineCoords.y1);
            overlayLine.setAttribute("x2", lineCoords.x2);
            overlayLine.setAttribute("y2", lineCoords.y2);
            overlayLine.setAttribute("stroke", "currentColor");
            overlayLine.setAttribute("stroke-width", overlayLineWidth);
            overlayLine.setAttribute("stroke-linecap", lineCap);
            newSvg.appendChild(overlayLine);
        }

        containerRef.current.appendChild(newSvg);
    }, [icon, enabled]);

    return (
        <div
            className={"icon-color-fix"}
            ref={containerRef}
            style={{
                width: 20,
                height: 20,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
            }}
        />
    );
}

function CustomizationRowButton({
    item,
    handleOpenSubModal,
    onHover,
    onUnhover,
}: {
    item: BtnItem;
    handleOpenSubModal: (item: BtnItem) => void;
    onHover: (label: string) => void;
    onUnhover: () => void;
}) {
    const cfg = getBtnCfg(item.id);
    const canonical = getCanonicalLabel(item.label);
    const isTogglePluginPanel = canonical === "Toggle Plugin Panel";
    const isMute = canonical === "Mute";
    const isInputOptions = canonical === "Input Options";
    const isDeafen = canonical === "Deafen";
    const isOutputOptions = canonical === "Output Options";
    const isUserSettings = canonical === "User Settings";
    const isActivity = canonical === "Activity";
    const isSoundboard = canonical === "Soundboard";
    const isCamera = canonical === "Camera";
    const isScreenShare = canonical === "Screen Share";

    const hasColorfulInactive = Boolean(cfg.colorfulInActiveButton);
    const baseColor = cfg.colorOff || "#000000";
    const alphaVal = Math.round(((cfg.opacityOff ?? 22) / 100) * 255).toString(16).padStart(2, "0");
    const previewBg = hasColorfulInactive
        ? `${baseColor.slice(0, 7)}${alphaVal}`
        : undefined;
    const previewRadius = cfg.radiusOff != null
        ? `${cfg.radiusOff}px`
        : (cfg.radius != null ? `${cfg.radius}px` : undefined);

    return (
        <div
            className="vc-pl-custom-btn-wrapper"
            onClick={() => handleOpenSubModal(item)}
            onMouseEnter={() => onHover(item.label)}
            onMouseLeave={onUnhover}
            title={`Customize ${item.label}`}
            style={{
                borderRadius: previewRadius,
            }}
        >
            <div
                className="icon-color-fix vc-pl-custom-btn-preview"
                style={{
                    backgroundColor: previewBg,
                    borderRadius: previewRadius,
                }}
            >
                {isActivity && (
                    <ActivityIcon width={20} height={20} size="smmd" />
                )}
                {isSoundboard && (
                    <SoundboardIcon width={20} height={20} size="smmd" />
                )}
                {isScreenShare && (
                    <ScreenOffIcon width={20} height={20} size="smmd" />
                )}
                {isCamera && (
                    <CameraIcon width={20} height={20} size="smmd" />
                )}
                {isTogglePluginPanel && (
                    <CollapseOffIcon width={20} height={20} size="smmd" />
                )}
                {isMute && (
                    <MuteOffIcon width={20} height={20} size="smmd" />
                )}
                {isInputOptions && (
                    <CollapseIcon width={12} height={12} size="smmd" />
                )}
                {isDeafen && (
                    <DeafenOffIcon width={20} height={20} size="smmd" />
                )}
                {isOutputOptions && (
                    <CollapseIcon width={12} height={12} size="smmd" />
                )}
                {isUserSettings && (
                    <SettingsIcon width={20} height={20} size="smmd" />
                )}
                {!isTogglePluginPanel && !isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isCamera && !isScreenShare && !isSoundboard && !isActivity && !isUserSettings && (
                    <SvgPreview icon={item.iconHTML} enabled={true} />
                )}
            </div>

            <div
                className="icon-color-fix vc-pl-custom-btn-settings"
                style={{
                    borderRadius: previewRadius,
                }}
            >
                <SettingsIcon width={20} height={20} size="smmd" className="vc-pl-custom-btn-settings-icon" />
            </div>
        </div>
    );
}

function SettingsModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [items, setItems] = React.useState<BtnItem[]>(() => getBtnItems());
    const [hoveredLabel, setHoveredLabel] = React.useState<string | null>(null);

    let hasCallButtons = false;

    React.useEffect(() => {
        const detected = getBtnItems();
        if (detected.length !== items.length) {
            setItems(detected);
        }
    }, [items.length]);

    const handleOpenSubModal = (item: BtnItem) => {
        openModalLazy(async () => (props: RenderModalProps) => (
            <SettingModal
                modalProps={{
                    ...props,
                    onClose: () => {
                        props.onClose();
                        setItems(getBtnItems());
                        forceUpdate();
                    },
                }}
                label={item.label}
                icon={{ __html: item.iconHTML }}
            />
        ));
    };

    const customizableItems = (items ?? []).filter(item =>
        !getBtnCfg(item.id).hidden
    );

    const btnCount = customizableItems.length;
    const modalSize =
        btnCount <= 4
            ? "sm"
            : btnCount <= 7
                ? "md"
                : btnCount <= 9
                    ? "lg"
                    : "xl";

    return (
        <Modal
            title={<BaseText size="sm" color="text-muted">Button customization</BaseText>}
            {...modalProps}
            size={modalSize}
            actionBarInput={
                <div
                    style={{
                        display: "flex",
                        justifyContent: "flex-end",
                        width: "100%",
                        marginTop: "var(--custom-modal-padding-md, 16px)",
                    }}
                >
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={() => modalProps.onClose()}
                    >
                        Done
                    </Button>
                </div>
            }
        >
            <div style={{ width: "100%" }}>
                {customizableItems.length === 0 ? (
                    <div style={{ padding: "24px 16px", textAlign: "center" }}>
                        <BaseText size="sm" color="text-muted">
                            No buttons detected or all buttons are hidden. Open this tab again once buttons load.
                        </BaseText>
                    </div>
                ) : (
                    <Card>
                        <div style={{
                            display: "flex",
                            justifyContent: "space-between",
                        }}>
                            <div className="deracul-scrollbar" style={{
                                width: "100%",
                                display: "flex",
                                flexDirection: "row",
                                gap: "12px",
                                overflowX: "auto",
                                alignItems: "center",
                                padding: "4px 8px",
                            }}>
                                <div className="deracul-scrollbar" style={{
                                    display: "flex",
                                    flexDirection: "row",
                                    gap: "12px",
                                    overflowX: "auto",
                                    minWidth: "fit-content",
                                    alignItems: "center",
                                    padding: "4px 8px",
                                }}>
                                    {items.map(item => {
                                        const cfg = getBtnCfg(item.id);
                                        const canonical = getCanonicalLabel(item.label);
                                        const isMute = canonical === "Mute";
                                        const isInputOptions = canonical === "Input Options";
                                        const isDeafen = canonical === "Deafen";
                                        const isOutputOptions = canonical === "Output Options";
                                        const isUserSettings = canonical === "User Settings";
                                        const isActivity = canonical === "Activity";
                                        const isSoundboard = canonical === "Soundboard";
                                        const isCamera = canonical === "Camera";
                                        const isScreenShare = canonical === "Screen Share";
                                        const isTogglePluginPanel = canonical === "Toggle Plugin Panel";

                                        if (isCamera || isScreenShare || isActivity || isSoundboard) {
                                            hasCallButtons = true;
                                            return;
                                        }

                                        if (isTogglePluginPanel || isMute || isInputOptions || isDeafen || isOutputOptions || isUserSettings || cfg.hidden) { return; }

                                        return (
                                            <CustomizationRowButton
                                                key={item.id}
                                                item={item}
                                                handleOpenSubModal={handleOpenSubModal}
                                                onHover={setHoveredLabel}
                                                onUnhover={() => setHoveredLabel(null)}
                                            />
                                        );
                                    })}
                                </div>

                                {hasCallButtons && (
                                    <>
                                        <div
                                            style={{
                                                height: "100%",
                                                minWidth: "2px",
                                                borderRadius: "2px",
                                                backgroundColor: "var(--border-subtle)",
                                                marginLeft: "14px",
                                                marginRight: "14px",
                                            }}
                                        />

                                        <div className="deracul-scrollbar" style={{
                                            display: "flex",
                                            flexDirection: "row",
                                            gap: "12px",
                                            overflowX: "auto",
                                            minWidth: "fit-content",
                                            alignItems: "center",
                                            padding: "4px 8px",
                                        }}>
                                            {items.map(item => {
                                                const canonical = getCanonicalLabel(item.label);
                                                const isActivity = canonical === "Activity";
                                                const isSoundboard = canonical === "Soundboard";
                                                const isCamera = canonical === "Camera";
                                                const isScreenShare = canonical === "Screen Share";

                                                if (!isCamera && !isScreenShare && !isActivity && !isSoundboard) { return; }

                                                return (
                                                    <CustomizationRowButton
                                                        key={item.id}
                                                        item={item}
                                                        handleOpenSubModal={handleOpenSubModal}
                                                        onHover={setHoveredLabel}
                                                        onUnhover={() => setHoveredLabel(null)}
                                                    />
                                                );
                                            })}
                                        </div>
                                    </>
                                )}

                                <div
                                    style={{
                                        height: "100%",
                                        minWidth: "2px",
                                        borderRadius: "2px",
                                        backgroundColor: "var(--border-subtle)",
                                        marginLeft: "14px",
                                        marginRight: "14px",
                                    }}
                                />

                                <div className="deracul-scrollbar" style={{
                                    display: "flex",
                                    flexDirection: "row",
                                    gap: "12px",
                                    overflowX: "auto",
                                    minWidth: "fit-content",
                                    alignItems: "center",
                                    padding: "4px 8px",
                                }}>
                                    {items.map(item => {
                                        const canonical = getCanonicalLabel(item.label);
                                        const isMute = canonical === "Mute";
                                        const isInputOptions = canonical === "Input Options";
                                        const isDeafen = canonical === "Deafen";
                                        const isOutputOptions = canonical === "Output Options";
                                        const isUserSettings = canonical === "User Settings";
                                        const isTogglePluginPanel = canonical === "Toggle Plugin Panel";

                                        if (!isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isUserSettings && !isTogglePluginPanel) { return; }

                                        return (
                                            <CustomizationRowButton
                                                key={item.id}
                                                item={item}
                                                handleOpenSubModal={handleOpenSubModal}
                                                onHover={setHoveredLabel}
                                                onUnhover={() => setHoveredLabel(null)}
                                            />
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        <div
                            style={{
                                marginTop: "12px",
                                minHeight: "22px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                textAlign: "center",
                            }}
                        >
                            <BaseText
                                size="sm"
                                color={hoveredLabel ? "text-default" : "text-muted"}
                                style={{
                                    transition: "all 0.15s ease",
                                    fontWeight: hoveredLabel ? "600" : "400",
                                }}
                            >
                                {hoveredLabel ? `Customize: ${hoveredLabel}` : "Hover over a button to customize"}
                            </BaseText>
                        </div>
                    </Card>
                )}
            </div>
        </Modal>
    );
}

function SettingModalItem({
    item,
    label,
    icon,
    modalProps,
    resetDefaults,
    forceUpdate
}: {
    item: BtnItem;
    label: any;
    icon?: any;
    modalProps: RenderModalProps;
    resetDefaults: (arg: { id: any; }) => void;
    forceUpdate: () => void;
}) {
    const { callButtonStylingCamera, callButtonStylingScreenShare, callButtonStylingActivity, callButtonStylingSoundboard } = settings.store;
    const cfg = getBtnCfg(item.id);
    const canonical = getCanonicalLabel(item.label);
    const isUserSettings = canonical === "User Settings";
    const isPanelLayout = canonical === "Panel Layout";
    const isActivity = canonical === "Activity";
    const isSoundboard = canonical === "Soundboard";
    const isCamera = canonical === "Camera";
    const isScreenShare = canonical === "Screen Share";
    const isTogglePluginPanel = canonical === "Toggle Plugin Panel";
    const isMute = canonical === "Mute";
    const isInputOptions = canonical === "Input Options";
    const isDeafen = canonical === "Deafen";
    const isOutputOptions = canonical === "Output Options";
    const defaultPreviewOnClasses = "buttonPreview previewButtonOn icon-color-fix button__201d5 lookBlank__201d5";
    const defaultPreviewOffClasses = "buttonPreview previewButtonOff icon-color-fix";

    const [targetSize, setTargetSize] = React.useState(() => {
        const size = `${settings.store.buttonContainerSize ?? 36}px`;
        return { width: size, height: size };
    });
    const [{ customNameplateNeutral, customNameplateNeutralHovered }, setNameplateVars] = React.useState<{
        customNameplateNeutral: string | null;
        customNameplateNeutralHovered: string | null;
    }>({
        customNameplateNeutral: null,
        customNameplateNeutralHovered: null,
    });

    React.useLayoutEffect(() => {
        let targetEl: Element | null = null;

        if (typeof label === "string") {
            targetEl =
                document.querySelector(`${S.panelContainer} [data-deracul-label="${label}"]`) ||
                document.querySelector(`${S.panelContainer} ${S.panelButton}`) ||
                document.querySelector(S.panelButton);
        } else if (label && "current" in label) {
            targetEl = (label as React.RefObject<Element>).current;
        } else if (label instanceof Element) {
            targetEl = label;
        } else {
            targetEl =
                document.querySelector(`${S.panelContainer} ${S.panelButton}`) ||
                document.querySelector(S.panelButton);
        }

        if (!targetEl) return;

        const computed = getComputedStyle(targetEl);
        const neutral = computed.getPropertyValue("--custom-nameplate-neutral").trim();
        const neutralHovered = computed.getPropertyValue("--custom-nameplate-neutral-hovered").trim();

        setNameplateVars({
            customNameplateNeutral: neutral || null,
            customNameplateNeutralHovered: neutralHovered || null,
        });

        if (!label) return;

        const buttonEl = document.querySelector<HTMLElement>(
            `${S.panelContainer} [data-deracul-label="${canonical}"]`
        ) || document.querySelector<HTMLElement>(
            `${S.panelContainer} ${S.panelButton}[data-deracul-label="${canonical}"]`
        ) || document.querySelector<HTMLElement>(
            `${S.callControls} ${S.callButton}[data-deracul-label="${canonical}"]`
        ) || document.querySelector<HTMLElement>(
            `${S.callControls} [data-deracul-label="${canonical}"] ${S.callButton}`
        );

        if (!buttonEl) return;

        const updateSize = () => {
            const rect = buttonEl.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                setTargetSize({
                    width: `${rect.width}px`,
                    height: `${rect.height}px`,
                });
            }
        };

        updateSize();

        const observer = new ResizeObserver(updateSize);
        observer.observe(buttonEl);

        return () => observer.disconnect();
    }, [label]);

    const isModified =
        (cfg.color !== undefined && cfg.color !== "#5865f2") ||
        (cfg.opacity !== undefined && cfg.opacity !== 100) ||
        (cfg.radius !== undefined && cfg.radius !== 10) ||
        (cfg.colorOff !== undefined && cfg.colorOff !== "#000000") ||
        (cfg.opacityOff !== undefined && cfg.opacityOff !== 22) ||
        (cfg.radiusOff !== undefined && cfg.radiusOff !== 10) ||
        (cfg.colorfulActiveButton !== undefined && cfg.colorfulActiveButton !== false) ||
        (cfg.colorfulInActiveButton !== undefined && cfg.colorfulInActiveButton !== false) ||
        (cfg.keybind !== null);

    return (
        <Modal
            title={<BaseText size="sm" weight="medium" color="text-default">{item.label}</BaseText>}
            actionBarInput={
                <div style={{ display: "flex", justifyContent: isModified ? "space-between" : "flex-end", width: "100%", alignItems: "center" }}>
                    {isModified ? (
                        <Button
                            variant="secondary"
                            style={{ backgroundColor: "#174b71", color: "#fff" }}
                            onClick={() => resetDefaults({ id: item.id })}
                        >
                            Reset to Defaults
                        </Button>
                    ) : <div />}
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={() => modalProps.onClose()}
                    >
                        Done
                    </Button>
                </div>
            }
            {...modalProps}
            size="xl"
        >
            <div style={{ display: "flex", flexDirection: "row-reverse", gap: "24px", height: `${MODAL_BODY_HEIGHT}px` }}>
                <div className="deracul-scrollbar" style={{ flex: 1, height: "100%", overflowY: "auto", paddingRight: "4px" }}>
                    <Flex flexDirection="column" gap={16}>
                        {isTogglePluginPanel && (
                            <>
                                <FormSwitch title="Show Drawer Label" description="Show a label next to the plugin drawer toggle so it's clear what the arrow opens." value={settings.store.showDrawerLabel} onChange={v => {
                                    settings.store.showDrawerLabel = v;
                                    forceUpdate();
                                }} />
                                <Flex flexDirection="column" gap={8} style={{ width: "100%", marginBottom: "16px" }}>
                                    <BaseText size="md" weight="medium" color="text-default">Drawer Label Symbol</BaseText>
                                    <input
                                        value={settings.store.drawerLabelText}
                                        onChange={e => {
                                            settings.store.drawerLabelText = e.target.value;
                                            forceUpdate();
                                        }}
                                        placeholder="P"
                                        spellCheck={false}
                                        style={{
                                            height: "28px", padding: "0 8px", borderRadius: "6px",
                                            border: "1px solid var(--background-modifier-accent, var(--border-muted))",
                                            background: "var(--background-secondary-alt, var(--background-mod-subtle))",
                                            color: "var(--text-default)", fontSize: "12px",
                                        }}
                                    />
                                    {([
                                        { key: "drawerImageShown", title: "Icon Image (Panel Shown)" },
                                        { key: "drawerImageHidden", title: "Icon Image (Panel Hidden)" },
                                    ] as const).map(({ key, title }) => (
                                        <Flex key={key} flexDirection="column" gap={8}>
                                            <BaseText size="md" weight="medium" color="text-default">{title}</BaseText>
                                            <Flex alignItems="center" gap={8}>
                                                {settings.store[key] && <img src={settings.store[key]} alt="" style={{ width: "28px", height: "28px", objectFit: "contain", borderRadius: "6px" }} />}
                                                <Button
                                                    size="small"
                                                    variant="secondary"
                                                    onClick={async () => {
                                                        const dataUrl = await pickDrawerImage();
                                                        if (dataUrl) {
                                                            settings.store[key] = dataUrl;
                                                            forceUpdate();
                                                        }
                                                    }}
                                                >
                                                    {settings.store[key] ? "Replace Image" : "Upload Image"}
                                                </Button>
                                                {settings.store[key] && (
                                                    <Button
                                                        size="small"
                                                        variant="secondary"
                                                        onClick={() => {
                                                            settings.store[key] = "";
                                                            forceUpdate();
                                                        }}
                                                    >
                                                        Remove Image
                                                    </Button>
                                                )}
                                            </Flex>
                                        </Flex>
                                    ))}
                                </Flex>
                            </>
                        )}
                        {!isUserSettings && !isPanelLayout && !isActivity && !isSoundboard && (
                            <>
                                <FormSwitch title={"Colorful InActive button"} description={isMute || isDeafen ? "Enable a colorful background when enabled" : "Enable a colorful background when disabled"} value={cfg.colorfulInActiveButton ?? false} onChange={v => {
                                    setBtnCfg(item.id, { colorfulInActiveButton: v });
                                    apply(); forceUpdate();
                                }} />
                                {cfg.colorfulInActiveButton && (
                                    <div style={{ marginBottom: "16px" }}>
                                        <Card>
                                            <div style={{ display: "grid", gap: "8px" }}>
                                                <ColorRow
                                                    label="Background color"
                                                    value={cfg.colorOff ?? "#000000"}
                                                    onChange={e => {
                                                        setBtnCfg(item.id, { colorOff: e });
                                                        apply();
                                                    }}
                                                    onBlur={() => forceUpdate()}
                                                    preset="#000000"
                                                />
                                                <SliderRow
                                                    label="Opacity"
                                                    min={0}
                                                    max={100}
                                                    value={cfg.opacityOff ?? 22}
                                                    onChange={v => {
                                                        setBtnCfg(item.id, { opacityOff: Number(Math.round(v)) });
                                                        apply(); forceUpdate();
                                                    }}
                                                    unit="%"
                                                />
                                                <SliderRow
                                                    label="Radius"
                                                    min={0}
                                                    max={20}
                                                    value={cfg.radiusOff ?? 10}
                                                    onChange={v => {
                                                        setBtnCfg(item.id, { radiusOff: Number(Math.round(v)) });
                                                        apply(); forceUpdate();
                                                    }}
                                                    unit="px"
                                                />
                                            </div>
                                        </Card>
                                    </div>
                                )}
                            </>
                        )}
                        <FormSwitch title={(isUserSettings || isPanelLayout || isActivity || isSoundboard) ? "Colorful button" : "Colorful active button"} description={(isUserSettings || isPanelLayout || isActivity || isSoundboard) ? "Enable a colorful background" : "Enable a colorful background when enabled"} value={cfg.colorfulActiveButton ?? false} onChange={v => {
                            setBtnCfg(item.id, { colorfulActiveButton: v });
                            apply(); forceUpdate();
                        }} hideBorder={!cfg.colorfulActiveButton} />
                        {cfg.colorfulActiveButton && (
                            <Card>
                                <div style={{ display: "grid", gap: "8px" }}>
                                    <ColorRow
                                        label="Background color"
                                        value={cfg.color ?? "#5865f2"}
                                        onChange={e => {
                                            setBtnCfg(item.id, { color: e });
                                            apply();
                                        }}
                                        onBlur={() => forceUpdate()}
                                        preset="#5865f2"
                                    />
                                    <SliderRow
                                        label="Opacity"
                                        min={0}
                                        max={100}
                                        value={cfg.opacity ?? 100}
                                        onChange={v => {
                                            setBtnCfg(item.id, { opacity: Number(Math.round(v)) });
                                            apply(); forceUpdate();
                                        }}
                                        unit="%"
                                    />
                                    <SliderRow
                                        label="Radius"
                                        min={0}
                                        max={20}
                                        value={cfg.radius ?? 10}
                                        onChange={v => {
                                            setBtnCfg(item.id, { radius: Number(Math.round(v)) });
                                            apply(); forceUpdate();
                                        }}
                                        unit="px"
                                    />
                                </div>
                            </Card>
                        )}
                    </Flex>
                </div>

                <div style={{ flexShrink: 0, borderRight: "1px solid rgba(255, 255, 255, 0.08)", padding: "12px 20px 12px 12px", display: "flex", alignItems: "center" }}>
                    <Flex flexDirection="column" alignItems="center" gap={16} className="previewButtonContainer">
                        {!isPanelLayout && !isUserSettings && !isActivity && !isSoundboard && (
                            <Flex flexDirection="column" alignItems="center" gap={8}>
                                <BaseText size="xs" color="text-muted">OFF State</BaseText>
                                <button
                                    className={!isTogglePluginPanel && !isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isCamera && !isScreenShare ? `${defaultPreviewOffClasses} plateMuted__67645` : ((isCamera && !callButtonStylingCamera) || (isScreenShare && !callButtonStylingScreenShare) || (isSoundboard && !callButtonStylingSoundboard) || (isActivity && !callButtonStylingActivity)) ? `${defaultPreviewOffClasses} call-button-style` : defaultPreviewOffClasses}
                                    data-deracul-label={cfg.label}
                                    style={{
                                        "--custom-nameplate-neutral-hovered": customNameplateNeutralHovered,
                                        "--custom-nameplate-neutral": customNameplateNeutral,
                                        width: targetSize.width,
                                        minWidth: "fit-content",
                                        height: targetSize.height,
                                        borderRadius: "8px",
                                        background:  "transparent",
                                        color:  "var(--vc-plugin-icon-color, var(--interactive-normal, var(--header-secondary)))",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        userSelect: "none",
                                        transition: "none"
                                    } as React.CSSProperties}
                                >
                                    {isActivity && (
                                        <ActivityIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isSoundboard && (
                                        <SoundboardIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isScreenShare && (
                                        <ScreenOffIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isCamera && (
                                        <CameraOffIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isTogglePluginPanel && (settings.store.drawerImageShown
                                        ? <img src={settings.store.drawerImageShown} alt="" style={{ width: "20px", height: "20px", objectFit: "contain", flexShrink: 0 }} />
                                        : <CollapseOffIcon width={20} height={20} size="smmd" style={{ flexShrink: 0 }} />)}
                                    {isTogglePluginPanel && settings.store.showDrawerLabel && (
                                        <span className="vc-drawer-label" style={{ marginLeft: "6px" }}>{settings.store.drawerLabelText || "P"}</span>
                                    )}
                                    {isMute && (
                                        <MuteOffIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isInputOptions && (
                                        <CollapseIcon width={12} height={12} size="smmd" style={{ flexShrink: 0 }} />
                                    )}
                                    {isDeafen && (
                                        <DeafenOffIcon width={20} height={20} size="smmd" />
                                    )}
                                    {isOutputOptions && (
                                        <CollapseIcon width={12} height={12} size="smmd" style={{ flexShrink: 0 }} />
                                    )}
                                    {isUserSettings && (
                                        <SettingsIcon width={20} height={20} size="smmd" />
                                    )}
                                    {!isTogglePluginPanel && !isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isCamera && !isScreenShare && !isSoundboard && !isActivity && !isUserSettings && (
                                        <SvgPreview icon={icon} enabled={false} />
                                    )}
                                </button>
                            </Flex>
                        )}

                        <Flex flexDirection="column" alignItems="center" gap={8}>
                            {!isPanelLayout && !isUserSettings && !isActivity && !isSoundboard && (
                                <BaseText size="xs" color="text-muted">ON State</BaseText>
                            )}
                            <button
                                className={(isMute || isDeafen) ? `${defaultPreviewOnClasses} plateMuted__67645` : (isScreenShare || isCamera) ? `${defaultPreviewOnClasses} background-color-green${((isCamera && !callButtonStylingCamera) || (isScreenShare && !callButtonStylingScreenShare) || (isSoundboard && !callButtonStylingSoundboard) || (isActivity && !callButtonStylingActivity)) ? " call-button-style" : " "}` : defaultPreviewOnClasses}
                                data-deracul-label={cfg.label}
                                style={{
                                    "--custom-nameplate-neutral-hovered": customNameplateNeutralHovered,
                                    "--custom-nameplate-neutral": customNameplateNeutral,
                                    width: targetSize.width,
                                    minWidth: "fit-content",
                                    height: targetSize.height,
                                    borderRadius: "8px",
                                    background:  "transparent",
                                    color: "var(--vc-plugin-icon-color, var(--interactive-normal, var(--header-secondary)))",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    userSelect: "none",
                                    transition: "none"
                                } as React.CSSProperties}
                            >
                                {isActivity && (
                                    <ActivityIcon width={20} height={20} size="smmd" />
                                )}
                                {isSoundboard && (
                                    <SoundboardIcon width={20} height={20} size="smmd" />
                                )}
                                {isScreenShare && (
                                    <ScreenIcon width={20} height={20} size="smmd" className={cfg.colorfulActiveButton ? "icon-color-fix" : "icon-color-fix icon-color-green"} />
                                )}
                                {isCamera && (
                                    <CameraIcon width={20} height={20} size="smmd" className={cfg.colorfulActiveButton ? "icon-color-fix" : "icon-color-fix icon-color-green"} />
                                )}
                                {isUserSettings && (
                                    <SettingsIcon width={20} height={20} size="smmd" />
                                )}
                                {isTogglePluginPanel && (settings.store.drawerImageHidden
                                    ? <img src={settings.store.drawerImageHidden} alt="" style={{ width: "20px", height: "20px", objectFit: "contain", flexShrink: 0 }} />
                                    : <CollapseIcon width={20} height={20} size="smmd" style={{ flexShrink: 0 }} />)}
                                {isTogglePluginPanel && settings.store.showDrawerLabel && (
                                    <span className="vc-drawer-label" style={{ marginLeft: "6px" }}>{settings.store.drawerLabelText || "P"}</span>
                                )}
                                {isMute && (
                                    <MuteOffIcon width={20} height={20} size="smmd" />
                                )}
                                {isInputOptions && (
                                    <CollapseOffIcon width={12} height={12} size="smmd" style={{ flexShrink: 0 }} />
                                )}
                                {isDeafen && (
                                    <DeafenOffIcon width={20} height={20} size="smmd" />
                                )}
                                {isOutputOptions && (
                                    <CollapseOffIcon width={12} height={12} size="smmd" style={{ flexShrink: 0 }} />
                                )}
                                {!isTogglePluginPanel && !isMute && !isInputOptions && !isDeafen && !isOutputOptions && !isCamera && !isScreenShare && !isSoundboard && !isActivity && !isUserSettings && (
                                    <SvgPreview icon={icon} enabled={true} />
                                )}
                            </button>
                        </Flex>
                    </Flex>
                </div>
            </div>

        </Modal>
    );
}

function SettingModal({ modalProps, label, icon }: { modalProps: RenderModalProps; label: any; icon?: any; }) {
    const [listeningId, setListeningId] = React.useState<string | null>(null);
    const [items] = React.useState<BtnItem[]>(getBtnItems());
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [, setResetKey] = React.useState(0);

    function resetDefaults({ id }: { id: any; }) {
        setBtnCfg(id, {
            color: "#5865f2",
            opacity: 100,
            radius: 10,
            colorOff: "#000000",
            opacityOff: 22,
            radiusOff: 10,
            colorfulActiveButton: false,
            colorfulInActiveButton: false,
        });

        setResetKey(prev => prev + 1);
        apply();
        forceUpdate();
    }

    React.useEffect(() => {
        if (!listeningId) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();

            if (e.key === "Escape") {
                setListeningId(null);
                return;
            }

            if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) {
                return;
            }

            const keys: string[] = [];
            if (e.ctrlKey) keys.push("Ctrl");
            if (e.altKey) keys.push("Alt");
            if (e.shiftKey) keys.push("Shift");
            if (e.metaKey) keys.push("Meta");

            keys.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
            const keybind = keys.join("+");

            setBtnCfg(listeningId, { keybind });
            apply();
            forceUpdate();
            setListeningId(null);
        };

        window.addEventListener("keydown", handleKeyDown, true);
        return () => {
            window.removeEventListener("keydown", handleKeyDown, true);
        };
    }, [listeningId]);

    const filteredItems = items.filter(item => item.label === label);

    return (
        <>
            {filteredItems.map(item => (
                <SettingModalItem
                    key={item.id}
                    item={item}
                    label={label}
                    icon={icon}
                    modalProps={modalProps}
                    resetDefaults={resetDefaults}
                    forceUpdate={forceUpdate}
                />
            ))}
        </>
    );
}

function pickDrawerImage(): Promise<string | null> {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) return resolve(null);
            const reader = new FileReader();
            reader.onerror = () => resolve(null);
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => resolve(null);
                img.onload = () => {
                    const max = 64;
                    const ratio = Math.min(1, max / Math.max(img.width, img.height));
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.max(1, Math.round(img.width * ratio));
                    canvas.height = Math.max(1, Math.round(img.height * ratio));
                    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL("image/png"));
                };
                img.src = reader.result as string;
            };
            reader.readAsDataURL(file);
        };
        input.click();
    });
}

function PanelLayoutModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);
    const [tab, setTab] = React.useState<Tab>("panel");
    const [resetKey, setResetKey] = React.useState(0);

    function set<K extends keyof typeof settings.store>(key: K, val: (typeof settings.store)[K]) {
        settings.store[key] = val;
        try {
            const plPlain = getPanelLayoutPlainSettings();
            plPlain[key] = val;
            SettingsStore.markAsChanged();
        } catch {
        }
        apply(); forceUpdate();
    }

    const s = settings.store;

    const tabsList: { id: Tab; label: string; }[] = [
        { id: "panel", label: "Panel" },
        { id: "call", label: "Call Bar" },
        { id: "style", label: "Style" },
        { id: "colors", label: "Colors" },
        { id: "drag", label: "Buttons" },
        { id: "modules", label: "Modules" },
    ];

    function resetDefaults() {
        for (const [name, item] of Object.entries(settings.def)) {
            const entry = item as any;
            let defaultValue;

            if (Array.isArray(entry.options)) {
                const defaultOption = entry.options.find((o: any) => o.default);
                if (!defaultOption) continue;
                defaultValue = defaultOption.value;
            } else if ("default" in entry) {
                defaultValue = entry.default;
            } else {
                continue;
            }

            set(name as keyof typeof settings.store, defaultValue);
        }

        for (const item of getBtnItems()) {
            const { id } = item;
            const cfg = getBtnCfg(id);

            for (const partner of cfg?.linkedTo ?? []) {
                toggleGroupLink(id, partner, false);
            }

            setBtnCfg(id, {
                keybind: null,
                linkedTo: [],
                hidden: undefined,
                order: undefined,
            });
        }

        setResetKey(prev => prev + 1);
    }

    return (
        <Modal title={
            <>
                <Flex gap={12} alignItems="center" style={{ width: "100%", paddingRight: "36px" }}>
                    <div style={{
                        display: "flex", alignItems: "center", justifyContent: "center",
                        width: "40px", height: "40px", borderRadius: "12px",
                        background: "linear-gradient(160deg, color-mix(in srgb, var(--brand-experiment, var(--background-brand)) 100%, white 12%), var(--brand-experiment, var(--background-brand)))",
                        color: "white",
                    }}>
                        <PanelLayoutIcon />
                    </div>
                    <div style={{ flex: 1 }}>
                        <BaseText size="lg" weight="semibold" color="text-strong" tag="h1">
                            Panel Layout
                        </BaseText>
                        <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px", marginTop: "2px" }}>
                            Customize the layout, style, and visibility of panel and call buttons.
                        </Paragraph>
                    </div>
                </Flex>

                <Flex gap={4} style={{ marginTop: "24px", borderBottom: "1px solid var(--background-modifier-accent, var(--border-muted))", width: "100%" }}>
                    {tabsList.map(t => {
                        const Icon = TAB_ICONS[t.id];
                        const active = tab === t.id;
                        return (
                            <div
                                key={t.id}
                                onClick={() => setTab(t.id)}
                                className={`vc-pl-subtab ${active ? "active" : ""}`}
                            >
                                <span style={{ display: "flex", color: active ? "var(--brand-experiment, var(--background-brand))" : "var(--text-muted)", transition: "color 0.15s ease" }}>
                                    <Icon />
                                </span>
                                <BaseText size="md" weight={active ? "semibold" : "medium"} color={active ? "text-strong" : "text-muted"}>
                                    {t.label}
                                </BaseText>
                            </div>
                        );
                    })}
                </Flex>
            </>}
            actionBarInput={
                <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={resetDefaults}
                    >
                        Reset to Defaults
                    </Button>
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={() => modalProps.onClose()}
                    >
                        Done
                    </Button>
                </div>
            }
            {...modalProps}
            size="xl"
        >
            <div className="deracul-scrollbar" style={{ height: `${MODAL_BODY_HEIGHT}px`, overflowY: "auto", paddingRight: "4px" }}>
                <Flex flexDirection="column" gap={16}>
                    {tab === "panel" && <>
                        <SectionHeading>Layout Structure</SectionHeading>
                        <Card variant="primary">
                            <FormSwitch title="Plugins Collapsed" description="Collapse/hide the plugin buttons panel row." value={s.pluginsCollapsed} onChange={v => set("pluginsCollapsed", v)} disabled={!s.userPanelLayout.startsWith("split_")} />
                            <Dropdown label="User Panel Alignment" options={PANEL_LAYOUTS} value={s.userPanelLayout} onChange={v => set("userPanelLayout", v)} />
                        </Card>

                        <SectionHeading>Component Dimensions</SectionHeading>
                        <Card variant="primary">
                            <SliderRow label="Button Box Size" value={s.buttonContainerSize} min={24} max={48} onChange={v => set("buttonContainerSize", Math.round(v))} resetKey={resetKey} />
                            <SliderRow label="Vector Icon Size" value={s.iconSize} min={12} max={28} onChange={v => set("iconSize", Math.round(v))} resetKey={resetKey} />
                            <SliderRow label="Margin / Gap" value={s.buttonGap} min={0} max={12} onChange={v => set("buttonGap", Math.round(v))} resetKey={resetKey} />
                            <SliderRow label="Idle Opacity" value={s.panelOpacity} min={10} max={100} unit="%" onChange={v => set("panelOpacity", Math.round(v))} resetKey={resetKey} />
                        </Card>

                        <SectionHeading>Extra Features</SectionHeading>
                        <Card variant="primary">
                            <FormSwitch title="Lock Button Position" description="Prevents Mute, Deafen, and Settings buttons from dropping down to a new row when you have a long status or share screen." value={s.lockButtonPosition} onChange={v => set("lockButtonPosition", v)} />
                            <FormSwitch title="Hide line" description="Hide the line between user and buttons" value={s.hideLine} onChange={v => set("hideLine", v)} />
                            <FormSwitch title="Fix Profile Nameplate" description="Fixes the rounding of the profile nameplate" value={s.fixProfileNameplate} onChange={v => set("fixProfileNameplate", v)} />
                            <FormSwitch title="Show User And Status" description="Show the user and the status at the same time" value={s.showUserAndStatus} onChange={v => set("showUserAndStatus", v)} hideBorder />
                        </Card>
                    </>}

                    {tab === "call" && <>
                        <SectionHeading>Action Bar Layout</SectionHeading>
                        <Card variant="primary">
                            <Dropdown label="Call Controls Alignment" options={CALL_LAYOUTS} value={s.callControlsLayout} onChange={v => set("callControlsLayout", v)} />
                        </Card>

                        <SectionHeading>Styling</SectionHeading>
                        <Card variant="primary">
                            <FormSwitch title="Camera Button Styling" description="Style the camera button" value={s.callButtonStylingCamera ?? false} onChange={v => set("callButtonStylingCamera", v)} />
                            <FormSwitch title="Screen Share Button Styling" description="Style the screen share button" value={s.callButtonStylingScreenShare ?? false} onChange={v => set("callButtonStylingScreenShare", v)} />
                            <FormSwitch title="Activity Button Styling" description="Style the activity button" value={s.callButtonStylingActivity ?? false} onChange={v => set("callButtonStylingActivity", v)} />
                            <FormSwitch title="Soundboard Button Styling" description="Style the soundboard button" value={s.callButtonStylingSoundboard ?? false} onChange={v => set("callButtonStylingSoundboard", v)} hideBorder />
                        </Card>

                        <SectionHeading>Voice Settings</SectionHeading>
                        <Card variant="primary">
                            <FormSwitch title="Compact Mode" description="Reduces padding inside call buttons to save space." value={s.callCompact} onChange={v => set("callCompact", v)} />
                            <FormSwitch title="Hide Disconnect Button" value={s.hideDisconnect} onChange={v => set("hideDisconnect", v)} />
                            <FormSwitch title="Hide Voice Status Text" description="Removes 'Voice Connected' and channel name details." value={s.hideVoiceStatus} onChange={v => set("hideVoiceStatus", v)} />
                            <FormSwitch title="Hide Network Ping Icon" value={s.hidePingIcon} onChange={v => set("hidePingIcon", v)} hideBorder />
                        </Card>
                    </>}

                    {tab === "style" && <>
                        <SectionHeading>Aesthetics</SectionHeading>
                        <Card variant="primary">
                            <div style={{ display: "grid", gap: "8px" }}>
                                <Dropdown label="Button Base Style" options={BUTTON_STYLES} value={s.buttonStyle} onChange={v => set("buttonStyle", v)} />
                                <Dropdown label="Interaction Hover Effect" options={HOVER_EFFECTS} value={s.hoverEffect} onChange={v => set("hoverEffect", v)} />
                            </div>
                        </Card>
                    </>}

                    {tab === "colors" && <>
                        <SectionHeading>Panel Colors</SectionHeading>
                        <Card variant="primary">
                            <div style={{ display: "grid", gap: "8px" }}>
                                <ColorRow label="Panel Background Color" value={s.panelBackgroundColor} onChange={v => set("panelBackgroundColor", v)} preset="var(--background-gradient-highest, var(--background-base-low))" preset2="#242429" />
                                <SliderRow label="Background Opacity" value={s.panelBackgroundOpacity ?? 100} min={0} max={100} unit="%" onChange={v => set("panelBackgroundOpacity", Math.round(v))} resetKey={resetKey} />

                                {settings.store.hoverEffect === "glow" && <>
                                    <ColorRow label="Glow Hover Color" value={s.glowColor} onChange={v => set("glowColor", v)} preset="#ffffff" />
                                </>}
                            </div>
                        </Card>

                        <SectionHeading>Native Buttons</SectionHeading>
                        <Card variant="primary">
                            <FormSwitch title="Force Icon Color" description="Applies the icon color to Discord's native Mute, Deafen, and Settings buttons even when no custom icon color is set in TestcordHelper." value={s.forceNativeButtonColor} onChange={v => set("forceNativeButtonColor", v)} hideBorder />
                        </Card>
                    </>}

                    {tab === "drag" && <>
                        <SectionHeading>Button Order & Hotkeys & Grouping</SectionHeading>
                        <ButtonsDragTab />
                    </>}

                    {tab === "modules" && (
                        <ModulesTab
                            pluginSettings={s}
                            onOpenButtonCustomizer={() => setTab("drag")}
                            onOpenCallBarSettings={() => setTab("call")}
                        />
                    )}
                </Flex>
            </div>
        </Modal>
    );
}

// ─── Panel Button ─────────────────────────────────────────────────────────────

const PANEL_BUTTON_SETTINGS_KEYS = ["hideUserPanelButton"] as const;

function PanelLayoutButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const { hideUserPanelButton } = settings.use(PANEL_BUTTON_SETTINGS_KEYS);
    if (hideUserPanelButton) return null;

    const handleOpen = () => openModalLazy(async () => modalProps => <PanelLayoutModal modalProps={modalProps} />);

    return (
        <UserAreaButton
            tooltipText={hideTooltips ? void 0 : "Panel Layout"}
            aria-label="Panel Layout"
            icon={<PanelLayoutIcon style={{ color: iconForeground }} />}
            role="button"
            className="icon-color-fix"
            plated={nameplate != null}
            onClick={handleOpen}
        />
    );
}

const COLLAPSE_BUTTON_SETTINGS_KEYS = ["userPanelLayout", "pluginsCollapsed", "showDrawerLabel", "drawerLabelText", "drawerImageShown", "drawerImageHidden", "iconSize"] as const;

function CollapseToggleButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const { userPanelLayout, pluginsCollapsed, showDrawerLabel, drawerLabelText, drawerImageShown, drawerImageHidden, iconSize } = settings.use(COLLAPSE_BUTTON_SETTINGS_KEYS);
    if (!userPanelLayout.startsWith("split_")) return null;

    const label = pluginsCollapsed ? "Show Plugin Panel" : "Hide Plugin Panel";

    const customImage = pluginsCollapsed ? drawerImageHidden : drawerImageShown;

    const drawerIcon = (
        <>
            {customImage
                ? <img className="vc-drawer-icon-image" src={customImage} alt="" style={{ width: `${iconSize}px`, height: `${iconSize}px`, objectFit: "contain", flexShrink: 0 }} />
                : pluginsCollapsed ? <CollapseIcon style={{ color: iconForeground, flexShrink: 0 }} /> : <CollapseOffIcon style={{ color: iconForeground, flexShrink: 0 }}/>}
            {showDrawerLabel && <span className="vc-drawer-label">{drawerLabelText || "P"}</span>}
        </>
    );

    return (
        <UserAreaButton
            tooltipText={hideTooltips ? void 0 : label}
            aria-label={label}
            aria-checked={pluginsCollapsed}
            role="switch"
            className="vc-panel-collapse-button icon-color-fix"
            icon={drawerIcon}
            plated={nameplate != null}
            onClick={() => {
                settings.store.pluginsCollapsed = !settings.store.pluginsCollapsed;
            }}
        />
    );
}

// ─── Plugin ───────────────────────────────────────────────────────────────────

export default definePlugin({
    id: "PanelLayout",
    name: "PanelLayout",
    description: "Customize the layout, style, and visibility of panel and call buttons, and manage user area modules.",
    authors: [TestcordDevs.deracul, TestcordDevs.Aviv, TestcordDevs.x2b, TestcordDevs.sirphantom89],
    tags: ["Utility", "Customisation"],
    dependencies: ["UserSettingsAPI", "UserAreaAPI", "HeaderBarAPI"],
    settings,
    settingsAboutComponent: () => (
        <Button
            onClick={() => openModalLazy(async () => modalProps => <PanelLayoutModal modalProps={modalProps} />)}
            size="small"
            style={{ marginBottom: "16px" }}
        >
            Open Panel Layout Editor
        </Button>
    ),

    patches: [
        {
            find: "_handleControlPing(",
            replacement: {
                match: /(?<=_handleControlPing\(\i\)\{)\i\.\i\.supports\(\i\.\i\.NATIVE_PING\)/,
                replace: "($& && Date.now() - (this._pings.at(-1)?.time ?? 0) < 10_000)"
            }
        },
        {
            find: "#{intl::USER_PROFILE_ACCOUNT_POPOUT_BUTTON_A11Y_LABEL}",
            replacement: {
                match: /(?<=\i\.jsxs?\)\()(\i),{(?=[^}]*?userTag:\i,occluded:)/,
                replace: "$self.PanelWrapper,{VencordOriginal:$1,"
            },
        },
        ...musicControlsPatches,
        ...devBannerPatches,
        ...activityBannerPatches,
    ],

    makeDevBanner,

    LocalActivityStore,
    SelfPresenceStore,
    PresenceStore,
    RunningGameStore,

    saveRenderer,
    markRenderedInEI,
    renderStreamingGame,
    getVisibleGameOrRpc,
    renderActivityInfo,
    renderActivityIcon,

    PanelWrapper({ VencordOriginal, ...props }: any) {
        return (
            <>
                <ModulesContainer position="above" />
                <VencordOriginal {...props} />
                <ModulesContainer position="below" />
            </>
        );
    },

    userAreaButton: { icon: PanelLayoutIcon, render: PanelLayoutButton },

    async start() {
        await Promise.all([loadConfigs(), initModuleManager()]);
        addUserAreaButton("panel-collapse-toggle", CollapseToggleButton, 50);
        apply();
        startObserver();
        unsubscribeModules = subscribeModules(() => apply());
        SettingsStore.addChangeListener("plugins.TestcordHelper.userAreaButtonIconColor", apply);
        document.addEventListener("keydown", onGlobalKeydown, true);
        document.addEventListener("click", onGlobalClick, true);
    },
    stop() {
        removeUserAreaButton("panel-collapse-toggle");
        unsubscribeModules?.();
        unsubscribeModules = null;
        stopModuleManager();
        stopObserver();
        unpatchAudioParentRects();
        clearStampedAttributes();
        SettingsStore.removeChangeListener("plugins.TestcordHelper.userAreaButtonIconColor", apply);
        document.getElementById(STYLE_ID)?.remove();
        document.getElementById(CUSTOM_STYLE_ID)?.remove();
        document.removeEventListener("keydown", onGlobalKeydown, true);
        document.removeEventListener("click", onGlobalClick, true);
    }
});

export {
    initModuleManager,
    isModuleEnabled,
    registerModule,
    stopModuleManager,
    unregisterModule,
    useModules,
} from "./modules";
