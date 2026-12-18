/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { classNameToSelector } from "@utils/css";
import { Logger } from "@utils/Logger";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType } from "@utils/types";
import { filters, findCssClassesLazy, waitFor } from "@webpack";

const STYLE_ELEMENT_ID = "551041413043978242-removeGiftButton";

const logger = new Logger("NoButtonsPlugin", "#f542d7");

const ChannelTextAreaClasses = findCssClassesLazy("buttons", "buttonContainer", "channelTextArea", "button");
const ChannelClasses = findCssClassesLazy("channelTextArea", "chat", "threadSidebarOpen");
const ChannelBottomBarClasses = findCssClassesLazy("channelBottomBarArea");
const ButtonWrapperClasses = findCssClassesLazy("button", "buttonWrapper", "notificationDot");
const GiftClasses = findCssClassesLazy("giftButton");
const EmojiButtonClasses = findCssClassesLazy("emojiButton", "spriteColored", "spriteContainer");
const HeaderBarClasses = findCssClassesLazy("toolbar", "title", "upperContainer", "iconWrapper");

let waitingForTextAreaClasses = false;
let isRunning = false;
let cancelDeferredInject: (() => void) | null = null;

function cancelDeferredInjectCSS() {
    cancelDeferredInject?.();
    cancelDeferredInject = null;
}

function cssClass(classes: Record<string, string>, key: string, fallback: string): string {
    try {
        const val = classes[key];
        if (typeof val === "string" && val.length > 0) return classNameToSelector(val);
    } catch { }
    return fallback;
}

function updateState() {
    if (!isRunning) return;
    cancelDeferredInjectCSS();
    injectCSS();
}

const settings = definePluginSettings({
    hidePopoutChatButton: {
        description: "Hide the popout chat button",
        type: OptionType.BOOLEAN,
        default: false,
        onChange() { updateState(); }
    },
    hideHelpButton: {
        description: "Hide the help button",
        type: OptionType.BOOLEAN,
        default: false,
        onChange() { updateState(); }
    },
    hideGiftButton: {
        description: "Hide the gift button in the message bar",
        type: OptionType.BOOLEAN,
        default: true,
        onChange() { updateState(); }
    },
    hideBoostButton: {
        description: "Hide the boost button",
        type: OptionType.BOOLEAN,
        default: true,
        onChange() { updateState(); }
    },
    hideStickerButton: {
        description: "Hide the sticker button in the message bar",
        type: OptionType.BOOLEAN,
        default: true,
        onChange() { updateState(); }
    },
    hideGifButton: {
        description: "Hide the GIF button",
        type: OptionType.BOOLEAN,
        default: true,
        onChange() { updateState(); }
    },
    hideAppsButton: {
        description: "Hide the Apps button",
        type: OptionType.BOOLEAN,
        default: true,
        onChange() { updateState(); }
    },
    hideEmojiButton: {
        description: "Hide the emoji button in the message bar",
        type: OptionType.BOOLEAN,
        default: false,
        onChange() { updateState(); }
    }
});

interface ButtonConfigEntry {
    setting: string;
    global?: boolean;
    selectors: () => string[];
}

