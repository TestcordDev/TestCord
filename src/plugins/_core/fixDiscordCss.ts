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
let cleanTimer: ReturnType<typeof setTimeout> | null = null;

const logger = new Logger("FixDiscordCss");

const DESCENDANT_HAS_RE = /:has\(\s*(?![>+~])/;

/* Recursively walk a sheet's rules and delete expensive :has() rules.
   For Discord <link> sheets, strip all :has() rules.
   For <style> sheets (including vencord-css-core), strip unconfined descendant
   :has(.foo) rules while keeping cheap direct-child/sibling :has(> ...)/:has(+ ...) rules. */
function stripSheet(sheet: CSSStyleSheet): number {
    let removed = 0;
    const ownerTag = (sheet.ownerNode as HTMLElement | null)?.tagName;
    const isStyleTag = ownerTag === "STYLE";

    const walk = (owner: CSSStyleSheet | CSSGroupingRule, rules: CSSRuleList) => {
        for (let i = rules.length - 1; i >= 0; i--) {
            const rule = rules[i];
            let selector: string | null = null;
            try {
                selector =
                    "selectorText" in rule && typeof rule.selectorText === "string"
                        ? rule.selectorText
                        : null;
            } catch {
                /* inaccessible rule — skip */
            }
            if (selector && selector.includes(":has(")) {
                const shouldStrip = !isStyleTag || DESCENDANT_HAS_RE.test(selector);
                if (shouldStrip) {
                    /* Never strip rules that control window dragging — these are
                       needed for the titlebar to remain draggable when no overlay
                       (menu/dialog/popout) is open. Stripping them breaks dragging. */
                    try {
                        if (rule.cssText && rule.cssText.includes("app-region")) {
                            continue;
                        }
                    } catch { /* ignore */ }
                    try {
                        const text = rule.cssText;
                        owner.deleteRule(i);
                        logger.debug("Removed :has() CSS rule", text);
                        removed++;
                        continue;
                    } catch {
                        /* not deletable at this level, leave it */
                    }
                }
            }
            let nested: CSSRuleList | null = null;
            try {
                nested = "cssRules" in rule ? (rule as CSSGroupingRule).cssRules : null;
            } catch {
                /* inaccessible */
            }
            if (nested && nested.length) walk(rule as CSSGroupingRule, nested);
        }
    };

    try {
        walk(sheet, sheet.cssRules);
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

    if (element.matches('link[rel="stylesheet"]')) {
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
    } else if (element.matches("style")) {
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
        /* Rescan every existing stylesheet once at start */
        const sheets = Array.from(document.styleSheets);
        let totalRemoved = 0;
        let next = 0;
        const scanNext = () => {
            while (next < sheets.length) {
                const sheet = sheets[next++];
                try {
                    totalRemoved += stripSheet(sheet);
                } catch {
                    /* sheet may be inaccessible (cross-origin) — skip */
                }
                /* yield between sheets so we don't block the main thread */
                setTimeout(scanNext, 0);
                return;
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
        if (vcRoot) observer.observe(vcRoot, { childList: true, subtree: true });
    },
    stop() {
        observer?.disconnect();
        observer = null;
        if (cleanTimer !== null) clearTimeout(cleanTimer);
        cleanTimer = null;
        pendingSheets.clear();
    }
});
