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

function isDiscordMergedStyle(styleEl: HTMLStyleElement): boolean {
    return styleEl.id === "vc-merged-discord-css" || styleEl.id === "vc-merged-discord-css-lazy";
}

function processRule(owner: CSSStyleSheet | CSSGroupingRule, rules: CSSRuleList, i: number, stripAllHas: boolean): number {
    const rule = rules[i];
    if (!rule || SKIPPABLE_RULE_TYPES.has(rule.type)) return 0;

    const styleRule = rule as CSSStyleRule;
    const selector = styleRule.selectorText;
    if (typeof selector === "string" && selector.includes(":has(") && (stripAllHas || DESCENDANT_HAS_RE.test(selector))) {
        try {
            const { cssText } = rule;
            // Removing these rules breaks titlebar dragging when overlays close.
            if (cssText?.includes("app-region")) return 0;
            if (!stripAllHas || !rewriteDiscordSelector(styleRule, selector)) {
                owner.deleteRule(i);
                if (IS_DEV) logger.debug("Removed :has() CSS rule", cssText);
                return 1;
            }
        } catch {
            /* not deletable at this level, leave it */
        }
    }

    const nested = (rule as CSSGroupingRule).cssRules;
    let removed = 0;
    if (nested) {
        for (let j = nested.length - 1; j >= 0; j--) {
            removed += processRule(rule as CSSGroupingRule, nested, j, stripAllHas);
        }
    }
    return removed;
}

const SLICE_BUDGET_MS = 6;
const LARGE_SHEET_RULE_THRESHOLD = 512;
const activeSliceTimers = new Set<ReturnType<typeof setTimeout>>();
const nowMs = () => typeof performance !== "undefined" ? performance.now() : Date.now();

/* Recursively walk a sheet's rules and delete expensive :has() rules.
   For Discord <link> sheets (and HoverPerformance's consolidated Discord <style> sheets),
   strip all :has() rules. For other <style> sheets (including vencord-css-core), strip
   unconfined descendant :has(.foo) rules while keeping cheap direct-child/sibling rules. */
function stripSheet(sheet: CSSStyleSheet, allowAsyncSlice = false): number {
    const ownerNode = sheet.ownerNode as HTMLElement | null;
    const ownerTag = ownerNode?.tagName;
    const isStyleTag = ownerTag === "STYLE";

    if (ownerTag === "LINK") {
        const linkEl = ownerNode as HTMLLinkElement;
        if (linkEl.disabled || linkEl.dataset?.vcMerged === "1" || strippedLinkSheets.has(sheet)) return 0;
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

    const stripAllHas = !isStyleTag || isDiscordMergedStyle(ownerNode as HTMLStyleElement);
    const snapshotText = isStyleTag ? (ownerNode as HTMLStyleElement).textContent : null;

    let rules: CSSRuleList;
    try {
        rules = sheet.cssRules;
    } catch {
        /* inaccessible or detached sheet */
        return 0;
    }

    const finish = (removed: number) => {
        if (ownerTag === "LINK") {
            strippedLinkSheets.add(sheet);
        } else if (isStyleTag && snapshotText) {
            const styleEl = ownerNode as HTMLStyleElement;
            if (styleEl.textContent === snapshotText) {
                strippedStyleText.set(styleEl, snapshotText);
            }
        }
        if (removed > 0) {
            logger.debug(`FixDiscordCss: removed ${removed} :has() rule(s) from a stylesheet`);
        }
    };

    const processRuleAt = (i: number) => processRule(sheet, rules, i, stripAllHas);

    if (allowAsyncSlice && rules.length > LARGE_SHEET_RULE_THRESHOLD) {
        let idx = rules.length - 1;
        let removed = 0;
        const step = () => {
            if (!observer || !ownerNode?.isConnected) return;
            if (isStyleTag && (ownerNode as HTMLStyleElement).textContent !== snapshotText) return;
            const sliceStart = nowMs();
            try {
                while (idx >= 0) {
                    removed += processRuleAt(idx--);
                    if (idx >= 0 && (idx & 63) === 0 && nowMs() - sliceStart >= SLICE_BUDGET_MS) {
                        const t = setTimeout(() => {
                            activeSliceTimers.delete(t);
                            step();
                        }, 0);
                        activeSliceTimers.add(t);
                        return;
                    }
                }
                finish(removed);
            } catch {
                /* inaccessible or detached sheet */
            }
        };
        step();
        return 0;
    }

    let removed = 0;
    try {
        for (let i = rules.length - 1; i >= 0; i--) {
            removed += processRuleAt(i);
        }
        finish(removed);
    } catch {
        /* inaccessible or detached sheet */
    }
    return removed;
}

function cleanSheet(sheet: CSSStyleSheet) {
    pendingSheets.add(sheet);
    if (cleanTimer !== null) return;

    const flush = () => {
        cleanTimer = null;
        const sliceStart = nowMs();
        for (const nextSheet of pendingSheets) {
            pendingSheets.delete(nextSheet);
            stripSheet(nextSheet, true);
            if (pendingSheets.size > 0 && nowMs() - sliceStart >= SLICE_BUDGET_MS) {
                cleanTimer = setTimeout(flush, 0);
                return;
            }
        }
    };

    cleanTimer = setTimeout(flush, 0);
}

function handleNode(node: Node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const element = node as HTMLElement;
    const tag = element.tagName;

    if (tag === "LINK" && (element as HTMLLinkElement).rel === "stylesheet") {
        const link = element as HTMLLinkElement;
        if (link.disabled || link.dataset?.vcMerged === "1") return;
        if (link.sheet) {
            cleanSheet(link.sheet);
        } else {
            link.addEventListener(
                "load",
                () => {
                    if (link.sheet && !link.disabled && link.dataset?.vcMerged !== "1") cleanSheet(link.sheet);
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

        // Share the time-sliced queue with mutations so startup never scans a queued sheet twice.
        for (const sheet of document.styleSheets) cleanSheet(sheet);
    },
    stop() {
        observer?.disconnect();
        observer = null;
        scrollbarStyle?.remove();
        scrollbarStyle = undefined;
        if (cleanTimer !== null) clearTimeout(cleanTimer);
        cleanTimer = null;
        for (const t of activeSliceTimers) clearTimeout(t);
        activeSliceTimers.clear();
        pendingSheets.clear();
    }
});
