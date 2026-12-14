/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { coreStyleRootNode } from "@api/Styles";
import { Devs } from "@utils/constants";
import { createAndAppendStyle } from "@utils/css";
import { Logger } from "@utils/Logger";
import definePlugin, { StartAt } from "@utils/types";

let observer: MutationObserver | null;
let scrollbarStyle: HTMLStyleElement | undefined;
const pendingSheets = new Set<CSSStyleSheet>();
const strippedLinkSheets = new WeakSet<CSSStyleSheet>();
const strippedStyleText = new WeakMap<HTMLStyleElement, string>();
let cleanTimer: ReturnType<typeof setTimeout> | null = null;

const logger = new Logger("FixDiscordCss");

const HAS_PSEUDO_RE = /:has\(/i;
const DESCENDANT_HAS_RE = /:has\(\s*(?![>+~])/i;

// Non-style, non-grouping CSSRule.type values that can never contain :has() rules
const SKIPPABLE_RULE_TYPES = new Set([
    2, // CHARSET_RULE
    3, // IMPORT_RULE
    5, // FONT_FACE_RULE
    6, // PAGE_RULE
    7, // KEYFRAMES_RULE
    8, // KEYFRAME_RULE
    10, // NAMESPACE_RULE
    11, // COUNTER_STYLE_RULE
]);

// Preserve Discord's tab, quest and loading indicators only when the entire
// selector can be expressed without :has(). Otherwise use the normal strip path.
function rewriteDiscordSelector(rule: CSSStyleRule, selector: string): boolean {
    let replacement: string;
    if (selector.includes(" > :not(.trailButton_")) {
        replacement = selector.replace(/:has\(\.trailButton_[\w-]+\)/g, "");
    } else if (selector.includes(".withQuestHomeHeroContent_")) {
        replacement = selector
            .replaceAll(":has(:focus-visible) a", " a:focus-visible")
            .replaceAll(":has(:focus-visible) svg", " a:focus-visible svg");
    } else if (selector.startsWith(".skeletonCell_")) {
        replacement = selector.replace(/:has\(\[data-expression-loading\]\) img$/, " img[data-expression-loading]");
    } else {
        return false;
    }

    if (HAS_PSEUDO_RE.test(replacement)) return false;
    try {
        rule.selectorText = replacement;
        return !HAS_PSEUDO_RE.test(rule.selectorText);
    } catch {
        return false;
    }
}

/* Strip remaining :has() rules from linked sheets. For inline styles, keep
   direct-child and sibling selectors. Preserve titlebar dragging in both. */
function stripSheet(sheet: CSSStyleSheet): number {
    const ownerNode = sheet.ownerNode as HTMLElement | null;
    const ownerTag = ownerNode?.tagName;
    const isStyleTag = ownerTag === "STYLE";

    if (ownerTag === "LINK") {
        if (strippedLinkSheets.has(sheet)) return 0;
    } else if (isStyleTag) {
        const styleEl = ownerNode as HTMLStyleElement;
        const text = styleEl.textContent;
        if (text && text.length > 0) {
            if (strippedStyleText.get(styleEl) === text) return 0;
            if (!HAS_PSEUDO_RE.test(text)) {
                strippedStyleText.set(styleEl, text);
                return 0;
            }
        }
    }

    let removed = 0;

    const walk = (owner: CSSStyleSheet | CSSGroupingRule, rules: CSSRuleList) => {
        for (let i = rules.length - 1; i >= 0; i--) {
            const rule = rules[i];
            const ruleType = rule.type;
            if (SKIPPABLE_RULE_TYPES.has(ruleType)) continue;

            const styleRule = rule as CSSStyleRule;
            const selector = styleRule.selectorText;
            if (typeof selector === "string" && selector.includes(":has(") && (!isStyleTag || DESCENDANT_HAS_RE.test(selector))) {
                try {
                    const { cssText } = rule;
                    // Removing these rules breaks titlebar dragging when overlays close.
                    if (cssText?.includes("app-region")) continue;
                    if (ownerTag !== "LINK" || !rewriteDiscordSelector(styleRule, selector)) {
                        owner.deleteRule(i);
                        if (IS_DEV) logger.debug("Removed :has() CSS rule", cssText);
                        removed++;
                        continue;
                    }
                } catch {
                    /* not deletable at this level, leave it */
                }
            }

            const nested = (rule as CSSGroupingRule).cssRules;
            if (nested && nested.length > 0) walk(rule as CSSGroupingRule, nested);
        }
    };

    try {
        walk(sheet, sheet.cssRules);
        if (ownerTag === "LINK") {
            strippedLinkSheets.add(sheet);
        } else if (isStyleTag) {
            const styleEl = ownerNode as HTMLStyleElement;
            const text = styleEl.textContent;
            if (text && text.length > 0) strippedStyleText.set(styleEl, text);
        }
    } catch {
        /* inaccessible or detached sheet */
    }
    return removed;
}

function cleanSheet(sheet: CSSStyleSheet) {
    pendingSheets.add(sheet);
    if (cleanTimer !== null) return;

    cleanTimer = setTimeout(() => {
        cleanTimer = null;
        const sheets = Array.from(pendingSheets);
        pendingSheets.clear();
        for (const sheet of sheets) {
            const removed = stripSheet(sheet);
            if (removed > 0) {
                logger.debug(`FixDiscordCss: removed ${removed} :has() rule(s) from a stylesheet`);
            }
        }
    }, 0);
}

function handleNode(node: Node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const element = node as HTMLElement;
    const tag = element.tagName;

    if (tag === "LINK" && (element as HTMLLinkElement).rel === "stylesheet") {
        const link = element as HTMLLinkElement;
        if (link.sheet) {
            cleanSheet(link.sheet);
        } else {
            link.addEventListener(
                "load",
                () => {
                    if (link.sheet) cleanSheet(link.sheet);
                },
                { once: true }
            );
        }
    } else if (tag === "STYLE") {
        const style = element as HTMLStyleElement;
        if (style.sheet) cleanSheet(style.sheet);
    }
}

export default definePlugin({
    id: "FixDiscordCss",
    name: "FixDiscordCss",
    description: "Fixes Discord's css lag — strips all :has() rules globally",
    authors: [Devs.Ven],
    required: true,

    startAt: StartAt.DOMContentLoaded,

    start() {
        /* Rescan every existing stylesheet once at start, time-sliced to avoid blocking the main thread */
        const sheets = Array.from(document.styleSheets);
        let totalRemoved = 0;
        let next = 0;
        const scanNext = () => {
            const sliceStart = performance.now();
            while (next < sheets.length) {
                const sheet = sheets[next++];
                try {
                    totalRemoved += stripSheet(sheet);
                } catch {
                    /* sheet may be inaccessible (cross-origin) — skip */
                }
                if (next < sheets.length && performance.now() - sliceStart >= 4) {
                    setTimeout(scanNext, 0);
                    return;
                }
            }
            if (totalRemoved > 0) {
                logger.info(
                    `FixDiscordCss: removed ${totalRemoved} :has() rule(s) from ${sheets.length} stylesheet(s)`
                );
            }
        };
        scanNext();

        observer = new MutationObserver(mutations => {
            for (const m of mutations) {
                if (m.type === "childList") {
                    if (m.target instanceof HTMLStyleElement && m.target.sheet) {
                        cleanSheet(m.target.sheet);
                    } else {
                        m.addedNodes.forEach(handleNode);
                    }
                }
            }
        });
        observer.observe(document.head, { childList: true, subtree: true });
        const vcRoot = document.querySelector("vencord-root");
        if (vcRoot) {
            // Match Floating UI's zero-width default without overriding its inline value while a menu is open.
            scrollbarStyle = createAndAppendStyle("vc-fix-discord-css", coreStyleRootNode);
            scrollbarStyle.textContent = "body { --floating-ui-scrollbar-width: 0px; }";
            observer.observe(vcRoot, { childList: true, subtree: true });
        }
    },
    stop() {
        observer?.disconnect();
        observer = null;
        scrollbarStyle?.remove();
        scrollbarStyle = undefined;
        if (cleanTimer !== null) clearTimeout(cleanTimer);
        cleanTimer = null;
        pendingSheets.clear();
    }
});
