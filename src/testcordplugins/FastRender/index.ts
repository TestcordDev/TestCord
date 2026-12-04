/*
 * FastRender
 * Ported from TrashCord src/userplugins/FastRender
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Consolidates Discord's hundreds of small <link>/<style> stylesheet nodes into
 * a handful of <style> elements so the browser matches fewer sheet roots on
 * every redraw. Only *consecutive* mergeable sheets are combined, so cascade
 * order is preserved; import/media/onload/disabled sheets and anything between
 * them act as hard boundaries. On stop the original nodes are re-inserted in
 * order ahead of the merged sheet, then the merged sheets are removed.
 */

import definePlugin from "@utils/types";

interface MergedRun {
    style: HTMLStyleElement;
    originals: Element[];
}

const mergedRuns: MergedRun[] = [];

function linkCss(el: Element): string | null {
    if (!(el instanceof HTMLLinkElement)) return null;
    if (el.rel !== "stylesheet" || el.disabled || el.media || el.onload != null || !el.sheet) return null;
    try {
        let css = "";
        for (const rule of Array.from(el.sheet.cssRules)) {
            if (rule instanceof CSSImportRule) return null;
            css += rule.cssText + "\n";
        }
        return css;
    } catch {
        // Cross-origin sheet: cannot read rules, leave it alone.
        return null;
    }
}

function isMergeableStyle(el: Element): boolean {
    return el instanceof HTMLStyleElement && !el.media;
}

function merge(run: [Element, string][]) {
    if (run.length < 2) return;
    const style = document.createElement("style");
    style.dataset.fastRender = "1";
    style.textContent = run.map(([, text]) => text).join("");
    run[0][0].before(style);
    for (const [el] of run) el.remove();
    mergedRuns.push({ style, originals: run.map(([el]) => el) });
}

function compact() {
    let run: [Element, string][] = [];
    const flush = () => {
        if (run.length > 1) merge(run);
        run = [];
    };

    for (const el of Array.from(document.head.children)) {
        let css: string | null = null;
        if (el instanceof HTMLStyleElement) {
            css = el.dataset.fastRender === "1" ? el.textContent : isMergeableStyle(el) ? el.textContent : null;
        } else if (el instanceof HTMLLinkElement) {
            css = linkCss(el);
        }

        if (css != null) run.push([el, css]);
        else if (el instanceof HTMLStyleElement || (el instanceof HTMLLinkElement && el.rel === "stylesheet")) flush();
        else flush();
    }
    flush();
}

let timer: ReturnType<typeof setTimeout> | undefined;
let idleId: number | undefined;
let started = false;

function schedule() {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = undefined;
        if (idleId !== undefined) cancelIdleCallback(idleId);
        idleId = requestIdleCallback(compact, { timeout: 5000 });
    }, 1000);
}

function onLoad(e: Event) {
    if (e.target instanceof HTMLLinkElement && e.target.rel === "stylesheet") schedule();
}

export default definePlugin({
    name: "FastRender",
    description: "Merges stylesheets for faster rendering. May use more RAM, check Renderer RAM in Task Manager.",
    authors: [{ name: "nobody", id: 0n }, { name: "zfrancesck1", id: 456195985404592149n }],
    tags: ["Performance", "Utility"],
    enabledByDefault: false,

    start() {
        if (started) return;
        started = true;
        document.addEventListener("load", onLoad, true);
        schedule();
    },

    stop() {
        started = false;
        document.removeEventListener("load", onLoad, true);
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (idleId !== undefined) cancelIdleCallback(idleId);
        idleId = undefined;

        for (const { style, originals } of mergedRuns.reverse()) {
            for (const original of originals) style.before(original);
            style.remove();
        }
        mergedRuns.length = 0;
    }
});