const BUTTON_CONFIG: ButtonConfigEntry[] = [
    {
        setting: "hidePopoutChatButton",
        global: true,
        selectors: () => [
            '[aria-label="Popout chat"]',
            '[aria-label="Pop Out"]',
            '[aria-label="Pop out"]',
            '[aria-label*="popout" i]',
            '[aria-label*="pop out" i]',
            '[aria-label*="pop-out" i]'
        ]
    },
    {
        setting: "hideHelpButton",
        global: true,
        selectors: () => [
            '[aria-label="Help"]',
            '[aria-label="Help & Support"]',
            '[aria-label="Open Help"]',
            'a[href*="support.discord.com"]'
        ]
    },
    {
        setting: "hideGiftButton",
        selectors: () => [
            '[aria-label="Give a Gift"]',
            '[aria-label="Send a gift"]',
            '[aria-label="Gift Nitro"]',
            '[aria-label="Gift"]',
            '[aria-label="Upgrade to Nitro"]',
            '[aria-label="Give Nitro"]',
            '[aria-label="Gift Nitro to a friend"]',
            '[aria-label="Nitro Gift"]',
            '[aria-label*="gift" i]',
            cssClass(GiftClasses, "giftButton", '[class*="giftButton"]'),
            '[class*="nitroGift"]',
            ".container__5287f"
        ]
    },
    {
        setting: "hideBoostButton",
        selectors: () => [
            '[aria-label="Boost this server"]',
            '[aria-label="Boost"]'
        ]
    },
    {
        setting: "hideStickerButton",
        selectors: () => [
            '[aria-label="Open sticker picker"]',
            '[aria-label="Sticker picker"]',
            '[aria-label="Stickers"]'
        ]
    },
    {
        setting: "hideGifButton",
        selectors: () => [
            '[aria-label="Open GIF picker"]',
            '[aria-label="GIF picker"]',
            '[aria-label="GIFs"]'
        ]
    },
    {
        setting: "hideAppsButton",
        selectors: () => [
            '[aria-label="Apps"]',
            '[aria-label="Launch App"]',
            '[aria-label="App Launcher"]'
        ]
    },
    {
        setting: "hideEmojiButton",
        selectors: () => [
            '[aria-label="Add Emoji"]',
            '[aria-label="Select Emoji"]',
            cssClass(EmojiButtonClasses, "emojiButton", '[class*="emojiButton"]')
        ]
    }
];

function getHideSelectors(): { chat: string[]; global: string[]; } {
    const chat: string[] = [];
    const global: string[] = [];
    for (const { setting, selectors, global: isGlobal } of BUTTON_CONFIG) {
        if (settings.store[setting]) (isGlobal ? global : chat).push(...selectors());
    }
    return { chat, global };
}

