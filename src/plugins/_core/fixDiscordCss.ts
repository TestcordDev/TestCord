/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*   FixDiscordCss — strip *all* :has() rules from Discord's stylesheets.

   Discord ships many :has() selectors on high-level containers
   (body, #app-mount, message input, chat area, etc.). Those force a full
   document-tree style recalculation on every DOM mutation — including every
   keystroke while typing. This plugin removes every rule whose selector
   contains :has() so the browser never pays that cost.

   Modeled on HasStrip but scoped to Discord-owned sheets only, so it runs
   as a required core plugin that's always active.
*/

import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { StartAt } from "@utils/types";

let observer: MutationObserver | null;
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

function isDiscordMergedStyle(styleEl: HTMLStyleElement): boolean {
    return styleEl.id === "vc-merged-discord-css" || styleEl.id === "vc-merged-discord-css-lazy";
}

function walkGroupingRule(
    owner: CSSGroupingRule,
    rules: CSSRuleList,
    stripAllHas: boolean
): number {
    let removed = 0;
    for (let i = rules.length - 1; i >= 0; i--) {
        const rule = rules[i];
        if (SKIPPABLE_RULE_TYPES.has(rule.type)) continue;

        const selector = (rule as CSSStyleRule).selectorText;
        if (typeof selector === "string" && selector.includes(":has(")) {
            if (stripAllHas || DESCENDANT_HAS_RE.test(selector)) {
                try {
                    const { cssText } = rule;
                    if (cssText && cssText.includes("app-region")) {
                        continue;
                    }
                    owner.deleteRule(i);
                    if (IS_DEV) logger.debug("Removed :has() CSS rule", cssText);
                    removed++;
                    continue;
                } catch {
                    /* not deletable at this level, leave it */
                }
            }
        }

        const nested = (rule as CSSGroupingRule).cssRules;
        if (nested && nested.length > 0) {
            removed += walkGroupingRule(rule as CSSGroupingRule, nested, stripAllHas);
        }
    }
    return removed;
}

const SLICE_BUDGET_MS = 6;
const LARGE_SHEET_RULE_THRESHOLD = 512;
const activeSliceTimers = new Set<ReturnType<typeof setTimeout>>();
const nowMs = () => typeof performance !== "undefined" ? performance.now() : Date.now();

function fingerprintStyleText(text: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const len = text.length;
    // Sample densely for small/medium strings, stride for multi-MB merged sheets while
    // hashing head, tail, and uniform checkpoints so edits anywhere flip the fingerprint.
    const step = len > 65_536 ? Math.max(1, len >> 12) : 1;
    for (let i = 0; i < len; i += step) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193);
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    if (step > 1) {
        for (let i = Math.max(0, len - 256); i < len; i++) {
            const c = text.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193);
            h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
        }
    }
    return `${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function isManagedDiscordLink(link: HTMLLinkElement): boolean {
    if (link.dataset?.vcConsolidateSkip === "1") return false;
    if (link.media && link.media !== "all" && link.media !== "screen") return false;
    const origin = typeof location !== "undefined" ? location.origin : "";
    return !!origin && !!link.href && link.href.startsWith(origin);
}

/* Recursively walk a sheet's rules and delete expensive :has() rules.
   For Discord <link> sheets (and HoverPerformance's consolidated Discord <style> sheets),
   strip all :has() rules. For other <style> sheets (including vencord-css-core), strip
   unconfined descendant :has(.foo) rules while keeping cheap direct-child/sibling rules. */
function stripSheet(sheet: CSSStyleSheet, allowAsyncSlice = false): number {
    const ownerNode = sheet.ownerNode as HTMLElement | null;
    const ownerTag = ownerNode?.tagName;
    const isStyleTag = ownerTag === "STYLE";
    let snapshotFp: string | null = null;

    if (ownerTag === "LINK") {
        const linkEl = ownerNode as HTMLLinkElement;
        if (linkEl.disabled || linkEl.dataset?.vcMerged === "1" || strippedLinkSheets.has(sheet)) return 0;
        if (!forceManagedLinks.has(sheet) && isManagedDiscordLink(linkEl)) return 0;
    } else if (isStyleTag) {
        const styleEl = ownerNode as HTMLStyleElement;
        if (styleEl.dataset?.vcHasStripped === "1" && isDiscordMergedStyle(styleEl)) return 0;
        const text = styleEl.textContent;
        if (text && text.length > 0) {
            snapshotFp = fingerprintStyleText(text);
            if (strippedStyleText.get(styleEl) === snapshotFp) return 0;
            if (!HAS_PSEUDO_RE.test(text)) {
                strippedStyleText.set(styleEl, snapshotFp);
                return 0;
            }
        }
    }

    const stripAllHas = !isStyleTag || isDiscordMergedStyle(ownerNode as HTMLStyleElement);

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
        } else if (isStyleTag && snapshotFp !== null) {
            const styleEl = ownerNode as HTMLStyleElement;
            const cur = styleEl.textContent;
            if (cur && fingerprintStyleText(cur) === snapshotFp) {
                strippedStyleText.set(styleEl, snapshotFp);
            }
        }
        if (removed > 0) {
            logger.debug(`FixDiscordCss: removed ${removed} :has() rule(s) from a stylesheet`);
        }
    };

    const processRuleAt = (i: number): number => {
        const rule = rules[i];
        if (!rule || SKIPPABLE_RULE_TYPES.has(rule.type)) return 0;

        const selector = (rule as CSSStyleRule).selectorText;
        if (typeof selector === "string" && selector.includes(":has(")) {
            if (stripAllHas || DESCENDANT_HAS_RE.test(selector)) {
                /* Never strip rules that control window dragging — these are
                   needed for the titlebar to remain draggable when no overlay
                   (menu/dialog/popout) is open. Stripping them breaks dragging. */
                try {
                    const { cssText } = rule;
                    if (cssText && cssText.includes("app-region")) {
                        return 0;
                    }
                    sheet.deleteRule(i);
                    if (IS_DEV) logger.debug("Removed :has() CSS rule", cssText);
                    return 1;
                } catch {
                    /* not deletable at this level, leave it */
                }
            }
        }

        const nested = (rule as CSSGroupingRule).cssRules;
        if (nested && nested.length > 0) {
            return walkGroupingRule(rule as CSSGroupingRule, nested, stripAllHas);
        }
        return 0;
    };

    if (allowAsyncSlice && rules.length > LARGE_SHEET_RULE_THRESHOLD) {
        let idx = rules.length - 1;
        let removed = 0;
        const step = () => {
            if (!observer || !ownerNode?.isConnected) return;
            if (isStyleTag && snapshotFp !== null) {
                const cur = (ownerNode as HTMLStyleElement).textContent;
                if (!cur || fingerprintStyleText(cur) !== snapshotFp) return;
            }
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
        if (link.disabled || link.dataset?.vcMerged === "1" || isManagedDiscordLink(link)) return;
        if (link.sheet) {
            cleanSheet(link.sheet);
        } else {
            link.addEventListener(
                "load",
                () => {
                    if (link.sheet && !link.disabled && link.dataset?.vcMerged !== "1" && !isManagedDiscordLink(link)) cleanSheet(link.sheet);
                },
                { once: true }
            );
        }
    } else if (tag === "STYLE") {
        const style = element as HTMLStyleElement;
        if (style.dataset?.vcHasStripped === "1" && isDiscordMergedStyle(style)) return;
        if (style.sheet) cleanSheet(style.sheet);
    }
}

let skippedLinkHandler: ((e: Event) => void) | null = null;
let consolidationDoneHandler: ((e: Event) => void) | null = null;
let linkFallbackTimer: ReturnType<typeof setTimeout> | null = null;
const forceManagedLinks = new WeakSet<CSSStyleSheet>();

function scanUnmergedLinks() {
    if (!observer || !document.head || typeof document.head.querySelectorAll !== "function") return;
    const remaining = document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]:not([data-vc-merged="1"])');
    for (let i = 0; i < remaining.length; i++) {
        const link = remaining[i];
        if (link.disabled || !link.sheet) continue;
        // Allow stripSheet to scan this attached link without setting vcConsolidateSkip,
        // which belongs to HoverPerformance and would permanently block consolidation.
        forceManagedLinks.add(link.sheet);
        cleanSheet(link.sheet);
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
                        if (m.target.dataset?.vcHasStripped === "1" && isDiscordMergedStyle(m.target)) continue;
                        cleanSheet(m.target.sheet);
                    } else {
                        m.addedNodes.forEach(handleNode);
                    }
                }
            }
        });
        observer.observe(document.head, { childList: true, subtree: true });
        const vcRoot = document.querySelector("vencord-root");
        if (vcRoot) observer.observe(vcRoot, { childList: true, subtree: true });

        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
            skippedLinkHandler = (e: Event) => {
                const link = (e as CustomEvent<HTMLLinkElement>).detail;
                if (link?.sheet && !link.disabled && link.dataset?.vcMerged !== "1") {
                    cleanSheet(link.sheet);
                }
            };
            consolidationDoneHandler = () => {
                if (linkFallbackTimer !== null) {
                    clearTimeout(linkFallbackTimer);
                    linkFallbackTimer = null;
                }
                scanUnmergedLinks();
            };
            window.addEventListener("vc-css-link-skipped", skippedLinkHandler);
            window.addEventListener("vc-css-consolidation-done", consolidationDoneHandler);
            // Wait beyond HoverPerformance's worst-case consolidation window (12s fallback + 3.5s Pass 2 + idle/fetch)
            // before falling back to scanning attached links directly.
            linkFallbackTimer = setTimeout(() => {
                linkFallbackTimer = null;
                scanUnmergedLinks();
            }, 30_000);
        }

        /* Rescan every existing stylesheet once at start, time-sliced to avoid blocking the main thread */
        const sheets = Array.from(document.styleSheets);
        let totalRemoved = 0;
        let next = 0;
        const scanNext = () => {
            if (!observer) return;
            const sliceStart = nowMs();
            while (next < sheets.length) {
                const sheet = sheets[next++];
                try {
                    totalRemoved += stripSheet(sheet, true);
                } catch {
                    /* sheet may be inaccessible (cross-origin) — skip */
                }
                if (next < sheets.length && nowMs() - sliceStart >= 4) {
                    const t = setTimeout(() => {
                        activeSliceTimers.delete(t);
                        scanNext();
                    }, 0);
                    activeSliceTimers.add(t);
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
    },
    stop() {
        observer?.disconnect();
        observer = null;
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            if (skippedLinkHandler) window.removeEventListener("vc-css-link-skipped", skippedLinkHandler);
            if (consolidationDoneHandler) window.removeEventListener("vc-css-consolidation-done", consolidationDoneHandler);
        }
        skippedLinkHandler = null;
        consolidationDoneHandler = null;
        if (linkFallbackTimer !== null) {
            clearTimeout(linkFallbackTimer);
            linkFallbackTimer = null;
        }
        if (cleanTimer !== null) clearTimeout(cleanTimer);
        cleanTimer = null;
        for (const t of activeSliceTimers) clearTimeout(t);
        activeSliceTimers.clear();
        pendingSheets.clear();
    }
});