function injectCSS() {
    const existingStyle = document.getElementById(STYLE_ELEMENT_ID);

    const { chat: chatSelectors, global: globalSelectors } = getHideSelectors();
    if (chatSelectors.length === 0 && globalSelectors.length === 0) {
        existingStyle?.remove();
        return;
    }

    // Measured on a live session: emitting these rules per-selector (~115 rules, most
    // with :has()) cost ~200ms of EVERY full style recalc, which made all hover UI
    // feel laggy. Grouping into shared :is() lists and dropping :has() entirely brings
    // that down to ~60% — :has() under substring-scope ancestors was the single most
    // expensive pattern, so :has() stays banned here. No polling, no MutationObserver
    // either: everything below is static CSS, zero JS runs after injection.
    //
    // Verified live via LiveFix: Discord declares its own equal-specificity
    // display:!important rules that sit later in the cascade (and keeps appending
    // stylesheets as you navigate), so plain [aria-label] + !important randomly
    // loses and hidden buttons pop back. Every hide selector therefore gets a
    // :not(#vc-nobuttons-never) suffix: an impossible ID match that lifts each rule
    // to (1,0,0) specificity — order-proof against any class-based Discord rule,
    // with zero matching-cost impact (no :has, no tree climbing).
    //
    // Gap fix: when Discord wraps a hidden button in its own (classless) div, that
    // wrapper stays a flex item and keeps its slot. Instead of selecting the wrapper
    // via :has(), we dissolve it with display:contents. The wrapper then generates
    // no box (slot gone) while its children lay out as direct flex items, so the
    // container's own gap keeps the remaining buttons spaced exactly as before.
    const resolvedScopes = Array.from(new Set([
        cssClass(ChannelTextAreaClasses, "channelTextArea", ""),
        cssClass(ChannelClasses, "channelTextArea", ""),
        cssClass(ChannelBottomBarClasses, "channelBottomBarArea", ""),
    ].filter(Boolean)));
    const buttonsSel = cssClass(ChannelTextAreaClasses, "buttons", "");
    const buttonWrapperSel = cssClass(ButtonWrapperClasses, "buttonWrapper", '[class*="buttonWrapper"]');
    const scopeGroup = resolvedScopes.length > 1 ? `:is(${resolvedScopes.join(", ")})` : resolvedScopes[0] ?? "";

    // Never emit an ancestor `[class*=...]` on the left of a combinator: in Blink
    // that forces WholeSubtreeInvalidation across the entire DOM (~33ms per recalc).
    // If the chat textarea chunk isn't loaded yet at start(), re-inject once it loads.
    if ((!scopeGroup || !buttonsSel) && !waitingForTextAreaClasses) {
        waitingForTextAreaClasses = true;
        waitFor(filters.byClassNames("buttons", "channelTextArea"), () => {
            waitingForTextAreaClasses = false;
            if (isRunning) injectCSS();
        });
    }

    const hideStyles = "display: none !important; width: 0 !important; height: 0 !important; margin: 0 !important; padding: 0 !important; min-width: 0 !important; flex: 0 0 0 !important;";
    const cssRules: string[] = [];

    const boost = (selectorList: string[]) => selectorList.map(s => `${s}:not(#vc-nobuttons-never)`);

    const pushHideRule = (selectorList: string[]) => {
        cssRules.push(`${boost(selectorList).join(",\n")} {\n    ${hideStyles}\n}`);
    };

    if (chatSelectors.length && scopeGroup) {
        const chatGroup = `:is(${chatSelectors.join(",")})`;
        const targets = [`${scopeGroup} ${chatGroup}`];
        if (buttonsSel) {
            targets.push(`${buttonsSel} > ${chatGroup}`);
        }
        pushHideRule(targets);

        // NOTE: never anchor dissolve rules to bare [class*="buttons__"] — that substring
        // also matches the voice/user panel's buttons container, dissolving its layout,
        // and any ancestor [class*=] triggers Blink WholeSubtreeInvalidation.
        // NOTE: never dissolve .vc-chatbar-button containers: Discord's Tooltip
        // measures that exact div for positioning, and without a box it reads a
        // zero rect and parks the tooltip at the top-left corner.
        if (buttonsSel) {
            const dissolveSelectors = [
                `${scopeGroup} ${buttonsSel} > div:not(${buttonWrapperSel}):not(.vc-chatbar-button)`,
                `${scopeGroup} ${buttonsSel} > * > div:not([class])`
            ];
            cssRules.push(`${dissolveSelectors.join(",\n")} {\n    display: contents !important;\n}`);
        }
    }

    if (globalSelectors.length) {
        const toolbarSel = cssClass(HeaderBarClasses, "toolbar", "");
        const titleSel = cssClass(HeaderBarClasses, "title", "");
        pushHideRule(globalSelectors);
        // Header leftovers: plugin buttons (e.g. Popout chat) render inside a
        // span.vc-plugin-icon-button wrapper that survives the inner button being
        // hidden and keeps its toolbar slot; native buttons can sit in classless
        // toolbar wrapper divs too. Dissolve both so no gap remains.
        const headerDissolve: string[] = [];
        if (toolbarSel) headerDissolve.push(`${toolbarSel} > span.vc-plugin-icon-button`);
        if (titleSel) headerDissolve.push(`${titleSel} span.vc-plugin-icon-button`);
        if (titleSel && toolbarSel) {
            headerDissolve.push(
                `${titleSel} ${toolbarSel} > div:not([class])`,
                `${titleSel} ${toolbarSel} > * > div:not([class])`
            );
        }
        if (headerDissolve.length) {
            cssRules.push(`${headerDissolve.join(",\n")} {\n    display: contents !important;\n}`);
        }
    }

    cssRules.push(`${boost(['[id="channel-attach-THREAD"]']).join(",\n")} {\n    ${hideStyles}\n}`);

    const nextCss = cssRules.join("\n");
    if (existingStyle) {
        if (existingStyle.textContent !== nextCss) {
            existingStyle.textContent = nextCss;
        }
        return;
    }

    const style = document.createElement("style");
    style.id = STYLE_ELEMENT_ID;
    style.textContent = nextCss;
    document.head.appendChild(style);
}

export default definePlugin({
    id: "NoButtons",
    name: "NoButtons",
    description: "Removes annoying buttons that you don't need",
    tags: ["Customisation", "Appearance"],
    authors: [TestcordDevs.x2b],
    patches: [],
    settings,
    start() {
        logger.info("Plugin is starting");
        isRunning = true;
        cancelDeferredInjectCSS();
        cancelDeferredInject = runAfterFirstRender(() => {
            cancelDeferredInject = null;
            if (isRunning) injectCSS();
        }, { delayMs: 50 });
    },
    stop() {
        logger.info("Plugin is stopping");
        isRunning = false;
        cancelDeferredInjectCSS();
        const styleElement = document.getElementById(STYLE_ELEMENT_ID);
        if (styleElement) {
            styleElement.remove();
        }
    },
});
